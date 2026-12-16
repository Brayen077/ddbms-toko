// Toko Online Terdistribusi — API Express yang berperan sebagai
// query router (global query processor) dan transaction manager (koordinator 2PC).
const path = require('path');
const express = require('express');
const { shards, shardFor, getClient, SHARD_COUNT } = require('./shards');
const { twoPhaseCommit, recover, LOG_FILE } = require('./twopc');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const h = (fn) => (req, res, next) => fn(req, res).catch(next);
const touched = (res, names) => res.set('X-Shards-Touched', names.join(','));

// ---------------------------------------------------------------- utilitas
// Jalankan query di semua shard. strict=true: satu shard gagal -> seluruh request gagal (CP).
// strict=false: kembalikan hasil parsial + daftar shard yang gagal (AP).
async function scatter(sql, params = [], { strict = true } = {}) {
  const settled = await Promise.allSettled(shards.map((s) => s.pool.query(sql, params)));
  const ok = [], failed = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') ok.push({ shard: shards[i], rows: r.value.rows });
    else failed.push({ shard: shards[i].name, error: r.reason.message });
  });
  if (strict && failed.length) {
    const e = new Error(`Shard tidak tersedia: ${failed.map((f) => f.shard).join(', ')}`);
    e.status = 503; e.failed = failed;
    throw e;
  }
  return { ok, failed };
}

async function localTx(shard, fn) {
  const client = await getClient(shard);
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    client.release();
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    client.release(true);
    throw e;
  }
}

// ---------------------------------------------------------------- katalog & status
app.get('/health', h(async (req, res) => {
  const result = await Promise.all(shards.map(async (s) => {
    const t = Date.now();
    try { await s.pool.query('SELECT 1'); return { shard: s.name, port: s.port, up: true, ms: Date.now() - t }; }
    catch (e) { return { shard: s.name, port: s.port, up: false, error: e.message }; }
  }));
  res.json({ shard_count: SHARD_COUNT, shards: result });
}));

app.get('/stats', h(async (req, res) => {
  const { ok, failed } = await scatter(
    `SELECT (SELECT count(*) FROM customers)::int AS customers,
            (SELECT count(*) FROM orders)::int AS orders,
            (SELECT count(*) FROM products)::int AS products`, [], { strict: false });
  res.json({ per_shard: ok.map((o) => ({ shard: o.shard.name, ...o.rows[0] })), failed });
}));

// ---------------------------------------------------------------- customers (di-shard)
app.post('/customers', h(async (req, res) => {
  const { id, name, region, balance = 1000 } = req.body;
  if (!Number.isInteger(id) || !name || !region) return res.status(400).json({ error: 'id (int), name, region wajib' });
  const s = shardFor(id);
  await localTx(s, async (c) => {
    await c.query('INSERT INTO customers(id,name,region) VALUES ($1,$2,$3)', [id, name, region]);
    await c.query('INSERT INTO accounts(customer_id,balance) VALUES ($1,$2)', [id, balance]);
  });
  touched(res, [s.name]);
  res.status(201).json({ id, shard: s.name });
}));

// Query SATU shard: shard key (id) ada di predikat -> router langsung tahu tujuannya
app.get('/customers/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const s = shardFor(id);
  const { rows } = await s.pool.query(
    `SELECT c.id, c.name, c.region, a.balance
       FROM customers c JOIN accounts a ON a.customer_id = c.id WHERE c.id = $1`, [id]);
  touched(res, [s.name]);
  if (!rows.length) return res.status(404).json({ error: 'tidak ditemukan', shard: s.name });
  res.json({ ...rows[0], balance: Number(rows[0].balance), shard: s.name });
}));

// SCATTER-GATHER: tanpa shard key -> kirim ke semua shard, gabungkan & urutkan di router
// ?region=Jawa  filter (tetap scatter karena region bukan shard key)
// ?partial=1    izinkan hasil parsial bila ada shard mati (mode AP)
app.get('/customers', h(async (req, res) => {
  const params = [], where = [];
  if (req.query.region) { params.push(req.query.region); where.push(`c.region = $${params.length}`); }
  const sql = `SELECT c.id, c.name, c.region, a.balance FROM customers c
               JOIN accounts a ON a.customer_id = c.id
               ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const { ok, failed } = await scatter(sql, params, { strict: req.query.partial !== '1' });
  const rows = ok.flatMap((o) => o.rows.map((r) => ({ ...r, balance: Number(r.balance), shard: o.shard.name })))
    .sort((a, b) => a.id - b.id); // fase gather (merge)
  touched(res, ok.map((o) => o.shard.name));
  if (failed.length) res.set('X-Partial-Result', failed.map((f) => f.shard).join(','));
  res.json(req.query.partial === '1' ? { partial: failed.length > 0, failed, rows } : rows);
}));

// ---------------------------------------------------------------- products (replikasi penuh)
// Baca: satu replika acak, failover ke replika lain bila mati (ketersediaan baca tinggi).
app.get('/products', h(async (req, res) => {
  const order = [...shards.keys()].sort(() => Math.random() - 0.5);
  let lastErr;
  for (const i of order) {
    try {
      const { rows } = await shards[i].pool.query('SELECT id, name, price FROM products ORDER BY id');
      touched(res, [shards[i].name]);
      return res.json(rows.map((r) => ({ ...r, price: Number(r.price) })));
    } catch (e) { lastErr = e; /* coba replika berikutnya */ }
  }
  const e = new Error('Semua replika products tidak tersedia: ' + (lastErr && lastErr.message));
  e.status = 503; throw e;
}));

// Tulis: ke SEMUA replika secara atomik via 2PC (read-one / write-all).
app.post('/products', h(async (req, res) => {
  const { id, name, price } = req.body;
  if (!Number.isInteger(id) || !name || price == null) return res.status(400).json({ error: 'id (int), name, price wajib' });
  const r = await twoPhaseCommit(shards.map((s) => ({
    shard: s,
    work: (c) => c.query('INSERT INTO products(id,name,price) VALUES ($1,$2,$3)', [id, name, price]),
  })), { op: 'insert_product', id });
  touched(res, r.participants);
  res.status(201).json({ id, replicated_to: r.participants, gid: r.gid, pending_commit: r.pending });
}));

// ---------------------------------------------------------------- orders (transaksi 1 shard)
// orders & accounts co-located dengan customer, products direplikasi -> cukup transaksi lokal.
app.post('/orders', h(async (req, res) => {
  const { customer_id, product_id, qty } = req.body;
  const s = shardFor(customer_id);
  const order = await localTx(s, async (c) => {
    const p = await c.query('SELECT price FROM products WHERE id = $1', [product_id]);
    if (!p.rows.length) { const e = new Error('produk tidak ada'); e.status = 404; throw e; }
    const total = Number(p.rows[0].price) * qty;
    const upd = await c.query('UPDATE accounts SET balance = balance - $2 WHERE customer_id = $1 RETURNING balance', [customer_id, total]);
    if (!upd.rows.length) { const e = new Error('pelanggan tidak ada'); e.status = 404; throw e; }
    const o = await c.query('INSERT INTO orders(customer_id,product_id,qty,total) VALUES ($1,$2,$3,$4) RETURNING id', [customer_id, product_id, qty, total]);
    return { order_id: Number(o.rows[0].id), total, balance: Number(upd.rows[0].balance) };
  });
  touched(res, [s.name]);
  res.status(201).json({ ...order, shard: s.name });
}));

// ---------------------------------------------------------------- transfer saldo (2PC lintas shard)
app.post('/transfer', h(async (req, res) => {
  const { from, to, amount } = req.body;
  if (!(amount > 0) || from === to) return res.status(400).json({ error: 'from, to, amount > 0 wajib' });
  const sFrom = shardFor(from), sTo = shardFor(to);
  const debit = async (c) => {
    const r = await c.query('UPDATE accounts SET balance = balance - $2 WHERE customer_id = $1 RETURNING balance', [from, amount]);
    if (!r.rows.length) { const e = new Error(`akun ${from} tidak ada`); e.status = 404; throw e; }
  };
  const credit = async (c) => {
    const r = await c.query('UPDATE accounts SET balance = balance + $2 WHERE customer_id = $1 RETURNING balance', [to, amount]);
    if (!r.rows.length) { const e = new Error(`akun ${to} tidak ada`); e.status = 404; throw e; }
  };
  if (sFrom === sTo) { // satu shard: transaksi lokal biasa, tanpa 2PC
    await localTx(sFrom, async (c) => { await debit(c); await credit(c); });
    touched(res, [sFrom.name]);
    return res.json({ ok: true, mode: 'local', shard: sFrom.name });
  }
  const r = await twoPhaseCommit([{ shard: sFrom, work: debit }, { shard: sTo, work: credit }],
    { op: 'transfer', from, to, amount });
  touched(res, r.participants);
  res.json({ ok: true, mode: '2pc', gid: r.gid, participants: r.participants, pending_commit: r.pending });
}));

// ---------------------------------------------------------------- agregasi lintas shard
// map: SUM lokal per shard -> reduce: jumlahkan di router
app.get('/total-balance', h(async (req, res) => {
  const { ok } = await scatter('SELECT COALESCE(SUM(balance),0) AS s, count(*)::int AS n FROM accounts');
  const per = ok.map((o) => ({ shard: o.shard.name, sum: Number(o.rows[0].s), accounts: o.rows[0].n }));
  res.json({ total: per.reduce((a, b) => a + b.sum, 0), accounts: per.reduce((a, b) => a + b.accounts, 0), per_shard: per });
}));

// Agregasi GROUP BY lintas shard. Rata-rata TIDAK boleh dirata-ratakan lagi;
// tiap shard mengirim (sum, count) parsial, router menghitung avg = Σsum / Σcount.
app.get('/report/sales-by-region', h(async (req, res) => {
  const { ok } = await scatter(
    `SELECT c.region, count(o.id)::int AS n, COALESCE(SUM(o.total),0) AS sum
       FROM customers c LEFT JOIN orders o ON o.customer_id = c.id GROUP BY c.region`);
  const acc = {};
  for (const o of ok) for (const r of o.rows) {
    acc[r.region] ??= { region: r.region, orders: 0, revenue: 0 };
    acc[r.region].orders += r.n; acc[r.region].revenue += Number(r.sum);
  }
  const rows = Object.values(acc).map((r) => ({ ...r, avg_order: r.orders ? Math.round(r.revenue / r.orders) : 0 }))
    .sort((a, b) => b.revenue - a.revenue);
  res.json(rows);
}));

// JOIN lokal orders x products (products direplikasi) lalu digabung di router
app.get('/report/top-products', h(async (req, res) => {
  const { ok } = await scatter(
    `SELECT p.id, p.name, SUM(o.qty)::int AS qty, SUM(o.total) AS revenue
       FROM orders o JOIN products p ON p.id = o.product_id GROUP BY p.id, p.name`);
  const acc = {};
  for (const o of ok) for (const r of o.rows) {
    acc[r.id] ??= { id: r.id, name: r.name, qty: 0, revenue: 0 };
    acc[r.id].qty += r.qty; acc[r.id].revenue += Number(r.revenue);
  }
  res.json(Object.values(acc).sort((a, b) => b.revenue - a.revenue));
}));

// ---------------------------------------------------------------- admin
app.get('/admin/prepared', h(async (req, res) => {
  const { ok, failed } = await scatter('SELECT gid, prepared FROM pg_prepared_xacts WHERE database = current_database()', [], { strict: false });
  res.json({ per_shard: ok.map((o) => ({ shard: o.shard.name, prepared: o.rows })), failed });
}));
app.post('/admin/recover', h(async (req, res) => res.json({ resolved: await recover() })));
app.post('/admin/reset', h(async (req, res) => {
  await scatter('TRUNCATE orders, accounts, customers, products RESTART IDENTITY CASCADE');
  res.json({ ok: true });
}));
app.get('/admin/coordinator-log', (req, res) => {
  const fs = require('fs');
  const lines = fs.existsSync(LOG_FILE) ? fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n') : [];
  res.json(lines.slice(-30).map((l) => JSON.parse(l)));
});

// ---------------------------------------------------------------- penanganan galat
app.use((err, req, res, next) => {
  let status = err.status || 500;
  if (err.code === '23505') status = 409;                 // duplikat (unique)
  else if (err.code === '23514') status = 400;            // CHECK gagal (saldo kurang)
  else if (err.code === '55P03') status = 503;            // lock_timeout: data dikunci transaksi in-doubt
  else if (/ECONNREFUSED|timeout|terminat|Connection/i.test(err.message) && status === 500) status = 503;
  res.status(status).json({ error: err.message, code: err.code, gid: err.gid, failed: err.failed });
});

const PORT = Number(process.env.PORT || 3000);
const AUTO_RECOVERY = process.env.AUTO_RECOVERY !== '0';
const RECOVERY_INTERVAL = Number(process.env.RECOVERY_INTERVAL || 5000);

app.listen(PORT, async () => {
  console.log(`API di http://localhost:${PORT}  | shard aktif: ${shards.map((s) => `${s.name}:${s.port}`).join(', ')}`);
  if (AUTO_RECOVERY) {
    const r = await recover().catch(() => []);
    if (r.length) console.log('Recovery saat start:', r);
    setInterval(() => recover().then((x) => x.length && console.log('Recovery:', x)).catch(() => {}), RECOVERY_INTERVAL).unref();
  } else {
    console.log('AUTO_RECOVERY=0 -> transaksi in-doubt harus diselesaikan manual');
  }
});

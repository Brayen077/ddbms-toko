// Uji kegagalan node: matikan shard2, uji tiap fitur, nyalakan lagi, uji pemulihan.
// Prasyarat: server berjalan dengan 3 shard dan data sudah di-seed.
// Pakai: node scripts/failure-test.js
//   STOP_SHARD / START_SHARD bisa diganti (default: docker compose stop/start shard2)
const { execSync } = require('child_process');
const fs = require('fs'); const path = require('path');
process.env.SHARD_COUNT = process.env.SHARD_COUNT || '3';
const { shardIndexFor } = require('../src/shards');

const BASE = process.env.BASE || 'http://localhost:3000';
const STOP = process.env.STOP_SHARD || 'docker compose stop shard2';
const START = process.env.START_SHARD || 'docker compose start shard2';
const idsIn = (k, n = 2) => { const o = []; for (let i = 1; o.length < n; i++) if (shardIndexFor(i) === k) o.push(i); return o; };
const [a1, a2] = idsIn(0), [b1] = idsIn(1), [c1] = idsIn(2);

async function call(method, url, body) {
  const t = performance.now();
  try {
    const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const text = await r.text();
    return { status: r.status, ms: Math.round(performance.now() - t), shards: r.headers.get('x-shards-touched'), partial: r.headers.get('x-partial-result'), body: text.slice(0, 160) };
  } catch (e) { return { status: 'ERR', ms: Math.round(performance.now() - t), body: e.message }; }
}
const total = async () => (await (await fetch(BASE + '/total-balance')).json()).total;

const cases = [
  ['GET /customers/{id di shard1}', 'GET', `/customers/${a1}`],
  ['GET /customers/{id di shard2}', 'GET', `/customers/${b1}`],
  ['GET /customers/{id di shard3}', 'GET', `/customers/${c1}`],
  ['GET /customers (scatter, strict)', 'GET', '/customers'],
  ['GET /customers?partial=1 (scatter, AP)', 'GET', '/customers?partial=1'],
  ['GET /products (failover replika)', 'GET', '/products'],
  ['POST /products (2PC ke semua replika)', 'POST', '/products', { id: 900 + Math.floor(Math.random() * 99), name: 'Uji', price: 1 }],
  ['POST /transfer shard1 -> shard2 (2PC)', 'POST', '/transfer', { from: a1, to: b1, amount: 10 }],
  ['POST /transfer shard1 -> shard3 (2PC)', 'POST', '/transfer', { from: a1, to: c1, amount: 10 }],
  ['POST /transfer shard1 -> shard1 (lokal)', 'POST', '/transfer', { from: a1, to: a2, amount: 10 }],
  ['POST /orders (pelanggan shard1)', 'POST', '/orders', { customer_id: a1, product_id: 2, qty: 1 }],
  ['GET /total-balance (agregasi)', 'GET', '/total-balance'],
];

(async () => {
  const before = await total();
  console.log(`ID uji: shard1=${a1},${a2} shard2=${b1} shard3=${c1}; total saldo awal = ${before}`);
  execSync(STOP, { stdio: 'inherit' });
  await new Promise((r) => setTimeout(r, 1000));
  const down = [];
  for (const [name, m, u, b] of cases) {
    const r = await call(m, u, b);
    if (name.startsWith('GET /products')) { // ulangi 10x: failover harus selalu sukses
      let okCount = 0, ms = 0;
      for (let i = 0; i < 10; i++) { const x = await call(m, u); if (x.status === 200) okCount++; ms += x.ms; }
      r.body = `${okCount}/10 sukses`; r.ms = Math.round(ms / 10);
    }
    down.push({ name, ...r }); console.log('[shard2 MATI]', r.status, `${r.ms}ms`, name);
  }
  execSync(START, { stdio: 'inherit' });
  // tunggu shard2 siap lagi
  for (let i = 0; i < 60; i++) {
    const h = await (await fetch(BASE + '/health')).json();
    if (h.shards.every((s) => s.up)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const up = [];
  for (const [name, m, u, b] of cases) {
    const body = b && b.id ? { ...b, id: b.id + 100 } : b;
    const r = await call(m, u, body); up.push({ name, ...r }); console.log('[pulih]', r.status, `${r.ms}ms`, name);
  }
  const after = await total();
  // Selisih yang sah hanya berasal dari POST /orders yang sukses (uang keluar untuk membeli)
  const prepared = await (await fetch(BASE + '/admin/prepared')).json();
  const spent = [...down, ...up].filter((r) => r.name.startsWith('POST /orders') && r.status === 201)
    .reduce((a, r) => a + JSON.parse(r.body).total, 0);
  const out = { ids: { shard1: [a1, a2], shard2: b1, shard3: c1 }, total_before: before, total_after: after, spent_on_orders: spent, invariant_ok: before - spent === after, down, up,
    prepared_after: prepared.per_shard.map((p) => ({ shard: p.shard, n: p.prepared.length })) };
  fs.writeFileSync(path.join(__dirname, '..', 'results', 'failure.json'), JSON.stringify(out, null, 2));
  console.log({ total_before: before, total_after: after, spent_on_orders: spent, invariant_ok: out.invariant_ok, prepared_after: out.prepared_after });
  process.exit(0);
})();

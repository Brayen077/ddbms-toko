// Simulasi crash koordinator 2PC (transaksi in-doubt) dan pemulihannya.
// Prasyarat: shard berjalan & data sudah di-seed; server API TIDAK sedang berjalan di port 3000.
// Pakai: node scripts/indoubt-test.js
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path');
process.env.SHARD_COUNT = process.env.SHARD_COUNT || '3';
const { shards, shardIndexFor } = require('../src/shards');
const { readDecisions } = require('../src/twopc');

const BASE = 'http://localhost:3000';
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idIn = (k, skip = 0) => { let c = 0; for (let i = 1; ; i++) if (shardIndexFor(i) === k && c++ === skip) return i; };
const A = idIn(0), B = idIn(1);

let proc;
async function startServer(env) {
  proc = spawn('node', ['src/server.js'], { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/health'); return; } catch { await sleep(200); } }
  throw new Error('server tidak start');
}
async function stopServer(signal = 'SIGTERM') { if (proc) { proc.kill(signal); await sleep(500); proc = null; } }
const j = async (m, u, b) => {
  const t = performance.now();
  const r = await fetch(BASE + u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) });
  return { status: r.status, ms: Math.round(performance.now() - t), body: await r.json() };
};
const balances = async () => {
  const a = await j('GET', `/customers/${A}`), b = await j('GET', `/customers/${B}`), t = await j('GET', '/total-balance');
  return { A: a.body.balance, B: b.body.balance, total: t.body.total };
};
async function prepared() {
  const out = {};
  for (const s of shards) out[s.name] = (await s.pool.query('SELECT gid FROM pg_prepared_xacts')).rows.map((r) => r.gid);
  return out;
}
// kirim transfer lalu "crash" koordinator (kill -9) di tengah 2PC
async function crashDuring(env) {
  await startServer({ ...env, AUTO_RECOVERY: '0' });
  const before = await balances();
  fetch(BASE + '/transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: A, to: B, amount: 250 }) }).catch(() => {});
  await sleep(1500);
  await stopServer('SIGKILL');
  const p = await prepared();
  const gid = Object.values(p).flat()[0];
  return { before, prepared: p, gid, decision_in_log: readDecisions().get(gid) || '(tidak ada)' };
}

(async () => {
  try { await fetch(BASE + '/health'); console.error('Port 3000 masih dipakai server lain. Hentikan dulu server API.'); process.exit(1); } catch {}
  const report = {};
  console.log(`Akun A=${A} (shard1), B=${B} (shard2)`);

  // Skenario 1: crash SETELAH keputusan COMMIT dicatat -> recovery harus COMMIT
  let s = await crashDuring({ COMMIT_DELAY: '8000' });
  await startServer({ AUTO_RECOVERY: '0' });
  const blocked = await j('POST', '/transfer', { from: A, to: B, amount: 1 }); // akun A terkunci
  const readWhileBlocked = await j('GET', `/customers/${A}`); // baca tetap bisa (MVCC)
  const rec = await j('POST', '/admin/recover');
  s = { ...s, blocked_request: { status: blocked.status, ms: blocked.ms, error: blocked.body.error },
    read_while_blocked: { status: readWhileBlocked.status, ms: readWhileBlocked.ms },
    recovery: rec.body.resolved, after: await balances(), prepared_after: await prepared() };
  report.crash_after_decision = s; await stopServer();
  console.log('1) crash setelah COMMIT dicatat:', s.decision_in_log, '->', s.recovery.map((r) => r.action).join(','), s.before, '->', s.after);

  // Skenario 2: crash SEBELUM keputusan dicatat -> presumed abort (ROLLBACK)
  s = await crashDuring({ PREPARE_DELAY: '8000' });
  await startServer({ AUTO_RECOVERY: '0' });
  const rec2 = await j('POST', '/admin/recover');
  s = { ...s, recovery: rec2.body.resolved, after: await balances(), prepared_after: await prepared() };
  report.crash_before_decision = s; await stopServer();
  console.log('2) crash sebelum keputusan:', s.decision_in_log, '->', s.recovery.map((r) => r.action).join(','), s.before, '->', s.after);

  // Skenario 3: recovery otomatis saat koordinator hidup kembali
  s = await crashDuring({ COMMIT_DELAY: '8000' });
  const t0 = performance.now();
  await startServer({}); // AUTO_RECOVERY aktif (default)
  for (let i = 0; i < 50 && Object.values(await prepared()).flat().length; i++) await sleep(100);
  s = { ...s, resolved_ms_after_restart: Math.round(performance.now() - t0), after: await balances(), prepared_after: await prepared() };
  report.auto_recovery = s; await stopServer();
  console.log('3) recovery otomatis dalam', s.resolved_ms_after_restart, 'ms', s.before, '->', s.after);

  // Skenario 4: pemulihan manual yang SALAH (COMMIT di shard1, ROLLBACK di shard2)
  s = await crashDuring({ COMMIT_DELAY: '8000' });
  await shards[0].pool.query(`COMMIT PREPARED '${s.gid}'`);
  await shards[1].pool.query(`ROLLBACK PREPARED '${s.gid}'`);
  await startServer({ AUTO_RECOVERY: '0' });
  s = { ...s, after: await balances() };
  // perbaiki: kembalikan 250 yang "hilang" ke A agar data konsisten lagi untuk pengujian lain
  await shards[0].pool.query('UPDATE accounts SET balance = balance + 250 WHERE customer_id = $1', [A]);
  s.after_fix = await balances();
  report.inconsistent_manual = s; await stopServer();
  console.log('4) COMMIT+ROLLBACK campur:', s.before, '->', s.after, '(diperbaiki:', s.after_fix, ')');

  fs.writeFileSync(path.join(ROOT, 'results', 'indoubt.json'), JSON.stringify({ A, B, ...report }, null, 2));
  process.exit(0);
})().catch(async (e) => { console.error(e); await stopServer(); process.exit(1); });

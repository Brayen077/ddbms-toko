// Partisipan (shard2) mati DI ANTARA fase PREPARE dan COMMIT PREPARED.
// Keputusan sudah COMMIT, jadi shard1 di-commit; shard2 menyusul oleh loop recovery saat hidup lagi.
// Prasyarat: shard berjalan, data sudah di-seed, server API TIDAK berjalan di port 3000.
const { spawn, execSync } = require('child_process');
const fs = require('fs'); const path = require('path');
process.env.SHARD_COUNT = process.env.SHARD_COUNT || '3';
const { shards, shardIndexFor } = require('../src/shards');
const ROOT = path.join(__dirname, '..'); const BASE = 'http://localhost:3000';
const STOP = process.env.STOP_SHARD || 'docker compose stop shard2';
const START = process.env.START_SHARD || 'docker compose start shard2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idIn = (k) => { for (let i = 1; ; i++) if (shardIndexFor(i) === k) return i; };
const A = idIn(0), B = idIn(1);
const prepared = async () => {
  const o = {};
  for (const s of shards) { try { o[s.name] = (await s.pool.query('SELECT gid FROM pg_prepared_xacts')).rows.map((r) => r.gid); } catch { o[s.name] = 'MATI'; } }
  return o;
};
const get = async (u) => (await fetch(BASE + u)).json();

(async () => {
  try { await fetch(BASE + '/health'); console.error('Port 3000 masih dipakai server lain. Hentikan dulu server API.'); process.exit(1); } catch {}
  const srv = spawn('node', ['src/server.js'], { cwd: ROOT, env: { ...process.env, COMMIT_DELAY: '3000', RECOVERY_INTERVAL: '2000' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/health'); break; } catch { await sleep(200); } }
  const before = { A: (await get(`/customers/${A}`)).balance, B: (await get(`/customers/${B}`)).balance, total: (await get('/total-balance')).total };
  const pending = fetch(BASE + '/transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: A, to: B, amount: 100 }) }).then((r) => r.json());
  await sleep(1000);
  execSync(STOP, { stdio: 'ignore' });           // shard2 mati setelah vote YES
  const response = await pending;                // koordinator tetap menjawab (keputusan COMMIT)
  const duringOutage = await prepared();
  execSync(START, { stdio: 'ignore' });
  let t = 0; while (t < 30000) { const p = await prepared(); if (Array.isArray(p.shard2) && !p.shard2.length) break; await sleep(500); t += 500; }
  const after = { A: (await get(`/customers/${A}`)).balance, B: (await get(`/customers/${B}`)).balance, total: (await get('/total-balance')).total };
  const out = { A, B, before, response, prepared_during_outage: duringOutage, resolved_within_ms_after_restart: t, after, prepared_after: await prepared() };
  fs.writeFileSync(path.join(ROOT, 'results', 'participant-failure.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  srv.kill(); process.exit(0);
})();

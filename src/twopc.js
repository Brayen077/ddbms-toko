// Transaction manager: Two-Phase Commit (2PC) dengan log koordinator + recovery otomatis.
//
// Alur:
//   1. BEGIN di setiap partisipan, jalankan pekerjaan lokal.
//   2. Fase PREPARE  : PREPARE TRANSACTION '<gid>' di setiap partisipan (vote YES).
//                      Galat apa pun (saldo kurang, constraint, shard mati, timeout) = vote NO.
//   3. Keputusan     : catat "COMMIT" ke log koordinator (fsync) -> inilah commit point.
//   4. Fase COMMIT   : COMMIT PREPARED '<gid>' di setiap partisipan.
//      Bila sebuah partisipan tidak bisa dihubungi di fase ini, keputusan tetap COMMIT;
//      loop recovery akan mengulang COMMIT PREPARED sampai berhasil.
//
// Recovery (saat start dan tiap RECOVERY_INTERVAL ms):
//   - Baca pg_prepared_xacts di tiap shard.
//   - gid dengan keputusan COMMIT di log -> COMMIT PREPARED.
//   - gid tanpa keputusan COMMIT -> ROLLBACK PREPARED (presumed abort).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { shards, getClient } = require('./shards');

const LOG_FILE = process.env.COORD_LOG || path.join(__dirname, '..', 'data', 'coordinator.log');
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });

const COMMIT_DELAY = Number(process.env.COMMIT_DELAY || 0);   // jeda SETELAH keputusan COMMIT dicatat
const PREPARE_DELAY = Number(process.env.PREPARE_DELAY || 0); // jeda SEBELUM keputusan dicatat
// Kedua jeda dipakai untuk mensimulasikan crash koordinator di titik yang berbeda.
const inFlight = new Set(); // gid yang sedang diproses proses ini (jangan disentuh recovery)

function logRecord(rec) {
  const fd = fs.openSync(LOG_FILE, 'a');
  try {
    fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + '\n');
    fs.fsyncSync(fd); // keputusan harus tahan crash sebelum diumumkan ke partisipan
  } finally {
    fs.closeSync(fd);
  }
}

function readDecisions() {
  const map = new Map();
  if (!fs.existsSync(LOG_FILE)) return map;
  for (const line of fs.readFileSync(LOG_FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      // hanya keputusan global yang menentukan nasib transaksi
      if (r.state === 'COMMIT' || r.state === 'ABORT') map.set(r.gid, r.state);
      else if (r.state === 'BEGIN' && !map.has(r.gid)) map.set(r.gid, 'BEGIN');
    } catch { /* baris rusak diabaikan */ }
  }
  return map;
}

/**
 * @param {Array<{shard: object, work: (client) => Promise<void>}>} parts
 * @param {object} meta  informasi untuk log (jenis operasi, dll.)
 */
async function twoPhaseCommit(parts, meta = {}) {
  const gid = `tx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const ordered = [...parts].sort((a, b) => a.shard.id - b.shard.id);
  const participants = ordered.map((p) => p.shard.name);
  inFlight.add(gid);
  logRecord({ gid, state: 'BEGIN', participants, meta });

  const conns = []; // { shard, client, prepared }
  try {
    // --- Fase 0: kerja lokal di tiap partisipan ---
    for (const p of ordered) {
      const client = await getClient(p.shard);
      const c = { shard: p.shard, client, prepared: false };
      conns.push(c);
      await client.query('BEGIN');
      await p.work(client);
    }
    // --- Fase 1: PREPARE (voting) ---
    for (const c of conns) {
      await c.client.query(`PREPARE TRANSACTION '${gid}'`);
      c.prepared = true;
    }
  } catch (err) {
    // Ada vote NO / partisipan gagal -> ABORT global
    logRecord({ gid, state: 'ABORT', reason: err.message });
    for (const c of conns) {
      try {
        if (c.prepared) await c.client.query(`ROLLBACK PREPARED '${gid}'`);
        else await c.client.query('ROLLBACK');
      } catch { /* partisipan mati: prepared-nya dibereskan recovery (presumed abort) */ }
    }
    conns.forEach((c) => c.client.release(true));
    inFlight.delete(gid);
    err.gid = gid;
    throw err;
  }

  if (PREPARE_DELAY) await new Promise((r) => setTimeout(r, PREPARE_DELAY));
  // --- Commit point ---
  logRecord({ gid, state: 'COMMIT' });
  if (COMMIT_DELAY) await new Promise((r) => setTimeout(r, COMMIT_DELAY));

  // --- Fase 2: COMMIT PREPARED ---
  const pending = [];
  for (const c of conns) {
    try {
      await c.client.query(`COMMIT PREPARED '${gid}'`);
      c.client.release();
    } catch (e) {
      pending.push(c.shard.name); // akan diulang oleh recovery
      c.client.release(e);
    }
  }
  inFlight.delete(gid);
  if (pending.length === 0) logRecord({ gid, state: 'END' });
  return { gid, participants, pending };
}

/** Selesaikan transaksi in-doubt berdasarkan log koordinator. */
async function recover() {
  const decisions = readDecisions();
  const resolved = [];
  for (const s of shards) {
    let rows;
    try {
      ({ rows } = await s.pool.query(
        "SELECT gid FROM pg_prepared_xacts WHERE database = current_database() AND gid LIKE 'tx\\_%'"));
    } catch { continue; } // shard sedang mati, coba lagi nanti
    for (const { gid } of rows) {
      if (inFlight.has(gid)) continue;
      const action = decisions.get(gid) === 'COMMIT' ? 'COMMIT' : 'ROLLBACK';
      try {
        await s.pool.query(`${action} PREPARED '${gid}'`);
        resolved.push({ shard: s.name, gid, action });
      } catch { /* coba lagi pada putaran berikutnya */ }
    }
  }
  for (const r of resolved) logRecord({ gid: r.gid, state: 'RECOVERED', shard: r.shard, action: r.action });
  return resolved;
}

module.exports = { twoPhaseCommit, recover, readDecisions, LOG_FILE };

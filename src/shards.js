// Global catalog + shard router.
// SHARD_COUNT menentukan berapa shard yang dipakai (1, 2, atau 3) tanpa mengubah kode,
// sehingga benchmark 1/2/3 shard memakai aplikasi yang identik.
const crypto = require('crypto');
const { Pool } = require('pg');

const ALL_PORTS = (process.env.SHARD_PORTS || '5433,5434,5435').split(',').map(Number);
const SHARD_COUNT = Math.min(Number(process.env.SHARD_COUNT || ALL_PORTS.length), ALL_PORTS.length);
const HOST = process.env.SHARD_HOST || 'localhost';

const shards = ALL_PORTS.slice(0, SHARD_COUNT).map((port, i) => {
  const pool = new Pool({
    host: HOST,
    port,
    user: 'postgres',
    password: process.env.PGPASSWORD || 'secret',
    database: 'shop',
    max: Number(process.env.POOL_SIZE || 10),
    connectionTimeoutMillis: 2000, // node mati terdeteksi dalam 2 detik
    idleTimeoutMillis: 10000,
    statement_timeout: 5000,       // query tidak boleh menggantung selamanya
    options: '-c lock_timeout=3000', // menunggu lock (mis. transaksi in-doubt) maks 3 detik
  });
  pool.on('error', () => {});      // koneksi idle yang putus jangan mematikan proses
  return { id: i, name: `shard${i + 1}`, port, pool };
});

// Fungsi distribusi: md5(customer_id) mod N  (hash sharding)
function shardIndexFor(customerId) {
  const hex = crypto.createHash('md5').update(String(customerId)).digest('hex');
  return parseInt(hex.slice(0, 8), 16) % shards.length;
}
const shardFor = (customerId) => shards[shardIndexFor(customerId)];

// Ambil koneksi untuk transaksi. Pasang handler 'error' agar shard yang mati di tengah
// transaksi (FATAL 57P01, koneksi putus) tidak menjatuhkan seluruh proses koordinator.
async function getClient(shard) {
  const client = await shard.pool.connect();
  if (!client.__guarded) { client.on('error', () => {}); client.__guarded = true; }
  return client;
}

module.exports = { shards, shardFor, shardIndexFor, getClient, SHARD_COUNT };

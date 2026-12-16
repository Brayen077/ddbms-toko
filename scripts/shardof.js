// Cari ID pelanggan yang berada di shard tertentu: node scripts/shardof.js <indeksShard> [jumlah]
// (dihitung dengan fungsi hash yang sama dengan router; SHARD_COUNT diambil dari env)
const { shardIndexFor } = require('../src/shards');
const want = Number(process.argv[2]); const count = Number(process.argv[3] || 1);
const out = [];
for (let id = 1; out.length < count && id < 100000; id++) if (shardIndexFor(id) === want) out.push(id);
console.log(out.join(' '));
process.exit(0);

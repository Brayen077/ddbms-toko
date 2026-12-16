// Tampilkan transaksi prepared (in-doubt) langsung dari tiap shard, tanpa melalui API.
// Opsional: node scripts/prepared.js commit|rollback <gid> <namaShard>  -> penyelesaian manual
const { shards } = require('../src/shards');
(async () => {
  const [action, gid, target] = process.argv.slice(2);
  for (const s of shards) {
    try {
      if (action && s.name === target) {
        await s.pool.query(`${action === 'commit' ? 'COMMIT' : 'ROLLBACK'} PREPARED '${gid}'`);
        console.log(`${s.name}: ${action.toUpperCase()} PREPARED ${gid}`);
      } else if (!action) {
        const { rows } = await s.pool.query('SELECT gid, prepared FROM pg_prepared_xacts');
        console.log(`${s.name}:`, rows.length ? rows.map((r) => r.gid).join(', ') : '(kosong)');
      }
    } catch (e) { console.log(`${s.name}: GAGAL - ${e.message}`); }
  }
  process.exit(0);
})();

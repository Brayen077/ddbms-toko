// Rangkum hasil autocannon -> results/benchmark.json dan results/benchmark.md
const fs = require('fs'); const path = require('path');
const dir = path.join(__dirname, '..', 'results');
const rows = [];
for (const f of fs.readdirSync(dir).filter((f) => /^bench-\dshard-.*\.json$/.test(f)).sort()) {
  const [, n, name] = f.match(/^bench-(\d)shard-(.*)\.json$/);
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  rows.push({
    shards: Number(n), endpoint: { 'customers-7': '/customers/7', customers: '/customers', products: '/products' }[name] || name,
    rps: Math.round(j.requests.average), lat_avg_ms: +j.latency.average.toFixed(2), lat_p99_ms: j.latency.p99,
    total: j.requests.total, errors: j.errors + j.timeouts, non2xx: j.non2xx,
  });
}
const order = ['/customers/7', '/customers', '/products'];
rows.sort((a, b) => order.indexOf(a.endpoint) - order.indexOf(b.endpoint) || a.shards - b.shards);
fs.writeFileSync(path.join(dir, 'benchmark.json'), JSON.stringify(rows, null, 2));
const md = ['| Endpoint | Shard | Req/s | Latensi rata-rata (ms) | Latensi p99 (ms) | Total request | Galat / non-2xx |',
  '|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.endpoint} | ${r.shards} | ${r.rps} | ${r.lat_avg_ms} | ${r.lat_p99_ms} | ${r.total} | ${r.errors} / ${r.non2xx} |`)].join('\n');
fs.writeFileSync(path.join(dir, 'benchmark.md'), md + '\n');
console.log(md);

// Catat lingkungan pengujian agar laporan menyebutkan di mana benchmark dijalankan.
const os = require('os'); const { execSync } = require('child_process');
let runtime = 'PostgreSQL native (tanpa Docker)';
try { if (/ddbms-shard/.test(execSync('docker ps --format "{{.Names}}"', { stdio: ['ignore', 'pipe', 'ignore'] }).toString())) runtime = 'Docker Compose (postgres:16-alpine, 256 MB & 0,75 CPU per shard)'; } catch {}
let wsl = false; try { wsl = /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')); } catch {}
const env = {
  date: new Date().toISOString().slice(0, 10), os: `${os.type()} ${os.release()}${wsl ? ' (WSL2)' : ''}`,
  cpu: `${os.cpus()[0].model.trim()} (${os.cpus().length} thread logis)`, ram_gb: +(os.totalmem() / 2 ** 30).toFixed(1),
  node: process.version, shard_runtime: runtime,
  load: `autocannon -c ${process.env.CONN || 20} -d ${process.env.DURATION || 15}, data ${process.env.CUSTOMERS || 1000} pelanggan & ${process.env.ORDERS || 500} pesanan`,
};
fs.writeFileSync(path.join(dir, 'env.json'), JSON.stringify(env, null, 2));

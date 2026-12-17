// Bangun laporan HTML (siap dicetak ke PDF) dari hasil pengujian di folder results/.
// Pakai: node report/build-report.js            -> report/laporan.html dari results/
//        RESULTS=docs/contoh-hasil node report/build-report.js
// Lalu cetak ke PDF: buka report/laporan.html di browser -> Ctrl+P -> Save as PDF (A4, tanpa header/footer)
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
const DIR = path.resolve(ROOT, process.env.RESULTS || 'results');
const OUT = path.join(__dirname, 'laporan.html');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const has = (f) => fs.existsSync(path.join(DIR, f));
for (const f of ['benchmark.json', 'failure.json', 'indoubt.json', 'participant-failure.json'])
  if (!has(f)) { console.error(`Tidak ada ${f} di ${DIR}. Jalankan dulu: npm run test:all`); process.exit(1); }

const ID = {
  nama: process.env.NAMA || 'Try Dymaz Prayoga', nim: process.env.NIM || '2330511020', kelas: process.env.KELAS || '7A',
  perangkat: process.env.PERANGKAT || 'Laptop Acer Aspire A514-54G, Intel Core i3-1115G4 (2 inti / 4 thread), RAM 8 GB, Windows 11',
  repo: process.env.REPO_URL || 'https://github.com/Brayen077/ddbms-toko',
  mk: process.env.MATKUL || 'Komputasi Paralel dan Terdistribusi A',
  prodi: 'Program Studi Teknik Informatika', fak: 'Fakultas Sains dan Teknologi', univ: 'Universitas Muhammadiyah Sukabumi',
};
const env = has('env.json') ? read('env.json') : {};
const fail = read('failure.json'), indoubt = read('indoubt.json'), part = read('participant-failure.json');

// ---------- benchmark: rata-rata semua putaran (results/benchmark.json + results/run*/benchmark.json)
const runs = [read('benchmark.json')];
for (const d of fs.readdirSync(DIR).filter((d) => /^run\d+$/.test(d)).sort())
  if (fs.existsSync(path.join(DIR, d, 'benchmark.json'))) runs.push(JSON.parse(fs.readFileSync(path.join(DIR, d, 'benchmark.json'), 'utf8')));
const EPS = ['/customers/7', '/customers', '/products'];
const bench = [];
for (const ep of EPS) for (const n of [1, 2, 3]) {
  const xs = runs.map((r) => r.find((x) => x.endpoint === ep && x.shards === n)).filter(Boolean);
  if (!xs.length) continue;
  const avg = (k) => xs.reduce((a, x) => a + x[k], 0) / xs.length;
  bench.push({ ep, n, rps: Math.round(avg('rps')), rpsAll: xs.map((x) => x.rps), lat: +avg('lat_avg_ms').toFixed(2), p99: +avg('lat_p99_ms').toFixed(1), errors: xs.reduce((a, x) => a + x.errors + x.non2xx, 0) });
}
const B = (ep, n) => bench.find((b) => b.ep === ep && b.n === n) || { rps: 0, lat: 0, p99: 0 };
const pct = (a, b) => ((b - a) / a) * 100;
const fmtPct = (v) => `${v >= 0 ? 'naik' : 'turun'} ${Math.abs(v).toFixed(1).replace('.', ',')}%`;
const num = (v) => Number(v).toLocaleString('id-ID');
const ms = (v) => String(v).replace('.', ',');

// ---------- grafik: small multiples batang (satu panel per endpoint, sumbu sendiri; bukan dual-axis)
const COLORS = { 1: '#84b9f3', 2: '#338ced', 3: '#1757ac' }; // ramp biru ordinal: 1 -> 3 shard
function panel(ep, x0, metric, label) {
  const W = 210, H = 150, vals = [1, 2, 3].map((n) => B(ep, n)[metric]);
  const max = Math.max(...vals) * 1.18, bw = 44, gap = 16, base = 30 + H;
  let s = `<text x="${x0}" y="16" class="pt">${ep}</text>`;
  s += `<line x1="${x0}" y1="${base}" x2="${x0 + W}" y2="${base}" stroke="#98a2b3" stroke-width="1"/>`;
  vals.forEach((v, i) => {
    const h = (v / max) * H, x = x0 + 18 + i * (bw + gap), y = base - h;
    s += `<path d="M${x},${base} V${y + 4} q0,-4 4,-4 h${bw - 8} q4,0 4,4 V${base} Z" fill="${COLORS[i + 1]}"/>`;
    s += `<text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" class="pv">${metric === 'rps' ? num(v) : ms(v)}</text>`;
    s += `<text x="${x + bw / 2}" y="${base + 14}" text-anchor="middle" class="pl">${i + 1} shard</text>`;
  });
  return s + `<text x="${x0}" y="${base + 30}" class="pl">${label}</text>`;
}
const chart = (metric, label) => `<svg viewBox="0 0 720 222" width="100%" role="img" aria-label="${label} per endpoint untuk 1, 2, 3 shard">
  <style>.pt{font:600 12px sans-serif;fill:#1d2433}.pv{font:11px sans-serif;fill:#1d2433}.pl{font:10px sans-serif;fill:#667085}</style>
  ${EPS.map((ep, i) => panel(ep, 10 + i * 240, metric, label)).join('')}</svg>`;

// ---------- tabel kegagalan
const CLASS = {
  'GET /customers/{id di shard1}': ['Sukses', 'CP per kunci — data shard sehat tetap terlayani'],
  'GET /customers/{id di shard2}': ['Gagal 503', 'CP — tidak ada salinan, lebih baik galat daripada data salah'],
  'GET /customers/{id di shard3}': ['Sukses', 'CP per kunci'],
  'GET /customers (scatter, strict)': ['Gagal 503', 'CP — tidak mengembalikan daftar yang tidak lengkap'],
  'GET /customers?partial=1 (scatter, AP)': ['Parsial', 'AP — tetap menjawab, ditandai partial'],
  'GET /products (failover replika)': ['Sukses', 'AP untuk baca (replika lain melayani)'],
  'POST /products (2PC ke semua replika)': ['Gagal 503', 'CP — write-all butuh semua replika'],
  'POST /transfer shard1 -> shard2 (2PC)': ['Gagal 503 (abort)', 'CP — 2PC abort, saldo utuh'],
  'POST /transfer shard1 -> shard3 (2PC)': ['Sukses', 'CP — partisipan tidak menyentuh shard mati'],
  'POST /transfer shard1 -> shard1 (lokal)': ['Sukses', 'Transaksi lokal, tidak terdampak'],
  'POST /orders (pelanggan shard1)': ['Sukses', 'Transaksi lokal (co-location)'],
  'GET /total-balance (agregasi)': ['Gagal 503', 'CP — total parsial menyesatkan'],
};
const failRows = fail.down.map((d) => {
  const up = fail.up.find((u) => u.name === d.name);
  const [hasil, cls] = CLASS[d.name] || [String(d.status), ''];
  return `<tr><td><code>${d.name}</code></td><td>${d.status}</td><td>${hasil}</td><td class="n">${d.ms}</td><td>${up ? up.status : '-'}</td><td>${cls}</td></tr>`;
}).join('');

const ia = indoubt.crash_after_decision, ib = indoubt.crash_before_decision, ic = indoubt.auto_recovery, idd = indoubt.inconsistent_manual;
const bal = (x) => `${num(x.A)} / ${num(x.B)}`;
const tot = (x) => num(x.total);

const benchRows = bench.map((b) => `<tr><td><code>${b.ep}</code></td><td>${b.n}</td><td class="n">${num(b.rps)}${b.rpsAll.length > 1 ? ` <span class="m">(${b.rpsAll.map(num).join(' / ')})</span>` : ''}</td><td class="n">${ms(b.lat)}</td><td class="n">${ms(b.p99)}</td><td class="n">${b.errors}</td></tr>`).join('');

const c1 = B('/customers', 1), c3 = B('/customers', 3), k1 = B('/customers/7', 1), k3 = B('/customers/7', 3), p1 = B('/products', 1), p3 = B('/products', 3);
const ratio = (k1.rps / c1.rps).toFixed(1).replace('.', ',');
const stats = has('sample-stats.json') ? read('sample-stats.json').per_shard : [];
const totalCust = stats.reduce((a, s) => a + s.customers, 0);

// screenshot bukti dari docs/bukti (dilewati bila file tidak ada)
const shot = (f) => fs.existsSync(path.join(ROOT, 'docs', 'bukti', f));
const fig = (f, cap, style = 'width:100%') => shot(f) ? `<figure><img src="../docs/bukti/${f}" style="${style};border:1px solid #ccc"><div class="cap">${cap}</div></figure>` : '';
const pair = (a, b, cap) => shot(a) && shot(b) ? `<figure><div style="display:flex;gap:8pt;align-items:flex-start"><img src="../docs/bukti/${a}" style="width:50%;border:1px solid #ccc"><img src="../docs/bukti/${b}" style="width:50%;border:1px solid #ccc"></div><div class="cap">${cap}</div></figure>` : '';

const html = `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Laporan Proyek Akhir DDBMS - ${ID.nim}</title>
<style>
@page { size: A4; margin: 20mm 18mm 18mm; }
body { font: 10.5pt/1.5 "Times New Roman", Georgia, serif; color: #111; margin: 0; }
h1 { font-size: 15pt; margin: 0 0 6pt; } h2 { font-size: 13pt; margin: 16pt 0 6pt; border-bottom: 1px solid #ccc; padding-bottom: 2pt; break-after: avoid; }
h3 { font-size: 11pt; margin: 10pt 0 4pt; break-after: avoid; }
p { margin: 0 0 6pt; text-align: justify; } ul, ol { margin: 0 0 6pt; padding-left: 18pt; } li { margin-bottom: 2pt; }
table { width: 100%; border-collapse: collapse; margin: 4pt 0 8pt; font-size: 9pt; break-inside: avoid; }
th, td { border: 1px solid #bbb; padding: 3pt 5pt; text-align: left; vertical-align: top; } th { background: #f0f2f5; }
td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } .m { color: #667085; font-size: 8pt; }
code { font: 8.5pt Consolas, "DejaVu Sans Mono", monospace; } pre { font: 8pt/1.35 Consolas, "DejaVu Sans Mono", monospace; background: #f5f6f8; border: 1px solid #ddd; padding: 6pt; white-space: pre-wrap; break-inside: avoid; margin: 4pt 0 8pt; }
.cap { font-size: 9pt; color: #444; text-align: center; margin: 2pt 0 10pt; } figure { margin: 6pt 0; break-inside: avoid; }
.note { border-left: 3px solid #338ced; background: #f3f8fe; padding: 5pt 8pt; font-size: 9.5pt; margin: 6pt 0 8pt; }
.cover { height: 250mm; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; break-after: page; }
.cover h1 { font-size: 18pt; line-height: 1.3; } .cover .sub { font-size: 12pt; margin-bottom: 40pt; }
.cover .id { font-size: 12pt; line-height: 1.8; margin-top: 40pt; } .logo { width: 90pt; height: 90pt; border: 2px solid #1757ac; border-radius: 50%; display: flex; align-items: center; justify-content: center; font: 700 22pt sans-serif; color: #1757ac; }
.legend { font: 9pt sans-serif; display: flex; gap: 14pt; justify-content: center; } .legend i { display: inline-block; width: 10pt; height: 10pt; border-radius: 2pt; margin-right: 4pt; vertical-align: -1pt; }
.pb { break-before: page; }
</style></head><body>

<section class="cover">
  <div class="sub">LAPORAN PROYEK AKHIR</div>
  <h1>Toko Online Terdistribusi:<br>Sharding, Replikasi, Query Terdistribusi,<br>dan Transaksi Two-Phase Commit</h1>
  <div class="sub" style="margin-bottom:0">Mata Kuliah ${ID.mk}</div>
  <div class="id">Disusun oleh:<br><b>${ID.nama}</b><br>NIM ${ID.nim}<br>Kelas ${ID.kelas}</div>
  <div class="id" style="margin-top:24pt;font-size:11pt">Repositori kode:<br><a href="${ID.repo}" style="color:#1757ac">${ID.repo}</a></div>
  <div class="id" style="margin-top:36pt">${ID.prodi}<br>${ID.fak}<br>${ID.univ}<br>${new Date().getFullYear()}</div>
</section>

<h2>1. Pendahuluan dan Tujuan</h2>
<p>Proyek ini membangun aplikasi web toko online sederhana di atas database terdistribusi. Domain e-commerce dipilih karena paling ringkas tetapi tetap memuat semua persoalan inti DDBMS: data pelanggan yang tumbuh besar (perlu di-shard), katalog produk yang kecil dan sering dibaca (cocok direplikasi), laporan penjualan lintas wilayah (agregasi lintas shard), dan transfer saldo antar pelanggan (transaksi lintas shard yang wajib atomik).</p>
<p>Seluruh kode sumber, skrip pengujian, dan hasil mentah pengujian tersedia di repositori <a href="${ID.repo}">${ID.repo}</a>.</p>
<p>Tujuan proyek: (1) menjalankan 3 shard PostgreSQL dengan Docker Compose; (2) menerapkan dan menjustifikasi strategi fragmentasi dan alokasi; (3) menyediakan query satu shard, scatter-gather, dan agregasi lintas shard; (4) menerapkan transaksi lintas shard dengan Two-Phase Commit (2PC) beserta penanganan kegagalannya; (5) menguji kegagalan node dan menganalisis CAP/PACELC per fitur; (6) mengukur performa dengan autocannon pada konfigurasi 1, 2, dan 3 shard.</p>

<h2>2. Arsitektur Sistem</h2>
<figure><svg viewBox="0 0 720 250" width="100%" role="img" aria-label="Arsitektur sistem">
<style>.bx{fill:#fff;stroke:#1d2433;stroke-width:1.2}.hd{font:600 12px sans-serif;fill:#1d2433}.tx{font:10.5px sans-serif;fill:#475467}.ar{stroke:#475467;stroke-width:1.2;fill:none;marker-end:url(#a)}</style>
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#475467"/></marker></defs>
<rect x="10" y="95" width="120" height="60" rx="6" class="bx"/><text x="70" y="120" text-anchor="middle" class="hd">Klien</text><text x="70" y="137" text-anchor="middle" class="tx">Browser / autocannon</text>
<line x1="130" y1="125" x2="190" y2="125" class="ar"/><text x="160" y="117" text-anchor="middle" class="tx">HTTP</text>
<rect x="190" y="20" width="250" height="210" rx="6" class="bx"/><text x="315" y="42" text-anchor="middle" class="hd">API Express (Node.js) :3000</text>
<text x="205" y="68" class="tx">• Global catalog: md5(customer_id) mod N</text><text x="205" y="88" class="tx">• Query router: 1 shard / scatter-gather</text>
<text x="205" y="108" class="tx">• Agregasi: map di shard, reduce di router</text><text x="205" y="128" class="tx">• Transaction manager: koordinator 2PC</text>
<text x="205" y="148" class="tx">• Failover baca replika products</text><text x="205" y="168" class="tx">• Loop recovery in-doubt (tiap 5 detik)</text>
<rect x="215" y="185" width="200" height="32" rx="4" fill="#f3f8fe" stroke="#338ced"/><text x="315" y="205" text-anchor="middle" class="tx">data/coordinator.log (fsync)</text>
<line x1="440" y1="125" x2="510" y2="50" class="ar"/><line x1="440" y1="125" x2="510" y2="125" class="ar"/><line x1="440" y1="125" x2="510" y2="200" class="ar"/>
<text x="474" y="100" text-anchor="middle" class="tx">pg</text>
${[0, 1, 2].map((i) => `<rect x="510" y="${20 + i * 75}" width="200" height="60" rx="6" class="bx"/><text x="610" y="${43 + i * 75}" text-anchor="middle" class="hd">shard${i + 1} · PostgreSQL 16 :${5433 + i}</text><text x="610" y="${62 + i * 75}" text-anchor="middle" class="tx">customers, accounts, orders (fragmen)</text><text x="610" y="${74 + i * 75}" text-anchor="middle" class="tx">products (replika penuh)</text>`).join('')}
</svg><div class="cap">Gambar 1. Arsitektur: satu lapisan aplikasi sebagai router dan koordinator, tiga shard PostgreSQL di Docker Compose.</div></figure>
<table><tr><th>Komponen DDBMS</th><th>Implementasi pada proyek</th></tr>
<tr><td>Global catalog / directory</td><td><code>src/shards.js</code>: daftar shard (port 5433–5435) dan fungsi distribusi <code>md5(customer_id) mod N</code>; tabel replikasi diketahui statis (products).</td></tr>
<tr><td>Global query processor</td><td><code>src/server.js</code>: memilih satu shard bila shard key ada di predikat, selain itu scatter ke semua shard lalu menggabungkan (merge, sort, reduce).</td></tr>
<tr><td>Global transaction manager</td><td><code>src/twopc.js</code>: koordinator 2PC dengan log keputusan tahan crash dan prosedur recovery otomatis.</td></tr>
<tr><td>Local DBMS</td><td>Tiga kontainer <code>postgres:16-alpine</code> dengan <code>max_prepared_transactions=50</code>; masing-masing menjamin ACID lokal.</td></tr></table>
<p>Setiap kontainer dibatasi 256 MB RAM dan 0,75 CPU serta parameter memori PostgreSQL dikecilkan (<code>shared_buffers=32MB</code>), sehingga tiga shard ditambah API berjalan nyaman di WSL2 pada laptop RAM 8 GB.</p>
${fig('01-docker-ps-seed.png', 'Gambar 2. <code>docker compose ps</code>: ketiga shard berstatus <i>healthy</i>, dan <code>npm run seed</code> menyebar 1.000 pelanggan ke tiga shard.')}

<h2>3. Desain Data: Fragmentasi dan Alokasi</h2>
<h3>3.1 Skema</h3>
<p>Skema yang sama dipasang di setiap shard melalui <code>init.sql</code>: <code>customers(id, name, region)</code>, <code>accounts(customer_id, balance CHECK ≥ 0)</code>, <code>orders(id, customer_id, product_id, qty, total)</code>, dan <code>products(id, name, price)</code>.</p>
<h3>3.2 Strategi dan justifikasi</h3>
<table><tr><th>Tabel</th><th>Strategi</th><th>Kunci</th><th>Justifikasi</th></tr>
<tr><td>customers</td><td>Fragmentasi horizontal, hash sharding</td><td>id</td><td>Tabel terbesar dan terus tumbuh. Akses paling sering berdasarkan id (halaman profil, checkout), jadi hash pada id mengarahkan permintaan ke tepat satu shard dan menyebar beban merata tanpa hotspot.</td></tr>
<tr><td>accounts</td><td>Fragmentasi horizontal turunan (co-located)</td><td>customer_id</td><td>Selalu diakses bersama pelanggannya. Kunci yang sama membuat JOIN customers–accounts terjadi lokal dan transfer antar akun dalam shard yang sama cukup transaksi lokal.</td></tr>
<tr><td>orders</td><td>Fragmentasi horizontal turunan (co-located)</td><td>customer_id</td><td>Pesanan dibuat dan dibaca per pelanggan. Pembuatan pesanan (kurangi saldo + simpan pesanan) menjadi transaksi satu shard tanpa 2PC.</td></tr>
<tr><td>products</td><td>Replikasi penuh di semua shard</td><td>—</td><td>Kecil (puluhan baris), sangat sering dibaca dan di-JOIN dengan orders, jarang ditulis. Replikasi membuat JOIN lokal dan pembacaan tetap tersedia saat satu node mati. Penulisan memakai read-one/write-all yang dibungkus 2PC agar semua replika identik.</td></tr></table>
<p><b>Mengapa hash, bukan range atau geografis?</b> Range sharding pada id berurutan akan menumpuk pelanggan baru di shard terakhir (hotspot penulisan). Sharding geografis berdasarkan region menarik secara lokalitas, tetapi wilayah Jawa jauh lebih padat sehingga satu shard menanggung beban paling besar. Hash MD5 memberi sebaran seimbang; kekurangannya, query berdasarkan region menjadi scatter-gather dan penambahan shard menggeser banyak kunci (dapat diatasi dengan consistent hashing).</p>
${stats.length ? `<h3>3.3 Sebaran data dan kebenaran fragmentasi</h3>
<table><tr><th>Shard</th>${stats.map((s) => `<th>${s.shard}</th>`).join('')}<th>Total</th></tr>
<tr><td>Pelanggan</td>${stats.map((s) => `<td class="n">${num(s.customers)}</td>`).join('')}<td class="n">${num(totalCust)}</td></tr>
<tr><td>Pesanan</td>${stats.map((s) => `<td class="n">${num(s.orders)}</td>`).join('')}<td class="n">${num(stats.reduce((a, s) => a + s.orders, 0))}</td></tr>
<tr><td>Produk (replika)</td>${stats.map((s) => `<td class="n">${s.products}</td>`).join('')}<td>identik</td></tr></table>
<p>Selisih jumlah pelanggan antar shard hanya ${Math.max(...stats.map((s) => s.customers)) - Math.min(...stats.map((s) => s.customers))} baris (${(((Math.max(...stats.map((s) => s.customers)) - Math.min(...stats.map((s) => s.customers))) / totalCust) * 100).toFixed(1).replace('.', ',')}% dari total). Ketiga aturan kebenaran terpenuhi: <i>completeness</i> — jumlah baris semua fragmen sama dengan ${num(totalCust)} pelanggan yang dimasukkan; <i>reconstruction</i> — <code>GET /customers</code> (union seluruh fragmen) mengembalikan ${num(totalCust)} baris; <i>disjointness</i> — fungsi hash deterministik memetakan setiap id ke tepat satu shard dan uji fungsional menunjukkan <code>/customers/7</code> hanya ditemukan di ${has('sample-customer7.json') ? read('sample-customer7.json').shard : 'satu shard'}.</p>` : ''}

<h2>4. Pemrosesan Query Terdistribusi</h2>
<table><tr><th>Jenis</th><th>Endpoint</th><th>Shard disentuh</th><th>Cara kerja</th></tr>
<tr><td>Satu shard</td><td><code>GET /customers/:id</code></td><td>1</td><td>Router menghitung md5(id) mod N, JOIN customers–accounts dijalankan lokal.</td></tr>
<tr><td>Scatter-gather</td><td><code>GET /customers[?region=]</code></td><td>N</td><td>Query paralel ke semua shard (<code>Promise.allSettled</code>), hasil digabung dan diurutkan berdasarkan id di router.</td></tr>
<tr><td>Agregasi map-reduce</td><td><code>GET /total-balance</code></td><td>N</td><td>Map: tiap shard menghitung SUM dan COUNT lokal. Reduce: router menjumlahkan.</td></tr>
<tr><td>Agregasi GROUP BY</td><td><code>GET /report/sales-by-region</code></td><td>N</td><td>Tiap shard mengirim (region, jumlah pesanan, total) parsial. Rata-rata dihitung di router sebagai Σtotal / Σjumlah — bukan rata-rata dari rata-rata, yang akan salah bila ukuran fragmen berbeda.</td></tr>
<tr><td>JOIN lokal + merge</td><td><code>GET /report/top-products</code></td><td>N</td><td>orders di-JOIN dengan products (replika) di setiap shard tanpa transfer data, lalu hasilnya digabung.</td></tr>
<tr><td>Baca replika</td><td><code>GET /products</code></td><td>1 (acak)</td><td>Satu replika dipilih acak; bila gagal, mencoba replika lain (failover).</td></tr></table>
${has('sample-total.json') ? `<pre>$ curl localhost:3000/total-balance
${JSON.stringify(read('sample-total.json'))}
$ curl -I localhost:3000/customers   →   ${has('sample-scatter-headers.txt') ? fs.readFileSync(path.join(DIR, 'sample-scatter-headers.txt'), 'utf8').trim() : ''}</pre>` : ''}
<p>Header <code>X-Shards-Touched</code> dikirim pada setiap respons sehingga jumlah shard yang disentuh tiap query dapat dibuktikan.</p>
${fig('02-psql-curl.png', 'Gambar 3. Skema tabel di shard1 (<code>\\dt</code>), <code>max_prepared_transactions = 50</code> untuk 2PC, sebaran data (<code>/stats</code>), query satu shard (<code>/customers/7</code> → shard1), dan agregasi lintas shard (<code>/total-balance</code>).')}
${fs.existsSync(path.join(ROOT, 'docs', 'ui.png')) ? `<figure><img src="../docs/ui.png" style="width:78%;display:block;margin:0 auto;border:1px solid #ccc"><div class="cap">Gambar 4. Antarmuka web di laptop: kartu status ketiga shard beserta jumlah data, query satu shard, scatter-gather, transfer saldo dengan alur 2PC bergambar, produk yang dibaca dari satu replika (shard3), agregasi lintas shard (total Rp 814.000.000 dari jumlah tiap shard), dan panel uji kegagalan dengan status CAP tiap fitur.</div></figure>` : ''}

<h2 class="pb">5. Transaksi Lintas Shard: Two-Phase Commit</h2>
<p><code>POST /transfer</code> memindahkan saldo antar pelanggan. Bila kedua akun berada di shard yang sama, router memakai transaksi lokal biasa. Bila berbeda, koordinator menjalankan 2PC. <code>POST /products</code> juga memakai 2PC karena harus menulis ke semua replika secara atomik.</p>
<ol>
<li><b>Kerja lokal.</b> BEGIN di setiap partisipan (urut berdasarkan nomor shard untuk mengurangi deadlock), lalu UPDATE saldo. CHECK <code>balance ≥ 0</code> bertindak sebagai validasi.</li>
<li><b>Fase prepare (voting).</b> <code>PREPARE TRANSACTION 'gid'</code> di setiap partisipan. Galat apa pun — saldo kurang, duplikat, shard mati, timeout koneksi 2 detik — dihitung sebagai vote NO dan seluruh transaksi di-abort.</li>
<li><b>Commit point.</b> Keputusan COMMIT ditulis ke <code>data/coordinator.log</code> dengan <code>fsync</code> sebelum diumumkan ke partisipan.</li>
<li><b>Fase commit.</b> <code>COMMIT PREPARED 'gid'</code> di setiap partisipan. Partisipan yang tidak dapat dihubungi dicatat sebagai <code>pending_commit</code> dan diselesaikan oleh loop recovery.</li>
</ol>
<p><b>Prosedur recovery</b> (saat koordinator start dan setiap 5 detik): baca <code>pg_prepared_xacts</code> di tiap shard; jika log berisi keputusan COMMIT untuk gid tersebut jalankan <code>COMMIT PREPARED</code>, selain itu <code>ROLLBACK PREPARED</code> (<i>presumed abort</i>). Agar permintaan tidak menggantung tanpa batas saat ada lock milik transaksi in-doubt, koneksi memakai <code>lock_timeout=3s</code> dan <code>statement_timeout=5s</code>.</p>
<h3>5.1 Hasil pengujian kegagalan 2PC</h3>
<p>Akun A = ${indoubt.A} (shard1), B = ${indoubt.B} (shard2). Crash koordinator disimulasikan dengan <code>kill -9</code> saat jeda <code>COMMIT_DELAY</code> (setelah keputusan dicatat) atau <code>PREPARE_DELAY</code> (sebelum keputusan dicatat).</p>
<table><tr><th>Skenario</th><th>Keputusan di log</th><th>Penyelesaian</th><th>Saldo A / B sebelum</th><th>Saldo A / B sesudah</th><th>Total saldo</th></tr>
<tr><td>Transfer 250 sukses + crash setelah keputusan</td><td>${ia.decision_in_log}</td><td>Recovery: ${ia.recovery.map((r) => `${r.action} di ${r.shard}`).join(', ')}</td><td class="n">${bal(ia.before)}</td><td class="n">${bal(ia.after)}</td><td class="n">${tot(ia.before)} → ${tot(ia.after)}</td></tr>
<tr><td>Crash sebelum keputusan</td><td>${ib.decision_in_log}</td><td>Recovery: ${ib.recovery.map((r) => `${r.action} di ${r.shard}`).join(', ')}</td><td class="n">${bal(ib.before)}</td><td class="n">${bal(ib.after)}</td><td class="n">${tot(ib.before)} → ${tot(ib.after)}</td></tr>
<tr><td>Crash, koordinator hidup lagi (recovery otomatis)</td><td>${ic.decision_in_log}</td><td>Selesai ${num(ic.resolved_ms_after_restart)} ms setelah start</td><td class="n">${bal(ic.before)}</td><td class="n">${bal(ic.after)}</td><td class="n">${tot(ic.before)} → ${tot(ic.after)}</td></tr>
<tr><td>Partisipan shard2 mati di fase commit</td><td>COMMIT</td><td>Respons sukses dengan <code>pending_commit: [${part.response.pending_commit.join(', ')}]</code>; shard2 di-commit ${num(part.resolved_within_ms_after_restart)} ms setelah hidup</td><td class="n">${bal(part.before)}</td><td class="n">${bal(part.after)}</td><td class="n">${tot(part.before)} → ${tot(part.after)}</td></tr>
<tr><td>Pemulihan manual salah: COMMIT di shard1, ROLLBACK di shard2</td><td>COMMIT</td><td>Manual (tidak konsisten)</td><td class="n">${bal(idd.before)}</td><td class="n">${bal(idd.after)}</td><td class="n"><b>${tot(idd.before)} → ${tot(idd.after)}</b></td></tr></table>
<p>Pada empat skenario pertama total saldo seluruh sistem tidak berubah: invarian atomisitas terjaga. Selama transaksi menggantung, transfer baru yang menyentuh akun A tertahan lalu gagal <b>${ia.blocked_request.status}</b> setelah <b>${num(ia.blocked_request.ms)} ms</b> (“${ia.blocked_request.error}”), sedangkan pembacaan akun A tetap sukses dalam ${ia.read_while_blocked.ms} ms karena MVCC PostgreSQL tidak memblokir pembaca. Inilah sifat <i>blocking</i> 2PC: partisipan yang sudah vote YES tidak boleh memutuskan sendiri dan menahan lock sampai koordinator (atau prosedur recovery) memberi keputusan. Skenario terakhir menunjukkan mengapa keputusan harus datang dari log koordinator: COMMIT di satu shard dan ROLLBACK di shard lain membuat ${num(idd.before.total - idd.after.total)} rupiah “hilang” — sifat <b>atomicity</b> dan <b>consistency</b> dilanggar (data dipulihkan setelah pengujian).</p>
<p><b>2PC dibanding Saga.</b> Saga memecah transfer menjadi transaksi lokal berurutan (debit A, kredit B) dengan kompensasi (kredit balik A) bila langkah berikutnya gagal. Saga tidak menahan lock antar node sehingga lebih tersedia dan cepat, tetapi ada jendela waktu ketika uang sudah keluar dari A dan belum masuk ke B (tidak terisolasi). Untuk saldo dalam satu sistem dengan jumlah node kecil, 2PC dipilih karena memberi atomisitas dan isolasi penuh; Saga lebih cocok untuk alur panjang lintas layanan (pembayaran, pengiriman).</p>

<h2>6. Pengujian Kegagalan Node dan Analisis CAP/PACELC</h2>
<p>Shard2 dimatikan (<code>docker compose stop shard2</code>), setiap fitur diuji, lalu shard2 dinyalakan kembali tanpa intervensi lain. ID uji: shard1 = ${fail.ids.shard1.join(', ')}; shard2 = ${fail.ids.shard2}; shard3 = ${fail.ids.shard3}.</p>
<table><tr><th>Fitur</th><th>HTTP saat shard2 mati</th><th>Hasil</th><th>Waktu (ms)</th><th>HTTP setelah pulih</th><th>Klasifikasi</th></tr>${failRows}</table>
<p>Total saldo sebelum pengujian ${num(fail.total_before)}, sesudah ${num(fail.total_after)}; selisihnya ${num(fail.total_before - fail.total_after)} tepat sama dengan nilai pesanan yang berhasil dibuat (${fail.invariant_ok ? 'invarian terpenuhi' : 'invarian TIDAK terpenuhi'}). Setelah pulih tidak ada transaksi prepared yang tersisa di shard mana pun, dan semua fitur kembali normal tanpa restart aplikasi. Galat muncul cepat (dalam hitungan milidetik) karena port shard yang mati langsung menolak koneksi; pada partisi jaringan yang paketnya hilang, deteksi mengikuti <code>connectionTimeoutMillis</code> = 2 detik.</p>
${fig('03-uji-kegagalan-2pc.png', 'Gambar 5. Keluaran <code>npm run test:all</code>: uji shard2 mati dan pulih (Bagian 6) serta empat skenario crash koordinator 2PC (Bagian 5.1).', 'width:88%;display:block;margin:0 auto')}
<table><tr><th>Fitur</th><th>Saat partisi (P): A atau C?</th><th>Saat normal (E): L atau C?</th><th>Alasan</th></tr>
<tr><td>Baca pelanggan by id</td><td>PC (per kunci)</td><td>EL/EC — tidak ada trade-off</td><td>Hanya satu salinan; kunci di shard mati tidak tersedia, kunci lain tetap tersedia. Tanpa replika tidak ada risiko baca basi.</td></tr>
<tr><td>Daftar pelanggan (strict)</td><td>PC</td><td>EC</td><td>Menolak hasil tidak lengkap. Biaya latensi: harus menunggu shard paling lambat.</td></tr>
<tr><td>Daftar pelanggan (<code>?partial=1</code>)</td><td>PA</td><td>EL</td><td>Tetap menjawab dengan data dari shard hidup dan menandai <code>partial: true</code>; cocok untuk tampilan katalog/dashboard.</td></tr>
<tr><td>Baca products</td><td>PA</td><td>EL</td><td>Satu replika cukup; failover menjamin ${fail.down.find((d) => d.name.startsWith('GET /products')).body}. Karena penulisan sinkron (2PC), replika yang hidup tidak basi.</td></tr>
<tr><td>Tulis products</td><td>PC</td><td>EC</td><td>Write-all + 2PC: butuh semua replika, membayar latensi 2 round trip ke N node.</td></tr>
<tr><td>Transfer saldo</td><td>PC</td><td>EC</td><td>Uang tidak boleh tercipta atau hilang; lebih baik menolak (503) daripada tidak konsisten. Transfer yang tidak melibatkan shard mati tetap berjalan.</td></tr>
<tr><td>Buat pesanan</td><td>PC (per pelanggan)</td><td>EL</td><td>Transaksi satu shard berkat co-location; tidak terdampak kegagalan shard lain.</td></tr>
<tr><td>Total saldo / laporan</td><td>PC</td><td>EC</td><td>Agregat parsial menyesatkan untuk keuangan, maka dikembalikan 503.</td></tr></table>
<p>Jika penulisan products diizinkan hanya ke replika yang hidup (replikasi asinkron), sistem menjadi PA/EL untuk katalog tetapi replika yang tertinggal akan menyajikan harga lama dan JOIN pesanan bisa memakai harga berbeda antar shard. Untuk katalog toko yang lebih penting tetap terbuka, hal ini dapat diterima dengan mekanisme sinkronisasi ulang; untuk saldo tidak dapat diterima. Contoh nyata: perbankan dan stok tiket memilih CP; linimasa media sosial, jumlah “suka”, dan katalog belanja memilih AP.</p>

<h2 class="pb">7. Benchmark Performa</h2>
<div class="note"><b>Lingkungan uji:</b> ${ID.perangkat}. ${/WSL/.test(env.os || '') ? 'Pengujian berjalan di dalam WSL2 yang dibatasi lewat <code>.wslconfig</code> (memory=3GB, processors=2), sehingga sistem di dalam WSL melihat: ' : ''}${env.os || '-'}; CPU ${env.cpu || '-'}; RAM ${env.ram_gb ? String(env.ram_gb).replace('.', ',') + ' GB' : '-'}; Node.js ${env.node || '-'}; shard: ${env.shard_runtime || '-'}; beban: ${env.load || '-'}. Seluruh shard, API, dan autocannon berjalan di mesin yang sama. ${runs.length > 1 ? `Nilai adalah rata-rata ${runs.length} putaran; angka dalam kurung adalah req/s tiap putaran.` : ''} Setiap konfigurasi diawali reset data, seeding ulang, dan pemanasan 3 detik.</div>
<table><tr><th>Endpoint</th><th>Shard</th><th>Requests/sec</th><th>Latensi rata-rata (ms)</th><th>Latensi p99 (ms)</th><th>Galat</th></tr>${benchRows}</table>
${pair('04-benchmark-putaran1.png', '05-benchmark-putaran2.png', 'Gambar 6. Keluaran autocannon di terminal WSL: dua putaran benchmark 1, 2, dan 3 shard yang dirata-ratakan pada tabel di atas.')}
<figure>${chart('rps', 'Requests/sec (lebih tinggi lebih baik)')}
${chart('p99', 'Latensi p99 dalam ms (lebih rendah lebih baik)')}
<div class="legend"><span><i style="background:${COLORS[1]}"></i>1 shard</span><span><i style="background:${COLORS[2]}"></i>2 shard</span><span><i style="background:${COLORS[3]}"></i>3 shard</span></div>
<div class="cap">Gambar 7. Throughput dan latensi p99 per endpoint. Setiap panel memiliki skala sendiri.</div></figure>
<h3>7.1 Analisis</h3>
<p><b>Query satu shard (<code>/customers/7</code>)</b> mencapai ${num(Math.min(k1.rps, B('/customers/7', 2).rps, k3.rps))}–${num(Math.max(k1.rps, B('/customers/7', 2).rps, k3.rps))} req/s dengan p99 sekitar ${ms(k3.p99)} ms dan ${Math.abs(pct(k1.rps, k3.rps)) < 10 ? 'hanya berubah sedikit' : 'berubah'} antara 1 dan 3 shard (${fmtPct(pct(k1.rps, k3.rps))}${Math.abs(pct(k1.rps, k3.rps)) < 10 ? ', setara variasi antar putaran' : ''}). Ini sesuai teori: router hanya menghitung hash lalu mengirim satu query berindeks primary key, sehingga biayanya tidak bergantung pada jumlah shard. Pada mesin terpisah, throughput query jenis ini akan naik hampir linear karena beban tiap node berkurang.</p>
<p><b>Scatter-gather (<code>/customers</code>)</b> sekitar ${ratio} kali lebih lambat daripada query satu shard karena setiap permintaan menarik ${num(totalCust || 1000)} baris dari semua shard, lalu router menggabungkan, mengurutkan, dan menserialisasi JSON. Throughput-nya ${fmtPct(pct(c1.rps, c3.rps))} dari 1 ke 3 shard dan latensi rata-rata berubah dari ${ms(c1.lat)} ke ${ms(c3.lat)} ms (p99 ${ms(c1.p99)} → ${ms(c3.p99)} ms): jumlah data total sama, tetapi setiap shard tambahan menambah satu round trip, satu koneksi, dan satu langkah merge, serta latensi akhir ditentukan oleh shard paling lambat (<i>tail latency</i>). Jika shard menjadi 10, tren ini makin terasa; mitigasinya adalah paginasi, menyertakan shard key dalam predikat, atau menyimpan ringkasan di tabel materialized.</p>
<p><b>Baca replika (<code>/products</code>)</b> paling cepat (${num(p1.rps)} req/s pada 1 shard) karena tabelnya kecil dan hanya satu replika yang dibaca. ${Math.abs(pct(p1.rps, p3.rps)) < 5 ? `Throughput relatif stabil pada 3 shard (${fmtPct(pct(p1.rps, p3.rps))}) karena kerja per permintaan tetap satu query ke satu replika.` : `Pada 3 shard throughput ${fmtPct(pct(p1.rps, p3.rps))}; kerja per permintaan tetap satu query ke satu replika, sehingga perbedaan ini kemungkinan berasal dari pembacaan acak yang tersebar ke tiga pool koneksi dan tiga cache PostgreSQL yang berbagi CPU yang sama.`} Manfaat replikasi di sini terutama ketersediaan (Bagian 6), bukan kecepatan.</p>
<p><b>Mengapa 3 shard tidak lebih cepat?</b> Semua shard berbagi CPU dan RAM laptop yang sama, dan aplikasi Node.js berjalan pada satu thread yang menjadi titik bottleneck. Sharding baru menambah kapasitas bila setiap shard punya sumber daya sendiri dan data cukup besar sehingga tidak muat di satu node. Hasil ini memperlihatkan biaya koordinasi sharding dengan jelas: query yang memuat shard key tetap murah, sedangkan query tanpa shard key membayar overhead yang tumbuh seiring jumlah shard. Karena itu desain data (Bagian 3) sengaja menempatkan operasi yang paling sering — lihat profil, buat pesanan, transfer dalam satu shard — pada jalur satu shard.</p>

<h2>8. Kesimpulan</h2>
<ol>
<li>Tiga shard PostgreSQL berjalan dengan Docker Compose; hash MD5 pada customer_id menyebar data dengan selisih kecil antar shard, dan ketiga aturan kebenaran fragmentasi terpenuhi.</li>
<li>Co-location customers–accounts–orders dan replikasi penuh products membuat operasi paling sering (profil, pesanan, JOIN produk) cukup diproses di satu shard.</li>
<li>Scatter-gather dan agregasi lintas shard berjalan benar, termasuk rata-rata yang dihitung dari (sum, count) parsial.</li>
<li>2PC dengan log koordinator dan recovery otomatis menjaga total saldo tetap konsisten pada crash koordinator di kedua titik dan pada partisipan yang mati di fase commit; pemulihan manual yang tidak konsisten terbukti melanggar atomisitas.</li>
<li>Saat satu shard mati, fitur keuangan memilih konsistensi (CP), sedangkan pembacaan katalog dan daftar parsial memilih ketersediaan (AP); sistem pulih sendiri tanpa intervensi.</li>
<li>Benchmark menunjukkan query satu shard stabil terhadap jumlah shard, sedangkan scatter-gather menurun seiring bertambahnya shard di satu mesin, sehingga pemilihan shard key yang sesuai pola akses adalah keputusan desain terpenting.</li>
</ol>
<h3>Lampiran: Cara Menjalankan</h3>
<pre>docker compose up -d                 # 3 shard
npm install
npm start                            # API + UI di http://localhost:3000 (terminal lain)
npm run seed                         # 1000 pelanggan, 500 pesanan, 8 produk
# hentikan npm start, lalu jalankan semua pengujian + benchmark:
npm run test:all
node report/build-report.js          # bangun ulang laporan dari results/</pre>
<p>Kode sumber lengkap, panduan WSL, dan hasil mentah pengujian (folder <code>results/</code>) tersedia di <a href="${ID.repo}">${ID.repo}</a>.</p>
</body></html>`;
fs.writeFileSync(OUT, html);
console.log('Laporan ditulis ke', path.relative(ROOT, OUT));

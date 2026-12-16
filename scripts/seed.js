// Isi data awal lewat API (sehingga data benar-benar melewati router shard).
// Pakai: node scripts/seed.js [jumlah_pelanggan] [jumlah_pesanan]
const base = process.env.BASE || 'http://localhost:3000';
const N = Number(process.argv[2] || 1000);
const ORDERS = Number(process.argv[3] || 500);
const REGIONS = ['Jawa Barat', 'Jawa Tengah', 'Jawa Timur', 'Sumatera', 'Kalimantan', 'Sulawesi'];
const PRODUCTS = [
  [1, 'Laptop', 9000000], [2, 'Mouse', 150000], [3, 'Keyboard', 400000], [4, 'Monitor', 1800000],
  [5, 'Flashdisk 64GB', 90000], [6, 'Headset', 250000], [7, 'Webcam', 350000], [8, 'Printer', 1500000],
];

const post = async (url, body) => {
  const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok && r.status !== 409) console.log(url, r.status, await r.text());
  return r;
};

async function pool(n, concurrency, fn) {
  let next = 1;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next <= n) await fn(next++);
  }));
}

(async () => {
  const t = Date.now();
  for (const [id, name, price] of PRODUCTS) await post('/products', { id, name, price });
  // saldo awal 1.000.000 agar cukup untuk beberapa pesanan
  await pool(N, 20, (i) => post('/customers', { id: i, name: `Pelanggan ${i}`, region: REGIONS[i % REGIONS.length], balance: 1000000 }));
  // pesanan acak, produk murah saja agar saldo tidak habis (deterministik)
  await pool(ORDERS, 20, (k) => post('/orders', {
    customer_id: ((k * 7919) % N) + 1, product_id: [2, 3, 5, 6, 7][k % 5], qty: 1 + (k % 2),
  }));
  const stats = await (await fetch(base + '/stats')).json();
  console.log(`selesai dalam ${Date.now() - t} ms`);
  console.table(stats.per_shard);
})();

# Toko Online Terdistribusi (Proyek Akhir DDBMS)

Aplikasi web toko online di atas **3 shard PostgreSQL** (Docker Compose) dengan:

- **Hash sharding** `md5(customer_id) mod N` untuk `customers`, `accounts`, `orders` (co-located)
- **Replikasi penuh** tabel `products` di semua shard (baca 1 replika + failover, tulis ke semua via 2PC)
- **Query satu shard**, **scatter-gather**, dan **agregasi lintas shard** (`/total-balance`, `/report/sales-by-region`, `/report/top-products`)
- **Two-Phase Commit** untuk transfer saldo lintas shard, dengan log koordinator + **recovery otomatis** transaksi in-doubt
- Skrip **uji kegagalan node**, **simulasi crash koordinator**, dan **benchmark autocannon** 1/2/3 shard
- Pembuat **laporan** otomatis dari hasil pengujian

```
ddbms-toko/
├─ docker-compose.yml      3 shard postgres:16-alpine (port 5433, 5434, 5435), dibatasi 256 MB/shard
├─ init.sql                skema (sama di setiap shard)
├─ src/
│  ├─ shards.js            global catalog + router hash (SHARD_COUNT=1|2|3)
│  ├─ twopc.js             koordinator 2PC + log + recovery
│  └─ server.js            API Express + UI (public/index.html)
├─ scripts/
│  ├─ seed.js              isi data (default 1000 pelanggan, 500 pesanan, 8 produk)
│  ├─ failure-test.js      matikan shard2, uji semua fitur, nyalakan lagi
│  ├─ indoubt-test.js      crash koordinator sebelum/sesudah keputusan 2PC
│  ├─ participant-failure-test.js   shard mati di fase COMMIT
│  ├─ bench.sh             autocannon untuk 1, 2, 3 shard
│  ├─ run-all.sh           semua pengujian + benchmark sekaligus
│  └─ prepared.js          lihat / selesaikan manual transaksi prepared
├─ report/build-report.js  bangun laporan HTML dari results/ (cetak ke PDF)
└─ docs/contoh-hasil/      contoh hasil pengujian (lingkungan uji pembuat)
```

---

## 1. Menyiapkan WSL agar ringan (sekali saja)

Semua dijalankan **di dalam WSL2 (Ubuntu)**, tidak perlu Docker Desktop.

### a. Batasi memori WSL
Buat file `C:\Users\<NamaAnda>\.wslconfig` (di Windows, pakai Notepad):

```ini
[wsl2]
memory=3GB
processors=2
swap=2GB
```

Lalu di PowerShell: `wsl --shutdown`, kemudian buka Ubuntu lagi. Dengan batas ini WSL tidak akan memakan RAM laptop lebih dari 3 GB. Proyek ini (3 shard + API) memakai sekitar 600–800 MB.

### b. Pasang Docker Engine langsung di Ubuntu WSL
Lebih hemat daripada Docker Desktop.

```bash
# pastikan systemd aktif (Ubuntu WSL terbaru biasanya sudah)
grep -q systemd=true /etc/wsl.conf || printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf
# jika baris di atas menambah systemd, jalankan "wsl --shutdown" di PowerShell lalu buka Ubuntu lagi

curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker            # atau tutup-buka terminal
docker compose version   # cek
```

> Sudah punya Docker Desktop? Boleh dipakai: aktifkan *Settings → Resources → WSL Integration → Ubuntu*. Jangan pasang keduanya sekaligus.

### c. Pasang Node.js 18+ (via nvm)
```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 20
node -v
```

### d. Simpan proyek di filesystem Linux
Simpan di `~/ddbms-toko`, **bukan** di `/mnt/c/...` (akses ke disk Windows dari WSL jauh lebih lambat dan akan merusak hasil benchmark).

```bash
cd ~
unzip /mnt/c/Users/<NamaAnda>/Downloads/ddbms-toko.zip   # atau git clone repositori Anda
cd ddbms-toko
```

---

## 2. Menjalankan

```bash
docker compose up -d          # menyalakan shard1, shard2, shard3 (unduh image sekali, ±80 MB)
docker compose ps             # tunggu sampai ketiganya "healthy"
npm install
npm start                     # API di http://localhost:3000
```

Buka **http://localhost:3000** dari browser Windows (WSL2 meneruskan localhost otomatis).

Di terminal WSL kedua:

```bash
npm run seed                  # isi 1000 pelanggan, 500 pesanan, 8 produk
curl localhost:3000/customers/7
curl localhost:3000/stats
```

Verifikasi shard dan parameter 2PC:

```bash
docker compose exec shard1 psql -U postgres -d shop -c '\dt'
docker compose exec shard1 psql -U postgres -d shop -c 'SHOW max_prepared_transactions;'
```

## 3. Endpoint

| Method | Endpoint | Jenis |
|---|---|---|
| GET | `/customers/:id` | query **satu shard** |
| GET | `/customers` `?region=` `?partial=1` | **scatter-gather** (`partial=1` = mode AP) |
| POST | `/customers` | tulis ke shard pemilik |
| GET | `/products` | baca 1 replika acak + failover |
| POST | `/products` | tulis ke semua replika (2PC) |
| POST | `/orders` | transaksi lokal 1 shard |
| POST | `/transfer` | lokal bila 1 shard, **2PC** bila lintas shard |
| GET | `/total-balance` | agregasi lintas shard (map-reduce) |
| GET | `/report/sales-by-region` | GROUP BY lintas shard (avg dari sum/count parsial) |
| GET | `/report/top-products` | JOIN lokal dengan replika + merge |
| GET | `/health`, `/stats` | status & sebaran data |
| GET/POST | `/admin/prepared`, `/admin/recover`, `/admin/coordinator-log`, `/admin/reset` | admin |

Setiap respons membawa header `X-Shards-Touched` (shard yang disentuh query).

Contoh transfer lintas shard:
```bash
node scripts/shardof.js 0   # contoh ID di shard1
node scripts/shardof.js 1   # contoh ID di shard2
curl -X POST localhost:3000/transfer -H 'Content-Type: application/json' -d '{"from":3,"to":1,"amount":250}'
```

Variabel lingkungan server: `SHARD_COUNT` (1–3), `PORT`, `COMMIT_DELAY` / `PREPARE_DELAY` (ms, simulasi crash), `AUTO_RECOVERY=0` (matikan recovery otomatis), `RECOVERY_INTERVAL`.

## 4. Pengujian dan benchmark

**Hentikan dulu `npm start`** (Ctrl+C), karena skrip menyalakan server sendiri. Lalu:

```bash
npm run test:all        # ±5 menit: uji kegagalan, crash 2PC, benchmark 1/2/3 shard
```

Atau satu per satu:

```bash
npm start &                                                    # server di background
sleep 2 && npm run seed && npm run test:failure                # shard2 dimatikan lalu dinyalakan
kill %1                                                        # hentikan server
npm run test:indoubt                                           # crash koordinator 2PC
npm run test:participant                                       # shard mati di fase COMMIT
npm run bench                                                  # autocannon 1, 2, 3 shard
```

Benchmark memakai perintah yang diminta:
```
autocannon -c 20 -d 15 http://localhost:3000/customers/7
autocannon -c 20 -d 15 http://localhost:3000/customers
autocannon -c 20 -d 15 http://localhost:3000/products
```
untuk `SHARD_COUNT=1`, `2`, dan `3` (data di-reset dan di-seed ulang tiap konfigurasi). Ringkasan ada di `results/benchmark.md`. Menjalankan `npm run bench` lagi akan menyimpan putaran lama di `results/runN/` dan laporan merata-ratakan semua putaran.

Tips agar angka stabil: tutup browser/aplikasi berat di Windows, colokkan charger, dan jalankan benchmark 2 kali.

### Simulasi manual crash koordinator (Modul 4)
```bash
AUTO_RECOVERY=0 COMMIT_DELAY=15000 node src/server.js
# terminal lain: kirim transfer lintas shard, lalu dalam 15 detik tekan Ctrl+C / kill -9 server
npm run prepared                       # transaksi menggantung di kedua shard
AUTO_RECOVERY=0 node src/server.js     # transfer baru ke akun yang sama -> 503 lock timeout (3 dtk)
curl -X POST localhost:3000/admin/recover   # selesaikan sesuai log koordinator
```

## 5. Membuat laporan PDF

```bash
node report/build-report.js            # -> report/laporan.html dari results/
explorer.exe report/laporan.html       # buka di browser Windows, Ctrl+P -> Save as PDF
```
Di dialog cetak: ukuran A4, matikan *Headers and footers*, nyalakan *Background graphics*.
Nama/NIM/mata kuliah bisa diubah lewat env: `NAMA="..." NIM="..." KELAS="..." MATKUL="..." node report/build-report.js`.

Untuk membangun dari contoh hasil yang disertakan: `RESULTS=docs/contoh-hasil node report/build-report.js`.

## 6. Selesai / membebaskan RAM

```bash
docker compose stop           # matikan shard (data tetap)
docker compose down -v        # hapus kontainer + data (mulai bersih)
```
Lalu di PowerShell: `wsl --shutdown` untuk mengembalikan seluruh RAM ke Windows.

## Pemecahan masalah

| Masalah | Solusi |
|---|---|
| `ECONNREFUSED` ke 5433–5435 | `docker compose ps`, tunggu status healthy |
| `prepared transactions are disabled` | `docker compose up -d --force-recreate` |
| Tabel tidak ada | `docker compose down -v && docker compose up -d` (init.sql hanya jalan di volume baru) |
| Request tertahan lalu 503 *lock timeout* | ada transaksi in-doubt: `npm run prepared`, lalu `curl -X POST localhost:3000/admin/recover` |
| `Port 3000 masih dipakai` | `pkill -f src/server.js` |
| `permission denied ... docker.sock` | `sudo usermod -aG docker $USER` lalu buka terminal baru |

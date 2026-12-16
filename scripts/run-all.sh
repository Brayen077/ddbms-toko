#!/usr/bin/env bash
# Jalankan SEMUA pengujian berurutan dan simpan hasilnya di folder results/.
# Prasyarat: docker compose up -d sudah dijalankan dan ketiga shard "healthy".
set -euo pipefail
source "$(dirname "$0")/lib.sh"
cd "$ROOT"

echo "== 1. Uji kegagalan node (shard2 dimatikan) =="
start_server SHARD_COUNT=3
curl -s -X POST "$BASE/admin/reset" >/dev/null
node scripts/seed.js 1000 500 | tee results/seed-functional.txt
# contoh keluaran API untuk bukti di laporan
curl -s "$BASE/stats" > results/sample-stats.json
curl -s "$BASE/customers/7" > results/sample-customer7.json
curl -s "$BASE/total-balance" > results/sample-total.json
curl -s "$BASE/report/sales-by-region" > results/sample-region.json
curl -s -D - -o /dev/null "$BASE/customers" | grep -i x-shards | tr -d '\r' > results/sample-scatter-headers.txt
node scripts/failure-test.js | tee results/failure-test.txt
stop_server

echo "== 2. Crash koordinator 2PC (in-doubt) =="
node scripts/indoubt-test.js | tee results/indoubt-test.txt

echo "== 3. Partisipan mati di fase COMMIT =="
node scripts/participant-failure-test.js | tee results/participant-failure-test.txt

echo "== 4. Benchmark 1, 2, 3 shard (± 3 menit) =="
bash scripts/bench.sh

echo "Selesai. Lihat folder results/ (benchmark.md, failure.json, indoubt.json, participant-failure.json)."

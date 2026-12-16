#!/usr/bin/env bash
# Benchmark autocannon untuk konfigurasi 1, 2, dan 3 shard.
# Pakai: bash scripts/bench.sh            (default: 1 2 3 shard, 20 koneksi, 15 detik)
#        CONFIGS="3" DURATION=10 bash scripts/bench.sh
set -euo pipefail
source "$(dirname "$0")/lib.sh"
CONFIGS="${CONFIGS:-1 2 3}"
CONN="${CONN:-20}"; DURATION="${DURATION:-15}"
CUSTOMERS="${CUSTOMERS:-1000}"; ORDERS="${ORDERS:-500}"
AC="$ROOT/node_modules/.bin/autocannon"
# Simpan hasil benchmark sebelumnya sebagai run-N agar laporan bisa merata-ratakan beberapa putaran
if [ -f "$RESULTS/benchmark.json" ]; then
  k=1; while [ -d "$RESULTS/run$k" ]; do k=$((k+1)); done
  mkdir -p "$RESULTS/run$k"; mv "$RESULTS"/bench-*.json "$RESULTS/benchmark.json" "$RESULTS/benchmark.md" "$RESULTS/env.json" "$RESULTS/run$k/" 2>/dev/null || true
fi
ENDPOINTS=("customers-7:/customers/7" "customers:/customers" "products:/products")

for n in $CONFIGS; do
  echo "=== Konfigurasi $n shard ==="
  stop_server; start_server SHARD_COUNT="$n"
  curl -s -X POST "$BASE/admin/reset" >/dev/null
  node "$ROOT/scripts/seed.js" "$CUSTOMERS" "$ORDERS" > "$RESULTS/seed-${n}shard.txt"
  cat "$RESULTS/seed-${n}shard.txt"
  for e in "${ENDPOINTS[@]}"; do
    name="${e%%:*}"; path="${e#*:}"
    "$AC" -c "$CONN" -d 3 "$BASE$path" > /dev/null 2>&1   # pemanasan (tidak dicatat)
    echo "-> autocannon -c $CONN -d $DURATION $BASE$path"
    "$AC" -c "$CONN" -d "$DURATION" --json "$BASE$path" 2>/dev/null > "$RESULTS/bench-${n}shard-${name}.json"
  done
  stop_server
done
node "$ROOT/scripts/summarize.js"

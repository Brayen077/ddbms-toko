# Fungsi bantu bersama untuk skrip pengujian.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE="${BASE:-http://localhost:3000}"
RESULTS="$ROOT/results"
mkdir -p "$RESULTS"
# Perintah mematikan / menyalakan shard. Default memakai Docker Compose.
STOP_SHARD="${STOP_SHARD:-docker compose stop}"
START_SHARD="${START_SHARD:-docker compose start}"

start_server() { # start_server [ENV=VAL ...]
  if curl -s -o /dev/null "$BASE/health"; then
    echo "Port 3000 sudah dipakai proses lain. Hentikan dulu (mis. pkill -f src/server.js)."; return 1
  fi
  ( cd "$ROOT"; env "$@" node src/server.js > "$RESULTS/server.log" 2>&1 & echo $! > "$RESULTS/server.pid" )
  for _ in $(seq 1 50); do curl -sf "$BASE/health" >/dev/null && return 0; sleep 0.2; done
  echo "server gagal start, lihat results/server.log"; return 1
}
stop_server() {
  [ -f "$RESULTS/server.pid" ] && kill "$(cat "$RESULTS/server.pid")" 2>/dev/null
  rm -f "$RESULTS/server.pid"; sleep 0.5
}
kill9_server() { kill -9 "$(cat "$RESULTS/server.pid")" 2>/dev/null; rm -f "$RESULTS/server.pid"; sleep 0.5; }
wait_shards_up() { # tunggu semua shard menerima koneksi lagi
  for _ in $(seq 1 60); do
    [ "$(curl -s "$BASE/health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const h=JSON.parse(s);console.log(h.shards.every(x=>x.up)?1:0)})')" = 1 ] && return 0
    sleep 1
  done; return 1
}

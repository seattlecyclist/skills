#!/usr/bin/env bash
# Self-test: films the sample checkout and builds demo.mp4 and sheet.png in ${1:-/tmp/demo-capture-example}.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="${1:-/tmp/demo-capture-example}"
python3 -m http.server 8767 --bind 127.0.0.1 --directory "$HERE" >/dev/null 2>&1 & SERVER=$!
trap 'kill $SERVER' EXIT
for _ in $(seq 50); do curl -sf --noproxy 127.0.0.1 http://127.0.0.1:8767/index.html >/dev/null && break; sleep 0.1; done
node "$HERE/../../scripts/capture.cjs" "$HERE/storyboard.json" --out "$OUT"
python3 "$HERE/../../scripts/compose.py" "$OUT" --name demo

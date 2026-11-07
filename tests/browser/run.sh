#!/bin/bash
# usage: tests/browser/run.sh [bridge url]   (BRIDGE_API_KEY from the environment; studies from scripts/seed-test-store.py)
set -euo pipefail
cd "$(dirname "$0")"
BRIDGE=${1:-http://127.0.0.1:8122}
export BASE=$BRIDGE
mkdir -p out
link() {
  curl -sf -X POST "$BRIDGE/api/v1/sessions" -H "X-API-Key: $BRIDGE_API_KEY" -H 'Content-Type: application/json' \
    -d "{\"platform_study_id\":\"$1\",\"user\":{\"id\":\"$2\",\"name\":\"Check\"}}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["viewer_url"])'
}
run() { echo "== $1"; shift; timeout 900 node "$@" 2>&1 | tail -25; }
R=check-$(date +%s)
run "CT: zoom, slices, windows, segment editor, split, station, reload" v3.js "$(link ct-obj $R-v3)" "$(link ct-obj $R-v3)" out/ct
run "CT: eraser, sphere, intensity range" erase.js "$(link ct-obj $R-er)" out/erase
run "CT: brush with an intensity range" range.js "$(link ct-obj $R-rg)"
run "MRI: brush, autosave, Done, new lesion filled between slices, reload" mr.js "$(link mr-obj $R-mr)" "$(link mr-obj $R-mr)" out/mr
run "Mammography: decisions, box edit, add, reload" review.js "$(link mg-obj $R-mg)" "$(link mg-obj $R-mg)" out/mg
run "Ultrasound from PNG uploads" app.js "$(link us-obj $R-us)" out/us
run "Histopathology slide from the object store" slide.js "$(link sm-obj $R-sm)" out/sm

#!/bin/bash
# usage: scripts/viewer-link.sh <study id> [env file]  -> a fresh 8-hour viewer link through API 3
set -euo pipefail
ENV=${2:-$(dirname "$0")/../deploy/.env}
KEY=$(grep ^BRIDGE_API_KEY "$ENV" | cut -d= -f2-)
PORT=$(grep ^VIEWER_PORT "$ENV" | cut -d= -f2-)
curl -sf -X POST "http://127.0.0.1:${PORT:-8130}/api/v1/sessions" -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d "{\"platform_study_id\":\"$1\",\"user\":{\"id\":\"${USER:-doctor}\",\"name\":\"${USER:-Doctor}\"}}" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["viewer_url"])'

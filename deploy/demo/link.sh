#!/bin/bash
set -euo pipefail
if [ $# -ne 3 ]; then
  echo "usage: $0 <study_id> <doctor_id> <name>" >&2
  exit 1
fi
cd "$(dirname "$0")"
$(docker compose version >/dev/null 2>&1 && echo "docker compose" || echo docker-compose) exec -T bridge python - "$1" "$2" "$3" <<'EOF'
import json, os, sys, urllib.error, urllib.request

study, doctor, name = sys.argv[1:4]
body = json.dumps({"platform_study_id": study, "user": {"id": doctor, "name": name}, "language": "ru"}).encode()
request = urllib.request.Request("http://127.0.0.1:8080/api/v1/sessions", data=body, method="POST",
                                 headers={"X-API-Key": os.environ["BRIDGE_API_KEY"], "Content-Type": "application/json"})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        print(json.load(response)["viewer_url"])
except urllib.error.HTTPError as e:
    sys.exit(f"{e.code}: {e.read().decode()}")
EOF

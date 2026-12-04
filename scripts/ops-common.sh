#!/usr/bin/env bash
# Sourced by dev-only operations scripts. Never sources the secrets in .env.
set -euo pipefail
RADAR_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RADAR_ROOT"
umask 077
RADAR_STATE_DIR="${RADAR_STATE_DIR:-$RADAR_ROOT/backups/ops}"
mkdir -p "$RADAR_STATE_DIR"
chmod 700 "$RADAR_STATE_DIR"
radar_compose() { docker compose -p dividend-radar "$@"; }
radar_status() {
  python3 - "$RADAR_STATE_DIR/$1.json" "$2" "$3" <<'PY'
import json, os, sys, tempfile
from datetime import datetime, timezone
path, state, message = sys.argv[1:]
try:
    with open(path) as f: previous = json.load(f)
except (FileNotFoundError, ValueError): previous = {}
now = datetime.now(timezone.utc).isoformat()
data = {'checkedAt':now, 'status':state, 'message':message}
last = now if state in ('healthy','backed_up','verified') else previous.get('lastSuccessAt')
if last: data['lastSuccessAt'] = last
fd, temp = tempfile.mkstemp(prefix='.status-', dir=os.path.dirname(path))
with os.fdopen(fd, 'w') as f:
    json.dump(data, f, ensure_ascii=False)
os.replace(temp,path)
PY
  printf '%s: %s\n' "$2" "$3"
}
radar_validate_dev() {
  # Parse only the non-secret identity/port fields from the resolved config.
  radar_compose config --format json | python3 -c '
import json,sys
c=json.load(sys.stdin)
ports=c["services"]["web"].get("ports",[])
if c.get("name")!="dividend-radar" or not ports or any(str(p.get("published"))!="3000" or p.get("target")!=3000 or p.get("host_ip") in (None,"","0.0.0.0","::") for p in ports):
    sys.exit("Refusing operations: expected dev project and explicit port 3000 bindings")
print("\n".join(sorted({p["host_ip"] for p in ports})))'
}

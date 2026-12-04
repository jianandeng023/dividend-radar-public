#!/usr/bin/env bash
source "$(dirname "$0")/ops-common.sh"
exec 7>"$RADAR_STATE_DIR/restore.lock"
flock -n 7 || exit 0
backup_dir="${BACKUP_DIR:-$RADAR_ROOT/backups}"
backup="${1:-}"
if [[ -z "$backup" ]]; then
  backup="$(python3 - "$backup_dir" <<'PY2'
from pathlib import Path
import sys
files=[p for p in Path(sys.argv[1]).glob('dividend-radar-*.dump') if Path(str(p)+'.sha256').is_file()]
print(max(files,key=lambda p:p.stat().st_mtime) if files else '')
PY2
)"
fi
name="dividend-radar-restore-drill-$$"
created=0
cleanup() {
  result=$?
  if [[ "$created" -eq 1 ]]; then docker rm -f "$name" >/dev/null 2>&1 || true; fi
  if [[ "$result" -ne 0 ]]; then radar_status restore failed '隔离恢复演练失败；请查看用户服务日志'; fi
  exit "$result"
}
trap cleanup EXIT
[[ -n "$backup" && -f "$backup" && -f "$backup.sha256" ]] || { echo '缺少备份或校验文件，请先生成新备份' >&2; exit 1; }
backup="$(realpath "$backup")"
(cd "$(dirname "$backup")" && sha256sum --check "$(basename "$backup").sha256")
docker image inspect postgres:17-alpine >/dev/null
docker image inspect dividend-radar-api:local >/dev/null
# No published port and no live volume. The validation process shares only this
# disposable container's loopback network.
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=drill postgres:17-alpine >/dev/null
created=1
ready=0
for _ in $(seq 1 30); do
  if docker exec "$name" pg_isready -U postgres -d drill >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" -eq 1 ]] || { echo '临时 PostgreSQL 启动超时' >&2; exit 1; }
docker exec -i "$name" pg_restore -U postgres -d drill --no-owner --no-privileges --exit-on-error < "$backup"
docker run --rm --network "container:$name" --entrypoint node \
  --mount "type=bind,src=$RADAR_ROOT/scripts/check-restored-ledger.mjs,dst=/app/scripts/check-restored-ledger.mjs,readonly" \
  dividend-radar-api:local /app/scripts/check-restored-ledger.mjs
radar_status restore verified '备份校验、隔离恢复、迁移与关键表检查、账本持仓一致性验证通过'

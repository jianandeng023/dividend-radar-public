#!/usr/bin/env bash
source "$(dirname "$0")/ops-common.sh"
exec 8>"$RADAR_STATE_DIR/backup.lock"
flock -n 8 || exit 0
backup_dir="${BACKUP_DIR:-$RADAR_ROOT/backups}"
mkdir -p "$backup_dir"
chmod 700 "$backup_dir"
file="$backup_dir/dividend-radar-$(date -u +%Y-%m-%d-%H%M%S).dump"
temporary="$(mktemp "$backup_dir/.dump-XXXXXX")"
cleanup() {
  result=$?
  rm -f "$temporary"
  if [[ "$result" -ne 0 ]]; then radar_status backup failed '备份或备份复制失败；请查看用户服务日志'; fi
  exit "$result"
}
trap cleanup EXIT
radar_validate_dev >/dev/null
radar_compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$temporary"
[[ -s "$temporary" ]] || { echo '备份为空' >&2; exit 1; }
# Check a PostgreSQL archive before making it eligible for restore/retention.
radar_compose exec -T postgres pg_restore --list < "$temporary" >/dev/null
mv "$temporary" "$file"
(cd "$backup_dir" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256")
# Never expire older backups until a new archive and checksum exist.
find "$backup_dir" -maxdepth 1 -type f -name 'dividend-radar-*.dump' -mtime +14 -exec sh -c 'for f do rm -f "$f" "$f.sha256"; done' sh {} +
if [[ -n "${RADAR_BACKUP_REMOTE:-}" ]]; then
  bash "$RADAR_ROOT/scripts/backup-offsite.sh" "$file"
  radar_status backup backed_up '数据库本机备份已校验，并已复制加密异机副本'
else
  radar_status backup backed_up '数据库本机备份已校验；未配置异机副本'
fi
printf 'backup: %s\n' "$file"

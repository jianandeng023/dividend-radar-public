#!/usr/bin/env bash
source "$(dirname "$0")/ops-common.sh"
case "${1:-status}" in
  pause) touch "$RADAR_STATE_DIR/maintenance"; radar_status recovery paused '维护模式已开启，自动恢复暂停' ;;
  resume) rm -f "$RADAR_STATE_DIR/maintenance" "$RADAR_STATE_DIR/recovery-failures"; radar_status recovery waiting '维护模式已解除，等待下一轮检查' ;;
  status) for file in "$RADAR_STATE_DIR"/*.json; do [[ ! -f "$file" ]] || cat "$file"; done ;;
  *) echo '用法: ops-maintenance.sh pause|resume|status' >&2; exit 2 ;;
esac

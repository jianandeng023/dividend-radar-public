#!/usr/bin/env bash
# systemd provides SERVICE_RESULT (including timeout, signal and exit-code).
source "$(dirname "$0")/ops-common.sh"
case "${1:-}" in recovery|backup|restore) task="$1" ;; *) exit 2 ;; esac
if [[ "${SERVICE_RESULT:-success}" != success ]]; then
  radar_status "$task" failed "服务未成功完成（${SERVICE_RESULT}），请检查用户服务日志"
fi

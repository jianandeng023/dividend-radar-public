#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

web_port=${1:-3000}
if (( $# > 1 )) || [[ ! "$web_port" =~ ^[1-9][0-9]{0,4}$ ]] || (( web_port > 65535 )); then
  echo "请运行 bash scripts/init-local-env.sh，端口参数可选，范围为 1–65535。" >&2
  exit 1
fi

if [[ -e .env || -L .env ]]; then
  echo "已找到现有 .env，继续使用这份配置。"
  exit 0
fi

umask 077
env_temp=$(mktemp .env.init.XXXXXXXX)
trap 'rm -f "$env_temp"' EXIT
postgres_password=$(openssl rand -hex 32)
session_secret=$(openssl rand -hex 32)
compose_project_name="dividend-radar-$(openssl rand -hex 6)"

{
  printf 's|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=%s|\n' "$postgres_password"
  printf 's|^SESSION_SECRET=.*|SESSION_SECRET=%s|\n' "$session_secret"
  printf 's|^COMPOSE_PROJECT_NAME=.*|COMPOSE_PROJECT_NAME=%s|\n' "$compose_project_name"
  printf 's|^WEB_PORT=.*|WEB_PORT=%s|\n' "$web_port"
  printf 's|^APP_ORIGIN=.*|APP_ORIGIN=http://localhost:%s|\n' "$web_port"
  printf 's|^APP_ORIGINS=.*|APP_ORIGINS=http://127.0.0.1:%s|\n' "$web_port"
} | sed -f - .env.example > "$env_temp"

ln "$env_temp" .env
printf '已初始化 .env。Compose 项目为 %s，本机地址为 http://localhost:%s。\n' "$compose_project_name" "$web_port"

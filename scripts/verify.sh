#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Non-interactive shells (cron / SSH) do not source nvm.
if ! command -v npm >/dev/null 2>&1; then
  NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1 || true)"
  [[ -n "$NODE_BIN" ]] && export PATH="$NODE_BIN:$PATH"
fi
command -v npm >/dev/null 2>&1 || { echo "npm 不可用，请检查 Node 安装" >&2; exit 1; }

echo "== typecheck (core/api/worker/web) =="
npm run typecheck:all
echo "== unit tests =="
npm test
npm run test:cloudflare
echo "== architecture guard (production code: no cross-app source imports) =="
if grep -rn -E '\.\./\.\./(api|worker|web)/' apps --include="*.ts" --include="*.tsx" --exclude="*.test.ts" --exclude-dir=.next --exclude-dir=node_modules >/dev/null 2>&1; then
  echo "生产代码禁止跨 app 引用源码，请将共享逻辑放入 packages 或归属到唯一消费方" >&2
  exit 1
fi
echo "== next build (container rewrite target) =="
API_INTERNAL_URL=http://api:3001 NEXT_PUBLIC_DEMO_MODE=false npm run build -- --webpack
echo "== compose config / shell syntax =="
docker compose -p dividend-radar -f compose.yaml config -q
for script in scripts/*.sh; do bash -n "$script"; done
echo "== whitespace check =="
git diff --check
echo "verify: OK"

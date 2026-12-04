#!/usr/bin/env bash
# Offline equivalent build: reuses the local runtime image's node_modules layer
# and produces one image per role without contacting Docker Hub / npm registry.
set -euo pipefail
cd "$(dirname "$0")/.."

# Non-interactive shells (cron / SSH) do not source nvm.
if ! command -v npm >/dev/null 2>&1; then
  NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1 || true)"
  [[ -n "$NODE_BIN" ]] && export PATH="$NODE_BIN:$PATH"
fi
command -v npm >/dev/null 2>&1 || { echo "npm 不可用，请检查 Node 安装" >&2; exit 1; }

PROJECT="${COMPOSE_PROJECT_NAME:-dividend-radar}"
DEPS_IMAGE_EXPLICIT="${DEPS_IMAGE:-}"
CHECK_ONLY=0
SUFFIX="$(git rev-parse --short HEAD)"
if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=1
elif [[ -n "${1:-}" ]]; then
  SUFFIX="$1"
fi

[[ -z "$(git status --porcelain)" ]] || { echo "工作区不干净，请先提交" >&2; exit 1; }

# Reuse a local image that still carries a complete /app/node_modules layer.
# The old monolithic `dividend-radar:local` tag is removed by image retention,
# so fall back to a current role image instead of failing every later build.
if [[ -n "$DEPS_IMAGE_EXPLICIT" ]]; then
  docker image inspect "$DEPS_IMAGE_EXPLICIT" >/dev/null 2>&1 || {
    echo "指定的 DEPS_IMAGE=$DEPS_IMAGE_EXPLICIT 不存在" >&2; exit 1;
  }
  DEPS_IMAGE="$DEPS_IMAGE_EXPLICIT"
else
  DEPS_IMAGE=""
  for candidate in \
    "dividend-radar:local" \
    "${PROJECT}-api:local" \
    "${PROJECT}-worker:local" \
    "${PROJECT}-web:local"; do
    if docker image inspect "$candidate" >/dev/null 2>&1; then
      DEPS_IMAGE="$candidate"
      break
    fi
  done
  if [[ -z "$DEPS_IMAGE" ]]; then
    echo "找不到可复用 node_modules 的本地镜像" >&2
    echo "已尝试: dividend-radar:local / ${PROJECT}-{api,worker,web}:local" >&2
    echo "可用 DEPS_IMAGE=<镜像> 显式指定" >&2
    exit 1
  fi
fi
echo "依赖层镜像: $DEPS_IMAGE"

docker image inspect node:24-bookworm-slim >/dev/null 2>&1 || {
  echo "缺少本地基础镜像 node:24-bookworm-slim" >&2; exit 1;
}

echo "== next build (container rewrite target) =="
API_INTERNAL_URL=http://api:3001 NEXT_PUBLIC_DEMO_MODE=false npm run build -- --webpack >/dev/null
MANIFEST="apps/web/.next/routes-manifest.json"
grep -q 'http://api:3001/api/:path\*' "$MANIFEST" || {
  echo "rewrite 未指向 api:3001" >&2; exit 1;
}
if grep -q '127.0.0.1:3001' "$MANIFEST"; then
  echo "rewrite 错误地指向容器内回环地址" >&2; exit 1
fi
echo "rewrite OK"

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  echo "check: OK（未构建镜像）"
  exit 0
fi

CTX="/tmp/${PROJECT}-role-build-$$"
trap 'rm -rf "$CTX"' EXIT
mkdir -p "$CTX/repo"
git archive HEAD package.json package-lock.json apps/web apps/api apps/worker packages database/migrations | tar -x -C "$CTX/repo"
python3 - "$CTX" <<'PY'
import shutil
import sys
ctx = sys.argv[1]
shutil.copytree(
    "apps/web/.next", ctx + "/repo/apps/web/.next",
    ignore=shutil.ignore_patterns("cache", "dev", "trace", "trace-build", "*.tsbuildinfo"),
)
PY

cat > "$CTX/Dockerfile.roles" <<'DOCKERFILE'
ARG DEPS_IMAGE=dividend-radar:local
FROM ${DEPS_IMAGE} AS deps

FROM node:24-bookworm-slim AS common
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules /app/node_modules
COPY repo/package.json repo/package-lock.json /app/
RUN mkdir -p /app/node_modules/@dividend-radar \
 && ln -sfn ../../packages/core /app/node_modules/@dividend-radar/core \
 && ln -sfn ../../packages/contracts /app/node_modules/@dividend-radar/contracts \
 && ln -sfn ../../packages/experience /app/node_modules/@dividend-radar/experience

FROM common AS web
COPY repo/apps/web /app/apps/web
COPY repo/packages /app/packages
EXPOSE 3000
CMD ["npm", "run", "start:web"]

FROM common AS api
COPY repo/apps/api /app/apps/api
COPY repo/packages /app/packages
COPY repo/database /app/database
EXPOSE 3001
CMD ["npm", "run", "start:api"]

FROM common AS worker
COPY repo/apps/worker /app/apps/worker
COPY repo/packages /app/packages
EXPOSE 3000
CMD ["npm", "run", "start:worker"]
DOCKERFILE

for role in web api worker; do
  echo "== build ${PROJECT}-${role} =="
  docker build --build-arg "DEPS_IMAGE=$DEPS_IMAGE" \
    --target "$role" -f "$CTX/Dockerfile.roles" \
    -t "${PROJECT}-${role}:local" -t "${PROJECT}-${role}:${SUFFIX}" "$CTX" >/dev/null
  docker run --rm -e "ROLE=$role" --entrypoint sh "${PROJECT}-${role}:local" -c '
    case "$ROLE" in
      web)   test -f /app/apps/web/.next/BUILD_ID ;;
      api)   test -f /app/apps/api/src/index.ts && test -d /app/database/migrations ;;
      worker) test -f /app/apps/worker/src/index.ts && test -f /app/apps/worker/src/services/refresh.ts ;;
    esac
    test -d /app/node_modules/@dividend-radar
    echo ROLE_CONTENT_OK
  ' >/dev/null 2>&1 || {
    echo "镜像内容校验失败: $role" >&2; exit 1;
  }
  echo "OK ${PROJECT}-${role}:local (${SUFFIX})"
done

echo "== 角色隔离校验 =="
for pair in "web api" "api worker" "worker web"; do
  set -- $pair
  if docker run --rm --entrypoint sh "${PROJECT}-$1:local" -c "test -e /app/apps/$2" >/dev/null 2>&1; then
    echo "$1 镜像不应包含 apps/$2" >&2; exit 1
  fi
done
echo "ISOLATION OK"
echo "构建完成。部署前请确认目标 compose 项目与端口；验证通过后再按《自托管部署》第 9 节收敛镜像标签。"

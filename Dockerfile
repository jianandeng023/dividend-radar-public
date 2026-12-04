# Shared dependency layer + one thin runtime image per role.
# Standard build (needs Docker Hub and npm registry access):
#   docker compose -p dividend-radar build api worker web
# Offline equivalent (Docker Hub / npm registry unreachable):
#   bash scripts/build-local-image.sh

FROM node:24-bookworm-slim AS base
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/contracts/package.json packages/contracts/
COPY packages/experience/package.json packages/experience/
# Next.js builds use TypeScript and Tailwind tooling from devDependencies.
RUN npm ci --include=dev
# npm ci creates the workspace links; re-assert them so a later COPY that
# replaces /app/packages can never leave a dangling @dividend-radar/* link.
RUN mkdir -p /app/node_modules/@dividend-radar \
 && ln -sfn ../../packages/core /app/node_modules/@dividend-radar/core \
 && ln -sfn ../../packages/contracts /app/node_modules/@dividend-radar/contracts \
 && ln -sfn ../../packages/experience /app/node_modules/@dividend-radar/experience

FROM base AS web-build
COPY apps/web /app/apps/web
COPY packages /app/packages
ARG API_INTERNAL_URL=http://api:3001
ARG NEXT_PUBLIC_DEMO_MODE=false
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
ENV NEXT_PUBLIC_DEMO_MODE=${NEXT_PUBLIC_DEMO_MODE}
RUN npm run build -- --webpack

FROM base AS web
COPY --from=web-build /app/apps/web/.next /app/apps/web/.next
COPY apps/web/next.config.ts /app/apps/web/next.config.ts
COPY packages /app/packages
EXPOSE 3000
CMD ["npm", "run", "start:web"]

# migrate reuses this image with a different command.
FROM base AS api
COPY apps/api /app/apps/api
COPY packages /app/packages
COPY database /app/database
EXPOSE 3001
CMD ["npm", "run", "start:api"]

FROM base AS worker
COPY apps/worker /app/apps/worker
COPY packages /app/packages
EXPOSE 3000
CMD ["npm", "run", "start:worker"]

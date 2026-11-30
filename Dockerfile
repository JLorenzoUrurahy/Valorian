# Valorian server image: web app + accounts + sync on one port (8080).
# Built by .github/workflows/build-docker.yml and published to GHCR.
# The build needs ~8 GB of RAM; build it in CI, not on a small VPS.

FROM clojure:temurin-21-tools-deps-bookworm-slim AS builder

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      curl ca-certificates git python3 build-essential && \
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && \
    apt-get install -y --no-install-recommends nodejs && \
    corepack enable && corepack prepare pnpm@10.33.0 --activate && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY . .

ENV NODE_OPTIONS=--max-old-space-size=6144
RUN pnpm install --frozen-lockfile && pnpm release-app

WORKDIR /src/deps/db-sync
RUN pnpm install --ignore-workspace --frozen-lockfile && \
    pnpm rebuild better-sqlite3 && \
    pnpm build:node-adapter && \
    pnpm prune --prod --ignore-workspace

FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8080 \
    VALORIAN_DATA_DIR=/data \
    VALORIAN_STATIC_DIR=/app/static \
    VALORIAN_SYNC_ADAPTER=/app/db-sync/worker/dist/node-adapter.js

WORKDIR /app
COPY --from=builder /src/static ./static
COPY --from=builder /src/deps/db-sync/worker/dist/node-adapter.js ./db-sync/worker/dist/node-adapter.js
COPY --from=builder /src/deps/db-sync/package.json ./db-sync/package.json
COPY --from=builder /src/deps/db-sync/node_modules ./db-sync/node_modules
COPY deps/valorian-server/auth.mjs deps/valorian-server/server.mjs deps/valorian-server/cli.mjs ./

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]

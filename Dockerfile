ARG BUN_VERSION=1.5.0
ARG NODE_VERSION=22.24.0
ARG UV_VERSION=0.14.0
ARG NPM_VERSION=12.2.3

FROM oven/bun:${BUN_VERSION}-slim AS bun
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM node:${NODE_VERSION}-bookworm-slim AS tools
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx
WORKDIR /app

FROM bun AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/schema/package.json packages/schema/
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile

FROM bun AS web
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/web/node_modules apps/web/node_modules
COPY --from=deps /app/packages/schema/node_modules packages/schema/node_modules
COPY . .
RUN bun run build:web

FROM bun AS aot
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/gateway/node_modules apps/gateway/node_modules
COPY --from=deps /app/packages/schema/node_modules packages/schema/node_modules
COPY package.json bun.lock tsconfig.base.json ./
COPY packages packages
COPY apps/gateway/package.json apps/gateway/tsconfig.json apps/gateway/
COPY apps/gateway/src apps/gateway/src
COPY apps/gateway/scripts apps/gateway/scripts
RUN DO_NOT_TRACK=1 bun run build:aot

FROM bun AS runtime-deps
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/schema/package.json packages/schema/
COPY apps/gateway/package.json apps/gateway/
RUN bun install --frozen-lockfile --production --omit=optional

FROM node:${NODE_VERSION}-bookworm-slim
ARG NPM_VERSION

LABEL org.opencontainers.image.source="https://github.com/k2so-dev/junctio" \
      org.opencontainers.image.description="Self-hosted MCP gateway: one endpoint per client, upstream OAuth that does not go stale" \
      org.opencontainers.image.licenses="MIT"

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=uv /uv /uvx /usr/local/bin/

RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends ca-certificates tini \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g npm@${NPM_VERSION} \
  && npm cache clean --force \
  && rm -rf /root/.npm \
  && ln -s /usr/local/bin/bun /usr/local/bin/bunx \
  && groupadd --system --gid 10001 junctio \
  && useradd --system --uid 10001 --gid junctio --home-dir /home/junctio --create-home junctio \
  && mkdir -p /data /cache/npm /cache/bun /cache/uv /cache/uv-python /cache/share /cache/tmp \
  && chown -R junctio:junctio /data /cache

WORKDIR /app

COPY --from=runtime-deps --chown=junctio:junctio /app/node_modules node_modules
COPY --from=runtime-deps --chown=junctio:junctio /app/apps/gateway/node_modules apps/gateway/node_modules
COPY --from=runtime-deps --chown=junctio:junctio /app/packages/schema/node_modules packages/schema/node_modules
COPY --chown=junctio:junctio package.json bun.lock tsconfig.base.json ./
COPY --chown=junctio:junctio LICENSE ./
COPY --chown=junctio:junctio packages packages
COPY --chown=junctio:junctio apps/gateway/package.json apps/gateway/tsconfig.json apps/gateway/
COPY --chown=junctio:junctio apps/gateway/src apps/gateway/src
COPY --chown=junctio:junctio apps/web/package.json apps/web/
COPY --from=web --chown=junctio:junctio /app/apps/web/dist apps/web/dist
COPY --from=aot --chown=junctio:junctio /app/apps/gateway/dist/aot apps/gateway/dist/aot

ENV NODE_ENV=production \
    DO_NOT_TRACK=1 \
    HOME=/home/junctio \
    JUNCTIO_DATA_DIR=/data \
    JUNCTIO_PUBLIC_DIR=/app/apps/web/dist \
    PORT=3000 \
    HOST=0.0.0.0 \
    NPM_CONFIG_CACHE=/cache/npm \
    BUN_INSTALL_CACHE_DIR=/cache/bun \
    UV_CACHE_DIR=/cache/uv \
    UV_PYTHON_INSTALL_DIR=/cache/uv-python \
    XDG_CACHE_HOME=/cache \
    XDG_DATA_HOME=/cache/share \
    TMPDIR=/cache/tmp

VOLUME ["/data", "/cache"]
EXPOSE 3000
USER junctio

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "apps/gateway/src/cli/index.ts", "serve"]

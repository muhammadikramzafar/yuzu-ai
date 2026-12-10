# syntax=docker/dockerfile:1
#
# Yuzu AI, Node server image (spec/v0.3.md 17.1).
# Build from the repository root:  docker build -f docker/Dockerfile -t yuzu-ai .
# The build context is filtered by docker/Dockerfile.dockerignore.

ARG NODE_IMAGE=node:24-alpine

# ---- deps: production dependencies from the lockfile, plus the database and SMTP drivers ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app

# Every workspace manifest is needed, or `npm ci` finds the lockfile out of sync with the workspaces.
COPY package.json package-lock.json ./
COPY packages/node-core/package.json packages/node-core/
COPY templates/cloudflare/package.json templates/cloudflare/

# 1. Production dependencies only (htmlparser2 and its own dependencies), exactly as locked.
# 2. mysql2, pg and nodemailer are devDependencies of @yuzu-ai/core (optional peers for users of the
#    package). The image ships them so MySQL, Postgres and SMTP work; the versions below are the
#    ones pinned in package-lock.json, and their own dependencies resolve to the locked versions.
#    --no-save leaves package.json and package-lock.json untouched. Keep these versions in step
#    with packages/node-core/package.json.
# 3. The Cloudflare template's workspace link is not needed in the image (its folder isn't copied).
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund \
      mysql2@3.26.1 pg@8.23.1 nodemailer@10.6.5 \
 && rm -f node_modules/yuzu-ai-cloudflare

# ---- runtime ----
FROM ${NODE_IMAGE}

ARG VERSION=dev
ARG SOURCE=https://github.com/muhammadikramzafar/yuzu-ai
ARG LICENSES=MIT
LABEL org.opencontainers.image.title="Yuzu AI" \
      org.opencontainers.image.description="Yuzu AI assistant, Node.js server" \
      org.opencontainers.image.source="${SOURCE}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="${LICENSES}"

ENV NODE_ENV=production \
    YUZU_DATABASE=sqlite:/data/yuzu.sqlite \
    YUZU_PORT=8080 \
    YUZU_HOST=0.0.0.0 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning

WORKDIR /app

# Application files stay owned by root and read-only for the `node` user; only /data is writable.
# node_modules/@yuzu-ai/core is a relative workspace link to ../../packages/node-core and stays valid.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages/node-core/package.json packages/node-core/LICENSE packages/node-core/README.md ./packages/node-core/
COPY packages/node-core/bin ./packages/node-core/bin
COPY packages/node-core/src ./packages/node-core/src
COPY packages/node-core/resources ./packages/node-core/resources

# The database, its WAL files and (without YUZU_SECRET / YUZU_SECRET_FILE) the generated secret live here.
# A new named volume copies this folder's owner (node, uid 1000) from the image.
RUN mkdir -p /data && chown node:node /data && chmod 0700 /data

USER node
VOLUME ["/data"]
EXPOSE 8080

# No credentials: /health is public. Follows YUZU_PORT and YUZU_PUBLIC_PATH if they are changed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "let p=process.env.YUZU_PUBLIC_PATH||'/yuzu/';if(!p.startsWith('/'))p='/'+p;if(!p.endsWith('/'))p+='/';fetch('http://127.0.0.1:'+(process.env.YUZU_PORT||8080)+p+'health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "packages/node-core/bin/yuzu.js", "serve"]

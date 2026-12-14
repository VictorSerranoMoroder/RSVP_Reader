# syntax=docker/dockerfile:1
# Multi-stage build (DEP-01). Works for linux/amd64 and linux/arm64 (DEP-03):
#   docker buildx build --platform linux/amd64,linux/arm64 -t rsvp-reader .

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- 1. Build the web app ----
# The web bundle is platform-independent: build it once on the build host.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vite.config.js ./
COPY web ./web
RUN npm run build

# ---- 2. Production dependencies only ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 # Trim files the server never loads (browser builds, source maps, typings).
 && cd node_modules/pdfjs-dist \
 && rm -rf build web types image_decoders legacy/web legacy/image_decoders \
 && find . -name '*.map' -delete \
 && find legacy/build -name '*.min.mjs' -delete \
 && rm -f legacy/build/pdf.sandbox.mjs legacy/build/*.d.mts

# ---- 3. Runtime image ----
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    STATIC_DIR=/app/dist
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
# npm is not needed at runtime.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
# Data lives in a volume, owned by the unprivileged "node" user (NFR-SEC-08).
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]

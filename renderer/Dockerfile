# Optional headless renderer (FR-ART-15). Never part of the main image.
# Built from the repository root:  docker compose --profile renderer build renderer
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY renderer/package.json ./renderer/package.json
# Chromium only (headless shell) plus the system libraries it needs.
RUN cd renderer && npm install --omit=dev --no-audit --no-fund \
 && npx playwright-core install --with-deps --only-shell chromium \
 && npm cache clean --force \
 && rm -rf /var/lib/apt/lists/* /tmp/*
COPY renderer/server.js ./renderer/server.js
COPY server/lib/net.js ./server/lib/net.js
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "renderer/server.js"]

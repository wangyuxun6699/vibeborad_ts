# ---- Build stage ----
FROM node:20-alpine AS builder

WORKDIR /app

# Install deps (including devDependencies for build)
COPY package*.json ./
RUN npm ci --include=dev --no-audit --no-fund

# Copy source and build
COPY . .
RUN npm run build && chmod -R a+rX dist
# Verify the packaged firmware and browser flasher before publishing the web image.
RUN node scripts/test-board-base-packages.mjs dist && \
    node scripts/test-esp-idf-bundled-example.mjs dist && \
    node scripts/test-huangshan-web-flash.mjs dist && \
    node scripts/test-nordic-web-flash.mjs dist && \
    find dist/assets -name 'sftool_web_bg-*.wasm' -size +0c | grep -q .

# ---- Serve stage ----
FROM nginx:alpine

# Copy built assets
COPY --from=builder /app/dist /usr/share/nginx/html

# nginx config: SPA routing + gzip + security headers
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 deploy/render-platform-proxy.sh /usr/local/bin/render-platform-proxy
COPY --chmod=755 deploy/25-platform-proxy.sh /docker-entrypoint.d/25-platform-proxy.sh

EXPOSE 4100

CMD ["nginx", "-g", "daemon off;"]

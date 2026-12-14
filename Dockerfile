# ---------- web build ----------
FROM node:20-bookworm-slim AS web-build
WORKDIR /build/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- api build ----------
FROM node:20-bookworm-slim AS api-build
WORKDIR /build/api
ARG DEBIAN_MIRROR=mirrors.tuna.tsinghua.edu.cn
RUN set -eux; \
    if [ -n "$DEBIAN_MIRROR" ]; then \
      grep -rl 'deb.debian.org' /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null \
        | xargs -r sed -ri "s|deb.debian.org|${DEBIAN_MIRROR}|g"; \
    fi; \
    apt-get -o Acquire::Retries=3 update; \
    apt-get install -y --no-install-recommends python3 make g++; \
    rm -rf /var/lib/apt/lists/*
COPY services/api/package*.json ./
RUN npm ci --no-audit --no-fund
COPY services/api/ ./
RUN npm run build && npm prune --omit=dev

# ---------- runtime ----------
FROM node:20-bookworm-slim AS runner
ENV NODE_ENV=production \
    PORT=3001 \
    DATA_DIR=/data \
    WEB_DIST=/app/web/dist \
    CHROME_PATH=/usr/bin/chromium \
    HOME=/home/aihub \
    NODE_OPTIONS=--max-old-space-size=768 \
    NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
WORKDIR /app

# Chromium 用于把简历渲染成 PDF；poppler + tesseract 用于扫描版 PDF 的 OCR
# ffmpeg 用于知识动画的合成（分镜片段 → 拼接 → 配音 + 淡入淡出背景音乐 → 封面）
ARG DEBIAN_MIRROR=mirrors.tuna.tsinghua.edu.cn
RUN set -eux; \
    if [ -n "$DEBIAN_MIRROR" ]; then \
      grep -rl 'deb.debian.org' /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null \
        | xargs -r sed -ri "s|deb.debian.org|${DEBIAN_MIRROR}|g"; \
    fi; \
    apt-get -o Acquire::Retries=3 update; \
    apt-get install -y --no-install-recommends chromium fonts-noto-cjk \
      poppler-utils tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng \
      ffmpeg; \
    rm -rf /var/lib/apt/lists/*

COPY services/api/package.json ./services/api/
COPY --from=api-build /build/api/node_modules ./services/api/node_modules
COPY --from=api-build /build/api/dist ./services/api/dist
COPY --from=web-build /build/web/dist ./web/dist

RUN mkdir -p /data && useradd -m -u 10001 aihub && chown -R aihub:aihub /data /app
USER aihub

EXPOSE 3001
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "services/api/dist/index.js"]

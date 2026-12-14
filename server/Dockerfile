FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-venv \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:${PATH}"

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY requirements.txt ./
ARG YTDLP_REFRESH=2026-12-14-curlcffi
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -U --pre "yt-dlp[default,curl-cffi]" -r requirements.txt

COPY index.js job-store.js ./
COPY extractors ./extractors

RUN mkdir -p /app/tmp

ENV NODE_ENV=production
ENV PORT=3000
ENV LOW_MEMORY_MODE=1
ENV WEB_CONCURRENCY=1
ENV NODE_OPTIONS="--max-old-space-size=192"

EXPOSE 3000

CMD ["node", "index.js"]

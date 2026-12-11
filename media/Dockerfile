# GrowthPilot media service: headless Chromium (designs) + ffmpeg (reels) + fonts for Indian & other scripts.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-inter fonts-noto-core fonts-noto-ui-core fonts-noto-color-emoji ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npx playwright install --with-deps chromium
COPY server.js templates.js ./
ENV MEDIA_DIR=/data MUSIC_DIR=/data/music PORT=4100
EXPOSE 4100
CMD ["node", "server.js"]

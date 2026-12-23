# GrowthPilot media service: headless Chromium (designs) + ffmpeg (reels) + fonts for Indian & other scripts.
# Chromium comes from Debian (apt mirrors are fast and resumable); playwright-core drives it without
# downloading a second browser.
FROM node:22-bookworm-slim
RUN apt-get -o Acquire::Retries=5 update \
    && apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      chromium ffmpeg fonts-inter fonts-noto-core fonts-noto-ui-core fonts-noto-color-emoji ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --fetch-retries=5 --fetch-timeout=600000
COPY server.js templates.js ./
COPY fonts/ ./fonts/
ENV MEDIA_DIR=/data MUSIC_DIR=/data/music PORT=4100 CHROMIUM_PATH=/usr/bin/chromium
EXPOSE 4100
CMD ["node", "server.js"]

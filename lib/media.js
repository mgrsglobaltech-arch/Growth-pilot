'use strict';
// Client for the GrowthPilot media service (designs, carousels, reels, file storage).
const { fetch } = require('./http');
const { cfg } = require('./config');

async function call(path, { json, body, contentType, timeoutMs = 120000 } = {}) {
  const res = await fetch(`${cfg().mediaServiceUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': json ? 'application/json' : contentType },
    body: json ? JSON.stringify(json) : body,
    timeoutMs,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Media service ${path}: ${data.error || res.status}`);
  return data;
}

const renderImages = (slides, brand) => call('/render/images', { json: { slides, brand } });
const renderReel = (scenes, brand, music = true, voiceoverUrl = null, voice = {}) => call('/render/reel', { json: { scenes, brand, music, voiceover_url: voiceoverUrl, voice }, timeoutMs: 900000 });
const store = (buffer, contentType) => call('/store', { body: buffer, contentType });

module.exports = { renderImages, renderReel, store };

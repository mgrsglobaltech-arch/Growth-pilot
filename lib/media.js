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
const renderReel = (scenes, brand, music = true, voiceoverUrl = null, voice = {}, extra = {}) => call('/render/reel', { json: { scenes, brand, music, voiceover_url: voiceoverUrl, voice, ...extra }, timeoutMs: 900000 });
/** Pace a narration (tight pauses, tempo) on the media service. -> {url, seconds} */
const paceAudio = (url, voice) => call('/audio/pace', { json: { url, ...voice }, timeoutMs: 180000 });
/** Sound effects and music tracks kept by the media service. -> {sfx: [names], music: [files]} */
/** Turn an mp3 into a WhatsApp voice note (OGG/Opus). -> {url, seconds} */
const voiceNote = (url) => call('/audio/voice-note', { json: { url }, timeoutMs: 120000 });
const libraryList = () => call('/library/list', { json: {} });
const libraryUpload = (kind, name, buffer) => call(`/library/upload?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(name)}`, { body: buffer, contentType: 'audio/mpeg' });
const store = (buffer, contentType) => call('/store', { body: buffer, contentType });

module.exports = { renderImages, renderReel, store, paceAudio, voiceNote, libraryList, libraryUpload };

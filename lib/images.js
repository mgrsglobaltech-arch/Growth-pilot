'use strict';
// Picks the image for a post.
//  - Default: the business's own photo library (business.json -> photo_library).
//  - Optional: IMAGE_API_URL, any HTTP endpoint (your own n8n workflow, Replicate,
//    an image-generation API wrapper...) that accepts {prompt, business} and
//    returns {"url": "https://public-image-url"}.
const { fetch } = require('./http');
const { cfg } = require('./config');
const { q } = require('./db');

async function generateImage(prompt, profile) {
  const c = cfg();
  const res = await fetch(c.imageApiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(c.imageApiKey ? { Authorization: `Bearer ${c.imageApiKey}` } : {}) },
    body: JSON.stringify({ prompt, business: profile.name }),
    timeoutMs: 180000,
  });
  if (!res.ok) throw new Error(`Image API HTTP ${res.status}`);
  const data = await res.json();
  if (!data.url) throw new Error('Image API returned no "url"');
  return data.url;
}

/** Library image: Claude's pick if valid and not used recently, else least-recently used. */
async function pickLibraryImage(profile, preferredIndex) {
  const lib = profile.photo_library;
  if (!lib.length) return null;
  const recent = new Set((await q('SELECT image_url FROM gp_posts ORDER BY created_at DESC LIMIT $1', [Math.max(1, Math.floor(lib.length / 2))])).map((r) => r.image_url));
  if (Number.isInteger(preferredIndex) && lib[preferredIndex] && !recent.has(lib[preferredIndex].url)) return lib[preferredIndex].url;
  const lastUse = new Map((await q('SELECT image_url, max(created_at) AS t FROM gp_posts GROUP BY image_url')).map((r) => [r.image_url, new Date(r.t).getTime()]));
  return [...lib].sort((a, b) => (lastUse.get(a.url) || 0) - (lastUse.get(b.url) || 0))[0].url;
}

async function imageFor(profile, { prompt, preferredIndex }) {
  if (cfg().imageApiUrl) {
    try {
      return await generateImage(prompt, profile);
    } catch (e) {
      // fall back to the library
    }
  }
  return pickLibraryImage(profile, preferredIndex);
}

module.exports = { imageFor, generateImage };

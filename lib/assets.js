'use strict';
// The business's media library: photos/videos from business.json and from the owner's
// WhatsApp uploads. Each item is described and quality-checked once by Claude (vision),
// so planning can pick visuals from text descriptions without re-sending images.
const { loadProfile } = require('./config');
const { q, one } = require('./db');
const { askJSON, obj } = require('./claude');

const DESCRIBE_SCHEMA = obj({
  description: { type: 'string', description: 'what is shown, in one or two short sentences, useful for choosing it for a post' },
  quality: { type: 'string', enum: ['good', 'ok', 'poor'], description: 'poor = blurry, dark, badly cropped, watermarked or not suitable for a business page' },
  issues: { type: 'string', description: 'short note on problems, or empty' },
});

async function describeImage(url, hint = '') {
  try {
    return await askJSON({
      system: 'You catalogue photos for a small business\'s social media. Be concrete (dish/product names, setting, people, mood, colours).',
      prompt: `Describe this photo for the media library.${hint ? ` The owner said: "${hint}".` : ''}`,
      schema: DESCRIBE_SCHEMA,
      images: [{ label: 'Photo:', url }],
      maxTokens: 2000,
    });
  } catch (e) {
    return { description: hint || '', quality: 'ok', issues: `not checked: ${e.message}`.slice(0, 200) };
  }
}

/** Add one asset (idempotent on url). Images get a Claude description + quality check. */
async function addAsset({ url, kind = 'image', description = '', source = 'whatsapp' }) {
  const existing = await one('SELECT * FROM gp_assets WHERE url=$1', [url]);
  if (existing) return existing;
  let info = { description, quality: 'ok', issues: '' };
  if (kind === 'image') {
    const d = await describeImage(url, description);
    info = { description: description ? `${description}. ${d.description}` : d.description, quality: d.quality, issues: d.issues };
  }
  return one(
    `INSERT INTO gp_assets(url, kind, description, quality, issues, source) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT (tenant_id, url) DO UPDATE SET url=EXCLUDED.url RETURNING *`,
    [url, kind, info.description || '', info.quality, info.issues || null, source],
  );
}

/** Make sure every photo_library entry from business.json is catalogued. */
async function syncProfileLibrary(profile = loadProfile()) {
  const known = new Set((await q('SELECT url FROM gp_assets')).map((r) => r.url));
  for (const item of profile.photo_library) {
    if (!known.has(item.url)) await addAsset({ url: item.url, kind: item.kind, description: item.description, source: 'profile' });
  }
}

/** Usable assets, least-used first, capped for prompt size. */
async function library(limit = 40) {
  return q(
    `SELECT id, url, kind, description, quality, source, uses, enhanced FROM gp_assets
     WHERE coalesce(quality,'ok') <> 'poor'
     ORDER BY uses ASC, last_used_at ASC NULLS FIRST, id DESC LIMIT $1`,
    [limit],
  );
}

async function markUsed(urls) {
  const list = [...new Set(urls.filter(Boolean))];
  if (list.length) await q('UPDATE gp_assets SET uses = uses + 1, last_used_at = now() WHERE url = ANY($1)', [list]);
}

module.exports = { addAsset, syncProfileLibrary, library, markUsed, describeImage };

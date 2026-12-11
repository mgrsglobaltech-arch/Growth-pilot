'use strict';
// Creative specs (what Claude designs) -> rendered media (what gets published).
//   image    : 1 designed slide (1080x1350)
//   carousel : 3-8 slides, cover first, call-to-action last
//   reel     : 3-6 scenes (photo/video + text), 1080x1920 with music
const { cfg } = require('./config');
const { obj, askJSON } = require('./claude');
const media = require('./media');
const { generateImage } = require('./images');

const SLIDE_TEMPLATES = ['photo', 'photo_caption', 'offer', 'tip', 'quote', 'festival', 'testimonial', 'cover', 'list', 'cta'];
const PHOTO_TEMPLATES = new Set(['photo', 'photo_caption', 'offer', 'cover']);
const FORMATS = ['image', 'carousel', 'reel'];

const SLIDE = obj({
  template: { type: 'string', enum: SLIDE_TEMPLATES },
  kicker: { type: 'string', description: 'tiny label above the headline, or empty' },
  headline: { type: 'string', description: 'max ~8 words' },
  body: { type: 'string', description: 'max ~18 words, or empty' },
  price: { type: 'string', description: 'only if the price is in the profile, else empty' },
  cta: { type: 'string', description: 'short call to action, or empty' },
  asset: { type: 'integer', description: 'index in the media library, or -1 for none' },
});
const SCENE = obj({
  text: { type: 'string', description: 'on-screen text, max ~7 words' },
  asset: { type: 'integer', description: 'index in the media library (photo or video), or -1 for a brand-colour background' },
  seconds: { type: 'number', description: '2 to 4' },
});
// Fields added to each post in the planning schema.
const SPEC_PROPS = {
  format: { type: 'string', enum: FORMATS },
  slides: { type: 'array', items: SLIDE, description: 'image: exactly 1; carousel: 3-8 (cover first, cta last); reel: empty' },
  scenes: { type: 'array', items: SCENE, description: 'reel: 3-6 scenes, first one is the hook; otherwise empty' },
  image_prompt: { type: 'string', description: 'ideal photo for this post if the library has nothing suitable' },
};

function brandFor(profile) {
  return {
    ...profile.brand,
    name: profile.brand?.name || profile.name,
    whatsapp: profile.brand?.whatsapp || cfg().waBusinessNumber || '',
    handle: profile.brand?.handle || '',
  };
}

const clip = (s, n) => (s || '').toString().trim().slice(0, n);

/** Enforce platform limits so a bad spec can never break publishing. */
function normalizeSpec(spec) {
  let format = FORMATS.includes(spec.format) ? spec.format : 'image';
  let slides = (spec.slides || []).map((s) => ({
    template: SLIDE_TEMPLATES.includes(s.template) ? s.template : 'photo_caption',
    kicker: clip(s.kicker, 40), headline: clip(s.headline, 90), body: clip(s.body, 160),
    price: clip(s.price, 24), cta: clip(s.cta, 40), asset: Number.isInteger(s.asset) ? s.asset : -1,
  }));
  let scenes = (spec.scenes || []).map((s) => ({
    text: clip(s.text, 70), asset: Number.isInteger(s.asset) ? s.asset : -1,
    seconds: Math.min(4.5, Math.max(1.5, Number(s.seconds) || 3)),
  }));
  if (format === 'reel' && scenes.length < 2) format = slides.length > 1 ? 'carousel' : 'image';
  if (format === 'carousel' && slides.length < 2) format = 'image';
  if (format === 'image') slides = slides.slice(0, 1);
  if (format === 'carousel') slides = slides.slice(0, 10);
  if (format === 'reel') { scenes = scenes.slice(0, 8); slides = []; }
  if (format !== 'reel') scenes = [];
  if (format !== 'reel' && !slides.length) slides = [{ template: 'photo', kicker: '', headline: '', body: '', price: '', cta: '', asset: -1 }];
  return { format, slides, scenes, image_prompt: clip(spec.image_prompt, 500) };
}

/**
 * Pure: turn a normalized spec + library into media-service requests.
 * `generated` = url of an AI image to use where a photo template has no library photo.
 */
function buildRenderJob(spec, lib, generated = null) {
  const at = (i) => (Number.isInteger(i) && i >= 0 && lib[i] ? lib[i] : null);
  if (spec.format === 'reel') {
    return {
      kind: 'reel',
      scenes: spec.scenes.map((s) => {
        const a = at(s.asset);
        const src = a ? (a.kind === 'video' ? { video_url: a.url } : { photo_url: a.url }) : (generated ? { photo_url: generated } : {});
        return { text: s.text, seconds: s.seconds, ...src };
      }),
    };
  }
  const total = spec.slides.filter((s) => s.template === 'list').length;
  let n = 0;
  return {
    kind: 'images',
    slides: spec.slides.map((s) => {
      const a = at(s.asset);
      const photoUrl = a && a.kind === 'image' ? a.url : (PHOTO_TEMPLATES.has(s.template) ? generated : null);
      const data = { kicker: s.kicker, headline: s.headline, body: s.body, price: s.price, cta: s.cta };
      if (s.template === 'list') { n += 1; data.index = n; data.total = total; }
      return { template: s.template, data, photo_url: photoUrl || undefined };
    }),
  };
}

/** Which library urls a spec uses (to rotate photos fairly). */
function usedAssets(spec, lib) {
  const idx = spec.format === 'reel' ? spec.scenes.map((s) => s.asset) : spec.slides.map((s) => s.asset);
  return idx.map((i) => lib[i]?.url).filter(Boolean);
}

/** Render a spec. Returns {format, media, image_url, overflow, ai_generated}. */
async function renderSpec(spec, lib, profile) {
  const brand = brandFor(profile);
  let generated = null;
  const needsPhoto = spec.format === 'reel'
    ? spec.scenes.some((s) => !lib[s.asset])
    : spec.slides.some((s) => PHOTO_TEMPLATES.has(s.template) && !(lib[s.asset]?.kind === 'image'));
  if (needsPhoto && cfg().imageApiUrl && spec.image_prompt) {
    try { generated = await generateImage(spec.image_prompt, profile); } catch { generated = null; }
  }
  const job = buildRenderJob(spec, lib, generated);
  if (job.kind === 'reel') {
    const r = await media.renderReel(job.scenes, brand, true);
    return {
      format: 'reel', image_url: r.cover_url, overflow: false, ai_generated: Boolean(generated),
      media: { type: 'reel', video_url: r.url, cover_url: r.cover_url, seconds: r.seconds, items: [] },
    };
  }
  const r = await media.renderImages(job.slides, brand);
  const items = r.slides.map((s) => ({ url: s.url, overflow: Boolean(s.overflow), template: s.template }));
  return {
    format: spec.format, image_url: items[0].url, overflow: items.some((i) => i.overflow), ai_generated: Boolean(generated),
    media: { type: spec.format, items },
  };
}

const QA_SCHEMA = obj({
  ok: { type: 'boolean', description: 'true if this is ready to publish as is' },
  issues: { type: 'array', items: { type: 'string' } },
  fixed: obj(SPEC_PROPS),
});

/** Claude looks at the rendered result; returns {ok, issues, fixed}. */
async function reviewCreative({ spec, rendered, caption, profile, libText }) {
  const imgs = rendered.format === 'reel'
    ? [{ label: 'Reel cover frame:', url: rendered.media.cover_url }]
    : rendered.media.items.slice(0, 5).map((it, i) => ({ label: `Slide ${i + 1}${it.overflow ? ' (text did not fit)' : ''}:`, url: it.url }));
  return askJSON({
    system: `You are the design QA reviewer for "${profile.name}". Check rendered social posts before they go live.
Fail a post for: text that is cut off, overlapping or unreadable; spelling mistakes; facts, prices or offers not in the profile; a photo that does not match the text; a weak or missing hook; anything off-brand or embarrassing.
If it fails, return a corrected spec in "fixed" (shorter text, a different template or photo). If it passes, return the original spec in "fixed".`,
    prompt: `Caption:\n${caption}\n\nSpec:\n${JSON.stringify(spec)}\n\nMedia library:\n${libText}`,
    schema: QA_SCHEMA,
    images: imgs,
    maxTokens: 8000,
  });
}

module.exports = {
  SPEC_PROPS, SLIDE_TEMPLATES, FORMATS, normalizeSpec, buildRenderJob, renderSpec, reviewCreative, usedAssets, brandFor,
};

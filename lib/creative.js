'use strict';
// Creative specs (what Claude designs) -> rendered media (what gets published).
//   image    : 1 designed slide (1080x1350)
//   carousel : 3-8 slides, cover first, call-to-action last
//   reel     : 3-6 scenes (photo/video + text), 1080x1920 with music
const { cfg } = require('./config');
const { obj, askJSON } = require('./claude');
const media = require('./media');
const { generateImage } = require('./images');
const genai = require('./genai');

const SLIDE_TEMPLATES = ['photo', 'photo_caption', 'offer', 'tip', 'quote', 'festival', 'testimonial', 'cover', 'list', 'cta', 'call_screen', 'chat', 'stat', 'before_after'];
const PHOTO_TEMPLATES = new Set(['photo', 'photo_caption', 'offer', 'cover']);
const FORMATS = ['image', 'carousel', 'reel'];
const DESIGN_SCENES = new Set(['call_screen', 'chat', 'stat', 'before_after', 'cta']);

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
  design: {
    type: 'string', enum: ['', 'call_screen', 'chat', 'stat', 'before_after', 'cta'],
    description: 'optional: show this scene as an animated design instead of a photo (fields as for slides; text = its headline); empty = photo/video scene',
  },
  kicker: { type: 'string', description: 'design scenes only, as for slides, or empty' },
  body: { type: 'string', description: 'design scenes only, as for slides, or empty' },
  price: { type: 'string', description: 'design scenes only, as for slides, or empty' },
  sound: { type: 'boolean', description: 'keep a library video\'s own sound (e.g. a recorded call or someone speaking)' },
  cue: { type: 'string', description: 'with a voiceover: the first 2-4 words of the voiceover spoken as this scene starts, copied exactly (empty for scene 1)' },
  motion: {
    type: 'string',
    description: 'premium: what should move in an AI video made from this photo (e.g. "steam rising, slow push-in"), only things already in the photo; empty = no AI video',
  },
});
// Fields added to each post in the planning schema.
const SPEC_PROPS = {
  format: { type: 'string', enum: FORMATS },
  slides: { type: 'array', items: SLIDE, description: 'image: exactly 1; carousel: 3-8 (cover first, cta last); reel: empty' },
  scenes: { type: 'array', items: SCENE, description: 'reel: 3-6 scenes (with a voiceover: one per idea, up to 14), first one is the hook; otherwise empty' },
  image_prompt: { type: 'string', description: 'ideal photo for this post if the library has nothing suitable' },
  voiceover: { type: 'string', description: 'reel only: spoken script (about 2.3 words per second of the reel), hook first, call to action last; empty for none' },
  caption_keywords: { type: 'array', items: { type: 'string' }, description: 'reel with voiceover: 4-10 words of the voiceover to stress in the captions, copied exactly as written there' },
};

/** How the media service should pace the narration (energetic = tight pauses + faster). */
function voiceOptions(profile) {
  const c = profile.creative || {};
  const tempo = Math.min(1.25, Math.max(0.85, Number(c.voice_tempo) || 1));
  return { tempo, tight_pauses: c.voice_style === 'energetic' };
}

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
    motion: clip(s.motion, 300),
    design: DESIGN_SCENES.has(s.design) ? s.design : '',
    kicker: clip(s.kicker, 40), body: clip(s.body, 200), price: clip(s.price, 24), sound: Boolean(s.sound),
    cue: clip(s.cue, 80),
  }));
  if (format === 'reel' && scenes.length < 2) format = slides.length > 1 ? 'carousel' : 'image';
  if (format === 'carousel' && slides.length < 2) format = 'image';
  if (format === 'image') slides = slides.slice(0, 1);
  // "cta" is a closing carousel slide; alone it is a flat text card, so use a tip design instead.
  if (format === 'image' && slides[0]?.template === 'cta') slides[0].template = 'tip';
  if (format === 'carousel') slides = slides.slice(0, 10);
  if (format === 'reel') { scenes = scenes.slice(0, 14); slides = []; }
  if (format !== 'reel') scenes = [];
  if (format !== 'reel' && !slides.length) slides = [{ template: 'photo', kicker: '', headline: '', body: '', price: '', cta: '', asset: -1 }];
  const keywords = format === 'reel' ? (spec.caption_keywords || []).map((k) => clip(k, 30)).filter(Boolean).slice(0, 12) : [];
  return { format, slides, scenes, image_prompt: clip(spec.image_prompt, 500), voiceover: format === 'reel' ? clip(spec.voiceover, 1600) : '', caption_keywords: keywords };
}

// ---------- Syncing a reel to its narration ----------
const VOICE_DELAY = 0.3; // the media service starts the narration 0.3 s into the reel
const norm = (w) => String(w).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
/** Narration as written, minus delivery tags like [excited] and dashes. */
const scriptTokens = (text) => String(text || '').replace(/\[[^\]]*\]/g, ' ').replace(/[—–]/g, ' ').split(/\s+/).filter((w) => norm(w));

/**
 * Pure: scene lengths that follow the narration. Each scene starts when its "cue" words are
 * spoken; scenes without a cue that can be found share the time around them in proportion to
 * their planned length. The last scene runs to the end of the narration plus a short tail.
 */
function timeScenes(scenes, words, voiceSeconds) {
  const n = scenes.length;
  const total = Math.max(voiceSeconds + VOICE_DELAY + 0.5, n * 1.2);
  const w = words.map((x) => ({ ...x, n: norm(x.text) }));
  const starts = new Array(n).fill(null);
  starts[0] = 0;
  let from = 0;
  for (let i = 1; i < n; i++) {
    const cue = scriptTokens(scenes[i].cue).map(norm).slice(0, 4);
    if (!cue.length) continue;
    for (let j = from; j < w.length; j++) {
      if (cue.every((c, k) => w[j + k] && w[j + k].n === c)) {
        starts[i] = Math.max(0, w[j].start + VOICE_DELAY - 0.1); from = j + 1; break;
      }
    }
  }
  // fill the gaps in proportion to the planned scene lengths
  for (let i = 1; i < n; i++) {
    if (starts[i] != null) continue;
    let k = i; while (k < n && starts[k] == null) k++;
    const a = starts[i - 1]; const b = k < n ? starts[k] : total;
    const plan = scenes.slice(i - 1, k).map((s) => s.seconds || 3); const sum = plan.reduce((x, y) => x + y, 0);
    let t = a;
    for (let m = i; m < k; m++) { t += ((b - a) * plan[m - i]) / sum; starts[m] = t; }
  }
  // keep cues in order and give every scene at least 1.2 s
  for (let i = 1; i < n; i++) starts[i] = Math.max(starts[i], starts[i - 1] + 1.2);
  const secs = starts.map((s, i) => (i < n - 1 ? starts[i + 1] : Math.max(total, s + 1.2)) - s);
  return secs.map((s) => Math.round(s * 100) / 100);
}

/**
 * Pure: caption words for the media service. Timings come from the transcription; when it has
 * as many words as the script, the script's spelling is shown (English terms, CAPITALS).
 * Keywords: the planner's caption_keywords plus words written in CAPITALS in the script.
 */
function captionTrack(words, script, keywords = []) {
  const toks = scriptTokens(script);
  const same = toks.length === words.length;
  const out = words.map((w, i) => ({ text: same ? toks[i] : w.text, start: Math.round((w.start + VOICE_DELAY) * 1000) / 1000, end: Math.round((w.end + VOICE_DELAY) * 1000) / 1000 }));
  const keys = new Set(keywords.map(norm).filter(Boolean));
  // A word written in CAPITALS (3+ letters, so not "AI") is stressed where it is written, not everywhere.
  const shouting = (t) => { const bare = t.replace(/[^\p{L}\p{N}]/gu, ''); return bare.length >= 3 && /\p{Lu}/u.test(bare) && bare === bare.toUpperCase(); };
  return { words: out.map((w, i) => ({ ...w, key: keys.has(norm(w.text)) || (same && shouting(toks[i])) })) };
}

/**
 * Pure: turn a normalized spec + library into media-service requests.
 * `generated` = url of an AI image to use where a photo template has no library photo.
 */
function buildRenderJob(spec, lib, generated = null, premium = {}) {
  const at = (i) => (Number.isInteger(i) && i >= 0 && lib[i] ? lib[i] : null);
  const clips = premium.sceneClips || {};
  const photos = premium.scenePhotos || {};
  const slidePhotos = premium.slidePhotos || {};
  if (spec.format === 'reel') {
    return {
      kind: 'reel',
      voiceover_url: premium.voiceoverUrl || null,
      scenes: spec.scenes.map((s, i) => {
        const a = at(s.asset);
        let src;
        const seconds = premium.sceneSeconds?.[i] || s.seconds;
        // For the closing card, kicker is its button text (e.g. "Comment DEMO"), so no phone number is shown.
        if (s.design) return { text: s.text, seconds, design: { template: s.design, data: { kicker: s.kicker, body: s.body, price: s.price, ...(s.design === 'cta' ? { cta: s.kicker || 'Comment DEMO' } : {}) } } };
        if (clips[i]) src = { video_url: clips[i], keep_audio: true };
        else if (a && a.kind === 'video') src = { video_url: a.url, ...(s.sound ? { keep_audio: true } : {}) };
        else if (photos[i]) src = { photo_url: photos[i] };
        else if (a) src = { photo_url: a.url };
        else src = generated ? { photo_url: generated } : {};
        return { text: s.text, seconds, ...src };
      }),
    };
  }
  const total = spec.slides.filter((s) => s.template === 'list').length;
  let n = 0;
  return {
    kind: 'images',
    slides: spec.slides.map((s) => {
      const a = at(s.asset);
      const own = a && a.kind === 'image' ? (slidePhotos[spec.slides.indexOf(s)] || a.url) : null;
      const photoUrl = own || (PHOTO_TEMPLATES.has(s.template) ? generated : null);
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

const veoPrompt = (scene, asset, profile) => `${scene.motion}. Photorealistic commercial video for ${profile.name}${asset?.description ? `, showing ${asset.description}` : ''}.
Keep everything exactly as in the image: same food, plating and setting; do not add new items or people.
Vertical 9:16, smooth cinematic camera movement, appetising natural lighting.
Sound: natural ambient sound only (sizzling, pouring, crunch, gentle kitchen ambience). No music, no speech, no text on screen.`;

/**
 * Premium step: enhance photos, animate photos into AI clips, record the voiceover.
 * `cache` (per post) means a QA retry reuses what was already paid for.
 * Never throws: each failure falls back to the standard visual and is noted.
 */
async function premiumAssets(spec, lib, profile, cache = {}) {
  const avail = genai.available(profile);
  const out = { slidePhotos: {}, scenePhotos: {}, sceneClips: {}, voiceoverUrl: null, notes: [], cost: 0, clips: 0, enhanced: 0 };
  if (!avail.video && !avail.image && !avail.voice) return out;
  // Each paid generation runs once per post (the QA retry reuses it); its cost is counted
  // only by the render that actually paid for it.
  const memo = async (key, fn) => {
    const fresh = !(key in cache);
    if (fresh) cache[key] = fn().catch((e) => { out.notes.push(e.message.slice(0, 160)); return null; });
    const v = await cache[key];
    if (fresh && v?.usd) out.cost += v.usd;
    return v;
  };
  const asset = (i) => (Number.isInteger(i) && i >= 0 ? lib[i] : null);
  if (spec.format !== 'reel') {
    if (avail.image) {
      await Promise.all(spec.slides.map(async (sl, i) => {
        const a = asset(sl.asset);
        if (!a || a.kind !== 'image' || !PHOTO_TEMPLATES.has(sl.template)) return;
        const r = await memo(`img|${a.url}|4:5`, () => genai.enhancedAsset(a, '4:5'));
        if (r) { out.slidePhotos[i] = r.url; out.enhanced += 1; }
      }));
    }
    return out;
  }
  let budget = Number(profile.creative.ai_clips_per_reel) || 0;
  await Promise.all(spec.scenes.map(async (sc, i) => {
    const a = asset(sc.asset);
    if (!a || a.kind !== 'image') return;
    let base = a.url;
    if (avail.image) {
      const r = await memo(`img|${a.url}|9:16`, () => genai.enhancedAsset(a, '9:16'));
      if (r) { base = r.url; out.scenePhotos[i] = r.url; out.enhanced += 1; }
    }
    if (avail.video && sc.motion && budget > 0) {
      budget -= 1;
      const clip = await memo(`vid|${base}|${sc.motion}|${genai.veoSeconds(sc.seconds)}`, () => genai.videoFromPhoto({
        imageUrl: base, prompt: veoPrompt(sc, a, profile), seconds: sc.seconds, label: sc.text,
      }));
      if (clip) { out.sceneClips[i] = clip.url; out.clips += 1; }
    }
  }));
  if (avail.voice && spec.voiceover) {
    const cr = profile.creative;
    const vo = await memo(`vo|${spec.voiceover}`, () => genai.voiceover({ text: spec.voiceover, voiceId: cr.voice_id, style: cr.voice_style }));
    if (vo) {
      out.voiceoverUrl = vo.url;
      // Pace it first (tight pauses, tempo), so the word timings below match what is heard.
      const pace = voiceOptions(profile);
      if (pace.tight_pauses || Math.abs(pace.tempo - 1) > 0.01) {
        const paced = await memo(`pace|${vo.url}|${pace.tempo}|${pace.tight_pauses}`, () => media.paceAudio(vo.url, pace));
        if (paced?.url) { out.voiceoverUrl = paced.url; out.voicePaced = true; out.voiceSeconds = paced.seconds; }
      }
      if (cr.captions !== false) {
        const words = await memo(`words|${out.voiceoverUrl}`, () => genai.transcribeWords({ url: out.voiceoverUrl, seconds: out.voiceSeconds || 30, language: cr.voiceover_language }));
        if (words?.length) {
          const voiceSeconds = out.voiceSeconds || words[words.length - 1].end;
          out.sceneSeconds = timeScenes(spec.scenes, words, voiceSeconds);
          out.captions = captionTrack(words, spec.voiceover, spec.caption_keywords);
        }
      }
      if (cr.sound_effects !== false || cr.ai_music !== false) out.notes.push(...await genai.ensureSoundLibrary(profile));
    }
  }
  return out;
}

/** Render a spec. Returns {format, media, image_url, overflow, ai_generated, ai_cost, premium}. */
async function renderSpec(spec, lib, profile, cache = {}) {
  const brand = brandFor(profile);
  const premium = await premiumAssets(spec, lib, profile, cache);
  const aiUsed = premium.clips > 0 || premium.enhanced > 0;
  const summary = { clips: premium.clips, enhanced: premium.enhanced, voiceover: Boolean(premium.voiceoverUrl), captions: Boolean(premium.captions), notes: premium.notes };
  let generated = null;
  const needsPhoto = spec.format === 'reel'
    ? spec.scenes.some((s) => !lib[s.asset])
    : spec.slides.some((s) => PHOTO_TEMPLATES.has(s.template) && !(lib[s.asset]?.kind === 'image'));
  if (needsPhoto && cfg().imageApiUrl && spec.image_prompt) {
    try { generated = await generateImage(spec.image_prompt, profile); } catch { generated = null; }
  }
  const job = buildRenderJob(spec, lib, generated, premium);
  if (job.kind === 'reel') {
    const r = await media.renderReel(job.scenes, brand, true, job.voiceover_url, premium.voicePaced ? {} : voiceOptions(profile), {
      captions: premium.captions ? { ...premium.captions, style: profile.creative.caption_style || 'kinetic', mode: profile.creative.caption_mode || 'smart' } : null,
      sfx: profile.creative.sound_effects !== false,
      effects: profile.creative.reel_effects !== false ? { moves: true, end_card: true, zoom: Number(profile.creative.zoom_punch ?? 0.025) } : null,
    });
    return {
      format: 'reel', image_url: r.cover_url, overflow: false, ai_generated: Boolean(generated) || aiUsed,
      ai_cost: Math.round(premium.cost * 100) / 100, premium: summary,
      media: { type: 'reel', video_url: r.url, cover_url: r.cover_url, frames: r.frames || [], seconds: r.seconds, items: [], voiceover: Boolean(job.voiceover_url) },
    };
  }
  const r = await media.renderImages(job.slides, brand);
  const items = r.slides.map((s) => ({ url: s.url, overflow: Boolean(s.overflow), template: s.template }));
  return {
    format: spec.format, image_url: items[0].url, overflow: items.some((i) => i.overflow), ai_generated: Boolean(generated) || aiUsed,
    ai_cost: Math.round(premium.cost * 100) / 100, premium: summary,
    media: { type: spec.format, items },
  };
}

const QA_SCHEMA = obj({
  ok: { type: 'boolean', description: 'true if this is ready to publish as is' },
  issues: { type: 'array', items: { type: 'string' } },
  fixed: obj(SPEC_PROPS),
});

/** Claude looks at the rendered result; returns {ok, issues, fixed}. */
async function reviewCreative({ spec, rendered, caption, profile, libText, lib = [] }) {
  const firstPhoto = spec.format === 'reel' ? spec.scenes.map((s) => lib[s.asset]).find((a) => a?.kind === 'image') : null;
  const imgs = rendered.format === 'reel'
    ? [
      { label: 'Reel cover frame:', url: rendered.media.cover_url },
      ...(rendered.media.frames || []).map((u, i) => ({ label: `Reel frame ${i + 1}:`, url: u })),
      ...(firstPhoto && rendered.premium?.clips ? [{ label: 'Original photo (the AI video must show the same product):', url: firstPhoto.url }] : []),
    ]
    : rendered.media.items.slice(0, 5).map((it, i) => ({ label: `Slide ${i + 1}${it.overflow ? ' (text did not fit)' : ''}:`, url: it.url }));
  return askJSON({
    system: `You are the design QA reviewer for "${profile.name}". Check rendered social posts before they go live.
Fail a post for: text that is cut off, overlapping or unreadable; spelling mistakes; facts, prices or offers not in the profile; a photo that does not match the text; a weak or missing hook; anything off-brand or embarrassing.
AI-made video frames and retouched photos must show the real product faithfully: fail them if the food looks different from the original photo, deformed, melted, duplicated, or has garbled text or extra hands. In that case set "motion" to empty for the scenes concerned in "fixed".
Voiceover script (if any): natural, short sentences, in the requested language, and roughly 2.3 words per second of the reel.
If it fails, return a corrected spec in "fixed" (shorter text, a different template or photo). If it passes, return the original spec in "fixed".`,
    prompt: `Caption:\n${caption}\n\nSpec:\n${JSON.stringify(spec)}\n\nMedia library:\n${libText}`,
    schema: QA_SCHEMA,
    images: imgs,
    maxTokens: 8000,
  });
}

module.exports = {
  SPEC_PROPS, SLIDE_TEMPLATES, FORMATS, normalizeSpec, buildRenderJob, renderSpec, reviewCreative, usedAssets, brandFor, premiumAssets, veoPrompt,
  timeScenes, captionTrack, scriptTokens,
};

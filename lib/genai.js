'use strict';
// Premium generation: AI video clips from your photos (Google Veo), studio-style photo
// enhancement (Gemini image model) and voiceovers (ElevenLabs).
//
// Every call is costed up front against creative.ai_monthly_cap_usd and logged in gp_ai_spend.
// Anything that fails or would break the cap returns null, and the post falls back to the
// standard (template) visuals, so a provider outage never blocks posting.
const { fetch } = require('./http');
const { cfg, loadProfile } = require('./config');
const { q, one, logEvent, withTx } = require('./db');
const media = require('./media');
const { sleep } = require('./meta');

class BudgetError extends Error {}

async function monthSpendUsd() {
  const r = await one("SELECT coalesce(sum(usd),0)::float AS usd FROM gp_ai_spend WHERE created_at >= date_trunc('month', now())");
  return r.usd;
}

/** Reserve an estimated cost. Throws BudgetError when it would pass the monthly cap. */
async function reserve(kind, provider, units, usd, note) {
  const cap = Number(loadProfile().creative.ai_monthly_cap_usd) || 0;
  // Check and insert in one transaction under a lock, so parallel clips can't overshoot the cap.
  const id = await withTx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('gp_ai_spend'))");
    const { rows: [s] } = await c.query("SELECT coalesce(sum(usd),0)::float AS spent FROM gp_ai_spend WHERE created_at >= date_trunc('month', now())");
    if (s.spent + usd > cap) throw new BudgetError(`AI budget reached ($${s.spent.toFixed(2)} of $${cap} this month), standard visuals used`);
    const { rows: [r] } = await c.query('INSERT INTO gp_ai_spend(kind, provider, units, usd, note) VALUES($1,$2,$3,$4,$5) RETURNING id', [kind, provider, units, usd, note || null]);
    return r.id;
  });
  return id;
}

/** A failed generation is (most likely) not billed: release the reservation. */
async function release(id, error) {
  await q('UPDATE gp_ai_spend SET usd=0, ok=false, note=left(coalesce(note,\'\') || $2, 300) WHERE id=$1', [id, ` | failed: ${error}`]);
}

async function download(url, headers = {}) {
  const res = await fetch(url, { headers, timeoutMs: 120000 });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  return { buffer: await res.buffer(), mime: (res.headers.get('content-type') || '').split(';')[0] };
}

const gHeaders = () => ({ 'x-goog-api-key': cfg().geminiApiKey, 'Content-Type': 'application/json' });

function available(profile = loadProfile()) {
  const c = cfg();
  const cr = profile.creative;
  const premium = cr.tier === 'premium';
  return {
    video: premium && Boolean(c.geminiApiKey),
    image: premium && cr.enhance_photos !== false && Boolean(c.geminiApiKey),
    voice: premium && cr.voiceover !== false && Boolean(c.elevenApiKey && (cr.voice_id || c.elevenVoiceId)),
  };
}

// ---------- Veo: image -> video clip with native sound ----------

/** Veo makes 4, 6 or 8 second clips. Scenes are at most 4.5 s and the last frame is held,
 *  so anything up to 5 s gets the cheapest 4 s clip. */
const veoSeconds = (s) => (s <= 5 ? 4 : s <= 7 ? 6 : 8);

/**
 * Animate a still photo into a short vertical clip.
 * Returns {url} of the stored mp4 (with Veo's generated ambient sound) or throws.
 */
async function videoFromPhoto({ imageUrl, prompt, seconds, label = '' }) {
  const c = cfg();
  const secs = veoSeconds(seconds);
  const usd = secs * c.veoUsdPerSecond;
  const img = await download(imageUrl);
  const id = await reserve('video', `veo:${c.veoModel}`, secs, usd, label);
  try {
    const start = await fetch(`${c.geminiBaseUrl}/v1beta/models/${c.veoModel}:predictLongRunning`, {
      method: 'POST', headers: gHeaders(), timeoutMs: 60000,
      body: JSON.stringify({
        instances: [{ prompt, image: { bytesBase64Encoded: img.buffer.toString('base64'), mimeType: img.mime || 'image/jpeg' } }],
        parameters: {
          aspectRatio: '9:16',
          durationSeconds: secs,
          negativePrompt: 'text, captions, subtitles, watermark, logo, deformed food, extra dishes, cartoon, blurry, distorted hands',
        },
      }),
    });
    const op = await start.json().catch(() => ({}));
    if (!start.ok || !op.name) throw new Error(`Veo start failed: ${op.error?.message || start.status}`);
    // Generation usually takes 1-6 minutes.
    let done = null;
    for (let i = 0; i < 60 && !done; i++) {
      await sleep(i === 0 ? Math.min(5000, c.veoPollMs) : c.veoPollMs);
      const r = await fetch(`${c.geminiBaseUrl}/v1beta/${op.name}`, { headers: gHeaders(), timeoutMs: 30000 });
      const st = await r.json().catch(() => ({}));
      if (st.error) throw new Error(`Veo failed: ${st.error.message}`);
      if (st.done) done = st;
    }
    if (!done) throw new Error('Veo took more than 10 minutes');
    const resp = done.response?.generateVideoResponse || {};
    const uri = resp.generatedSamples?.[0]?.video?.uri;
    if (!uri) {
      const why = resp.raiMediaFilteredReasons?.join('; ') || 'no video returned (possibly filtered)';
      throw new Error(`Veo: ${why}`);
    }
    const vid = await download(uri, { 'x-goog-api-key': c.geminiApiKey });
    const stored = await media.store(vid.buffer, 'video/mp4');
    return { url: stored.url, seconds: secs, usd };
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

// ---------- Gemini image: retouch a real photo ----------

const ENHANCE_PROMPT = (aspect, what) => `Retouch this real photo for a premium social media post${what ? ` (${what})` : ''}.
Keep the product/dish EXACTLY as it is: same food, portions, ingredients, plating and colours. Do not add or remove items.
Improve: professional lighting, sharpness, appetising warmth, clean tidy background with shallow depth of field.
Recompose to a ${aspect} frame with the subject centred and room at the top and bottom for text.
No text, no logos, no watermarks, no people added.`;

/** Returns {url} of the stored, enhanced JPEG or throws. */
async function enhancePhoto({ imageUrl, aspect = '4:5', description = '' }) {
  const c = cfg();
  const img = await download(imageUrl);
  const id = await reserve('image', `gemini:${c.geminiImageModel}`, 1, c.imageUsdEach, `enhance ${aspect}`);
  try {
    const res = await fetch(`${c.geminiBaseUrl}/v1beta/models/${c.geminiImageModel}:generateContent`, {
      method: 'POST', headers: gHeaders(), timeoutMs: 180000,
      body: JSON.stringify({
        contents: [{ parts: [{ text: ENHANCE_PROMPT(aspect, description) }, { inline_data: { mime_type: img.mime || 'image/jpeg', data: img.buffer.toString('base64') } }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: aspect } },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Gemini image: ${data.error?.message || res.status}`);
    const part = (data.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData || p.inline_data);
    const inline = part?.inlineData || part?.inline_data;
    if (!inline?.data) throw new Error(`Gemini image: no image returned (${data.candidates?.[0]?.finishReason || 'unknown'})`);
    const stored = await media.store(Buffer.from(inline.data, 'base64'), inline.mimeType || inline.mime_type || 'image/png');
    return { url: stored.url, usd: c.imageUsdEach };
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

/** Enhanced version of a library asset, made once per aspect ratio and reused. */
async function enhancedAsset(asset, aspect) {
  if (!asset || asset.kind !== 'image') return null;
  const cached = asset.enhanced?.[aspect];
  if (cached) return { url: cached, usd: 0 };
  const r = await enhancePhoto({ imageUrl: asset.url, aspect, description: asset.description });
  if (asset.id) await q('UPDATE gp_assets SET enhanced = enhanced || $2::jsonb WHERE id=$1', [asset.id, JSON.stringify({ [aspect]: r.url })]);
  asset.enhanced = { ...(asset.enhanced || {}), [aspect]: r.url };
  return r;
}

// ---------- ElevenLabs voiceover ----------

// The v3 model only accepts stability 0 (creative), 0.5 (natural) or 1 (robust) and has no "style";
// "energetic" uses its creative setting, which follows delivery tags such as [excited].
function voiceSettings(model, style) {
  if (/v3/.test(model)) return { stability: style === 'energetic' ? 0 : 0.5, similarity_boost: 0.8 };
  return style === 'energetic'
    ? { stability: 0.3, similarity_boost: 0.8, style: 0.6, use_speaker_boost: true }
    : { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true };
}

async function voiceover({ text, voiceId, style = 'natural' }) {
  const c = cfg();
  const chars = text.length;
  const usd = (chars / 1000) * c.elevenUsdPer1k;
  const id = await reserve('voice', `elevenlabs:${c.elevenModel}`, chars, usd, text.slice(0, 60));
  try {
    const res = await fetch(`${c.elevenBaseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId || c.elevenVoiceId)}?output_format=mp3_44100_128`, {
      method: 'POST', timeoutMs: 120000,
      headers: { 'xi-api-key': c.elevenApiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        text, model_id: c.elevenModel,
        voice_settings: voiceSettings(c.elevenModel, style),
      }),
    });
    if (!res.ok) throw new Error(`ElevenLabs HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const stored = await media.store(await res.buffer(), 'audio/mpeg');
    return { url: stored.url, usd };
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

// ---------- ElevenLabs: word timings, sound effects, music ----------

/** multipart/form-data body for the ElevenLabs upload endpoints (the engine's fetch takes a Buffer). */
function multipart(fields, file) {
  const boundary = `----gp${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v == null || v === '') continue;
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
    parts.push(file.buffer, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

const LANG_CODES = { english: 'eng', telugu: 'tel', hindi: 'hin', tamil: 'tam', kannada: 'kan', malayalam: 'mal', marathi: 'mar', bengali: 'ben', gujarati: 'guj', urdu: 'urd', arabic: 'ara' };

/**
 * When each word of a voiceover is spoken: [{text, start, end}] in seconds (ElevenLabs Scribe).
 * Used to sync captions and scene cuts to the narration.
 */
async function transcribeWords({ url, seconds = 30, language = '' }) {
  const c = cfg();
  const audio = await download(url);
  const usd = (Math.max(seconds, 1) / 60) * c.elevenSttUsdPerMin;
  const id = await reserve('voice', 'elevenlabs:scribe_v1', Math.round(seconds), usd, 'caption timings');
  try {
    const form = multipart({ model_id: 'scribe_v1', timestamps_granularity: 'word', language_code: LANG_CODES[String(language).toLowerCase()] || '' },
      { name: 'voiceover.mp3', type: audio.mime || 'audio/mpeg', buffer: audio.buffer });
    const res = await fetch(`${c.elevenBaseUrl}/v1/speech-to-text`, {
      method: 'POST', timeoutMs: 180000, headers: { 'xi-api-key': c.elevenApiKey, 'Content-Type': form.type }, body: form.body,
    });
    if (!res.ok) throw new Error(`ElevenLabs speech-to-text HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    return (data.words || []).filter((w) => w.type === 'word' && String(w.text).trim())
      .map((w) => ({ text: String(w.text).trim(), start: Number(w.start) || 0, end: Number(w.end) || Number(w.start) || 0 }));
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

/**
 * What was said in a voice note: {text, language}. Any language Scribe knows (English, Telugu,
 * Hindi and mixes of them); the language is detected. Costed like other AI calls.
 */
async function transcribeAudio({ buffer, mime = 'audio/ogg' }) {
  const c = cfg();
  const seconds = Math.max(5, Math.round(buffer.length / 2500)); // voice notes are ~16-24 kbit/s Opus
  const id = await reserve('voice', 'elevenlabs:scribe_v1', seconds, (seconds / 60) * c.elevenSttUsdPerMin, 'voice message');
  try {
    const ext = /mpeg|mp3/.test(mime) ? 'mp3' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /amr/.test(mime) ? 'amr' : 'ogg';
    const form = multipart({ model_id: 'scribe_v1', tag_audio_events: 'false' }, { name: `voice.${ext}`, type: mime.split(';')[0] || 'audio/ogg', buffer });
    const res = await fetch(`${c.elevenBaseUrl}/v1/speech-to-text`, {
      method: 'POST', timeoutMs: 180000, headers: { 'xi-api-key': c.elevenApiKey, 'Content-Type': form.type }, body: form.body,
    });
    if (!res.ok) throw new Error(`ElevenLabs speech-to-text HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    return { text: String(data.text || '').replace(/\s+/g, ' ').trim(), language: data.language_code || '' };
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

/** A short sound effect as an mp3 Buffer. */
async function soundEffect({ text, seconds = 1 }) {
  const c = cfg();
  const id = await reserve('voice', 'elevenlabs:sound-generation', 1, c.elevenSfxUsdEach, text.slice(0, 60));
  try {
    const res = await fetch(`${c.elevenBaseUrl}/v1/sound-generation`, {
      method: 'POST', timeoutMs: 120000, headers: { 'xi-api-key': c.elevenApiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, duration_seconds: seconds, prompt_influence: 0.5 }),
    });
    if (!res.ok) throw new Error(`ElevenLabs sound effect HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return await res.buffer();
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

/** An instrumental background track as an mp3 Buffer. */
async function musicTrack({ prompt, seconds = 30 }) {
  const c = cfg();
  const id = await reserve('voice', 'elevenlabs:music', 1, c.elevenMusicUsdEach, prompt.slice(0, 60));
  try {
    const res = await fetch(`${c.elevenBaseUrl}/v1/music`, {
      method: 'POST', timeoutMs: 300000, headers: { 'xi-api-key': c.elevenApiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ prompt, music_length_ms: Math.round(seconds * 1000) }),
    });
    if (!res.ok) throw new Error(`ElevenLabs music HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return await res.buffer();
  } catch (e) {
    await release(id, e.message);
    throw e;
  }
}

const SOUND_EFFECTS = {
  whoosh: { text: 'Fast clean whoosh transition for a social media video, short and punchy', seconds: 0.8 },
  pop: { text: 'Soft modern UI pop notification sound, single click', seconds: 0.5 },
  ring: { text: 'Modern smartphone ringtone, two short rings', seconds: 1.6 },
};
let soundLibraryChecked = 0;

/**
 * Make sure the media service has the reel sound effects (and, if allowed, one music track).
 * Made once with ElevenLabs and kept on the media service; checked at most hourly. Never throws.
 */
async function ensureSoundLibrary(profile = loadProfile()) {
  const cr = profile.creative;
  if (!cfg().elevenApiKey || (cr.sound_effects === false && cr.ai_music === false)) return [];
  if (Date.now() - soundLibraryChecked < 3600e3) return [];
  soundLibraryChecked = Date.now();
  const notes = [];
  try {
    const lib = await media.libraryList();
    if (cr.sound_effects !== false) {
      for (const [name, sfx] of Object.entries(SOUND_EFFECTS)) {
        if ((lib.sfx || []).includes(name)) continue;
        try { await media.libraryUpload('sfx', name, await soundEffect(sfx)); } catch (e) { notes.push(`sound effect ${name}: ${e.message.slice(0, 120)}`); }
      }
    }
    if (cr.ai_music !== false && !(lib.music || []).length) {
      try {
        await media.libraryUpload('music', 'ai-track-1', await musicTrack({ prompt: 'Upbeat modern background track for an Instagram reel, punchy drums, bright synth, confident and energetic, no vocals, 120 bpm', seconds: 30 }));
      } catch (e) { notes.push(`music: ${e.message.slice(0, 120)}`); }
    }
  } catch (e) {
    notes.push(`sound library: ${e.message.slice(0, 120)}`);
  }
  return notes;
}

/** Cost estimate shown to the owner before anything is generated. */
function estimate(spec, avail, cfgv = cfg(), clipsPerReel = 3) {
  let usd = 0;
  if (spec.format === 'reel') {
    if (avail.video) {
      spec.scenes.filter((s) => s.motion && s.asset >= 0).slice(0, clipsPerReel)
        .forEach((s) => { usd += veoSeconds(s.seconds) * cfgv.veoUsdPerSecond; });
    }
    if (avail.voice && spec.voiceover) usd += (spec.voiceover.length / 1000) * cfgv.elevenUsdPer1k;
  }
  return Math.round(usd * 100) / 100;
}

async function monthSummary() {
  const rows = await q(
    `SELECT kind, count(*) FILTER (WHERE ok)::int AS n, coalesce(sum(usd),0)::float AS usd FROM gp_ai_spend
     WHERE created_at >= date_trunc('month', now()) GROUP BY kind`,
  );
  return { rows, total: rows.reduce((s, r) => s + r.usd, 0), cap: Number(loadProfile().creative.ai_monthly_cap_usd) || 0 };
}

/** Owner-facing AI spend text for the AI command and the daily report. */
async function spendText(profile = loadProfile()) {
  const av = available(profile);
  const on = [av.video && 'AI video', av.voice && 'voiceover', av.image && 'photo retouch'].filter(Boolean);
  const s = await monthSummary();
  const label = { video: '🎬 AI video clips', image: '🖼️ Retouched photos', voice: '🎙️ Voiceovers' };
  const lines = [
    '✨ *Premium content this month*',
    on.length ? `On: ${on.join(', ')}` : `Off (${profile.creative.tier !== 'premium' ? 'tier is not premium' : 'add GEMINI_API_KEY / ELEVENLABS_API_KEY'}): standard visuals are used`,
    '',
  ];
  for (const r of s.rows) lines.push(`${label[r.kind] || r.kind}: ${r.n} · $${r.usd.toFixed(2)}`);
  if (!s.rows.length) lines.push('Nothing generated yet.');
  lines.push(`Total: $${s.total.toFixed(2)} of $${s.cap} monthly cap`);
  if (s.cap && s.total >= s.cap * 0.9) lines.push('⚠️ Near the cap: new posts fall back to standard visuals. Raise creative.ai_monthly_cap_usd to continue.');
  return lines.join('\n');
}

module.exports = {
  spendText,
  available, videoFromPhoto, enhancePhoto, enhancedAsset, voiceover, estimate, veoSeconds, monthSpendUsd, monthSummary, BudgetError,
  transcribeWords, transcribeAudio, soundEffect, musicTrack, ensureSoundLibrary, multipart,
  logEvent,
};

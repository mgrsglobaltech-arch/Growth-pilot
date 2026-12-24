'use strict';
// GrowthPilot media service.
//   POST /render/images  {slides:[{template,data,photo_url}], brand, width, height} -> {urls:[...]}
//   POST /render/reel    {scenes:[{photo_url|video_url,text,seconds,position}], brand, music:true} -> {url, cover_url, seconds}
//   POST /store          raw bytes (Content-Type header) -> {url}      (owner photos/videos from WhatsApp)
//   POST /audio/pace     {url, tempo, tight_pauses} -> {url, seconds}  (narration pacing)
//   POST /library/list   -> {sfx:[names], music:[files]};  POST /library/upload?kind=sfx|music&name=x  raw mp3
//   GET  /media/<file>   public files (Instagram/Facebook fetch media from here)
//   GET  /health
// Only /media/* should be exposed to the internet; the rest stays on the internal network.
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { render, TEMPLATES, brandDefaults, FONT_CSS } = require('./templates');
// Designs that can be a reel scene (laid out for any height).
const DESIGNS = new Set(['call_screen', 'chat', 'stat', 'before_after', 'cta']);

const PORT = Number(process.env.PORT || 4100);
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(__dirname, 'data');
const MUSIC_DIR = process.env.MUSIC_DIR || path.join(MEDIA_DIR, 'music');
const SFX_DIR = process.env.SFX_DIR || path.join(MEDIA_DIR, 'sfx');
// Music made by the engine (ElevenLabs) goes here: MUSIC_DIR is your own folder and may be read-only.
const AI_MUSIC_DIR = process.env.AI_MUSIC_DIR || path.join(MEDIA_DIR, 'music-ai');
const PUBLIC_URL = (process.env.MEDIA_PUBLIC_URL || `http://localhost:${PORT}/media`).replace(/\/$/, '');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

let browserPromise = null;
function browser() {
  if (!browserPromise) {
    const { chromium } = require('playwright-core');
    browserPromise = chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--no-sandbox', '--font-render-hinting=none', '--disable-dev-shm-usage'],
    })
      .then((b) => { b.on('disconnected', () => { browserPromise = null; }); return b; })
      .catch((e) => { browserPromise = null; throw e; });
  }
  return browserPromise;
}

const newName = (ext) => `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
const publicUrl = (name) => `${PUBLIC_URL}/${name}`;

function run(cmd, args, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${String(stderr).split('\n').slice(-6).join(' ')}`));
      else resolve(stdout);
    });
  });
}

/** Render one template to an image file. Returns {file, overflow}. */
async function renderToFile({ template, data, photoUrl, brand, width, height, type = 'jpeg', file }) {
  let ctx;
  try {
    ctx = await (await browser()).newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  } catch (e) {
    // The browser crashed or was closed: start a fresh one and try once more.
    browserPromise = null;
    ctx = await (await browser()).newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  }
  try {
    const pg = await ctx.newPage();
    await pg.setContent(render({ template, data, photoUrl, brand, w: width, h: height }), { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await pg.evaluate(() => document.fonts.ready);
    await pg.evaluate(() => window.__fit && window.__fit());
    const overflow = await pg.evaluate(() => [...document.querySelectorAll('[data-overflow]')].length > 0);
    await pg.screenshot({ path: file, type, ...(type === 'jpeg' ? { quality: 90 } : { omitBackground: true }) });
    return { file, overflow };
  } finally {
    await ctx.close();
  }
}

async function renderImages({ slides, brand, width = 1080, height = 1350 }) {
  if (!Array.isArray(slides) || !slides.length) throw new Error('slides required');
  const out = [];
  for (const s of slides.slice(0, 10)) {
    const template = TEMPLATES.includes(s.template) ? s.template : 'photo_caption';
    const name = newName('jpg');
    const r = await renderToFile({ template, data: s.data || {}, photoUrl: s.photo_url, brand, width, height, file: path.join(MEDIA_DIR, name) });
    out.push({ url: publicUrl(name), overflow: r.overflow, template });
  }
  return { urls: out.map((o) => o.url), slides: out };
}

async function download(url, dir) {
  const local = url.startsWith(PUBLIC_URL) ? path.join(MEDIA_DIR, path.basename(new URL(url).pathname)) : null;
  if (local && fs.existsSync(local)) return local;
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`download failed ${res.status}: ${url}`);
  const ext = (path.extname(new URL(url).pathname) || '.bin').slice(0, 6);
  const file = path.join(dir, crypto.randomBytes(6).toString('hex') + ext);
  await fsp.writeFile(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

function musicFiles(dir) {
  try { return fs.readdirSync(dir).filter((f) => /\.(mp3|m4a|aac|wav)$/i.test(f)).map((f) => path.join(dir, f)); } catch { return []; }
}
/** A random track: your own music first; the AI track only when you have none. */
function pickMusic() {
  const own = musicFiles(MUSIC_DIR);
  const tracks = own.length ? own : musicFiles(AI_MUSIC_DIR);
  return tracks.length ? tracks[Math.floor(Math.random() * tracks.length)] : null;
}

async function probeSeconds(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(String(out).trim()) || 0;
}

async function hasAudio(file) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file]);
  return String(out).trim().length > 0;
}

const AUDIO = ['-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2'];

/**
 * A designed reel scene (call_screen, chat, stat, before_after) as a few frames that build up:
 * chat messages arrive one by one, the call timer ticks, the number counts up, "after" appears.
 * Returns [{data, secs}] that add up to `secs`.
 */
function designFrames(template, data, secs) {
  const one = [{ data, secs }];
  if (template === 'chat') {
    const n = String(data.body || '').split(/\s*\|\s*|\n/).filter((x) => x.trim()).slice(0, 5).length;
    if (n < 2) return one;
    const first = Math.min(0.9, secs / (n + 1)); const step = (secs - first) / n;
    return Array.from({ length: n }, (_, i) => ({ data: { ...data, step: i + 1 }, secs: i === 0 ? first + step : step }));
  }
  if (template === 'call_screen') {
    const m = /^(\d+):(\d{2})$/.exec(String(data.price || '').trim());
    const total = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
    if (!total || total > 9) return one;
    const tick = Math.min(0.35, (secs * 0.5) / total);
    const ticks = Array.from({ length: total }, (_, i) => ({ data: { ...data, timer: `0:0${i + 1}`, hide_bubble: true }, secs: tick }));
    return [...ticks, { data, secs: secs - tick * total }];
  }
  if (template === 'stat') {
    // Count up only a plain number of 10 or more with an optional short unit ("40 leads", "100%", "24x"):
    // never times, dates, money with separators or small numbers, which would show wrong values mid-way.
    const m = /^(\d+)(\s?[%x+]|\s?[A-Za-z]{1,12})?$/.exec(String(data.price || '').trim());
    if (!m || Number(m[1]) < 10) return one;
    const target = Number(m[1]); const k = Math.min(6, target);
    const vals = Array.from({ length: k }, (_, i) => Math.round((target * (i + 1)) / k));
    const tick = Math.min(0.12, (secs * 0.3) / k);
    return vals.map((v, i) => ({ data: { ...data, num: `${v}${m[2]}` }, secs: i === k - 1 ? secs - tick * (k - 1) : tick }));
  }
  if (template === 'before_after') return [{ data: { ...data, step: 1 }, secs: secs * 0.4 }, { data, secs: secs * 0.6 }];
  return one;
}

// ---------- Captions and sound effects ----------

/** Caption colours per scene: [text, keyword, shadow] to suit the scene's background. */
function captionTheme(sc, b) {
  const t = sc.design?.template;
  if (t === 'chat' || t === 'before_after') return [b.dark, b.primary, false];
  if (t === 'cta') return ['#FFFFFF', b.dark, false];
  if (t) return ['#FFFFFF', b.primary, false];
  return ['#FFFFFF', b.primary, true]; // photo / video: white with a shadow
}

/** Word groups shown together: up to 3 words (2 for Indian scripts), broken after punctuation. */
function captionChunks(words) {
  const indic = words.some((w) => /[\u0900-\u0DFF]/.test(w.text));
  const max = indic ? 2 : 3;
  const chunks = []; let cur = [];
  for (const w of words) { cur.push(w); if (/[.,!?;:]$/.test(w.text) || cur.length === max) { chunks.push(cur); cur = []; } }
  if (cur.length) chunks.push(cur);
  return chunks;
}

const capHtml = (chunk, shown, [col, kc, shadow], b) => `<!doctype html><html><head><meta charset="utf-8"><style>${FONT_CSS}
html,body{margin:0;width:1080px;height:1920px;background:transparent}
.c{position:absolute;top:120px;left:60px;right:60px;height:160px;display:flex;align-items:center;justify-content:center;gap:0 22px;flex-wrap:wrap;line-height:1.12;
font-family:'${b.font}','Plus Jakarta Sans','Noto Sans','Noto Sans Telugu','Noto Sans Devanagari','Noto Sans Tamil','Noto Sans Kannada','Noto Sans Malayalam',sans-serif,'Noto Color Emoji';font-weight:800;letter-spacing:-1px;text-align:center}
.w{font-size:66px;color:${col};${shadow ? 'text-shadow:0 3px 14px rgba(0,0,0,.75),0 1px 3px rgba(0,0,0,.9);' : ''}}
.k{font-size:88px;color:${kc}}.h{opacity:0}</style></head><body><div class="c">${chunk.map((w, i) => {
  const t = String(w.text).replace(/[.,!?;:]+$/, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<span class="w${w.key ? ' k' : ''}${i < shown ? '' : ' h'}">${t}</span>`; }).join('')}</div></body></html>`;

/**
 * "Kinetic" word groups: a small lead-in line that ends on one giant keyword ("it's the little
 * editing / DETAILS"). A group closes on a keyword, after punctuation, or at 4 words.
 */
function kineticChunks(words) {
  const chunks = []; let cur = [];
  const punct = (w) => /[.,!?;:]$/.test(w.text);
  words.forEach((w, i) => {
    cur.push(w);
    // at 4 words, keep going (up to 6) if the keyword is 1-2 words ahead in the same sentence
    const keyAhead = !punct(w) && [1, 2].some((d) => words[i + d]?.key && !words.slice(i + 1, i + d).some(punct));
    if (w.key || punct(w) || cur.length >= 6 || (cur.length >= 4 && !keyAhead)) { chunks.push(cur); cur = []; }
  });
  if (cur.length) chunks.push(cur);
  return chunks;
}

const capEsc = (s) => String(s).replace(/[.,!?;:]+$/, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/**
 * Two-tier caption: lead-in words (small) above the keyword (giant). `anim` animates the word that
 * just appeared: {blur, scale, op} for a keyword (blur-in pop), {op, rise} for a small word.
 */
const kineticHtml = (chunk, shown, [col, kc, shadow], b, anim = null) => {
  const keyIdx = chunk.findIndex((w) => w.key);
  const lead = keyIdx >= 0 ? chunk.slice(0, keyIdx) : chunk;
  const key = keyIdx >= 0 ? chunk[keyIdx] : null;
  const last = shown - 1;
  const sh = shadow ? 'text-shadow:0 3px 14px rgba(0,0,0,.75),0 1px 3px rgba(0,0,0,.9);' : '';
  const word = (w, i) => {
    const vis = i < shown;
    const a = vis && i === last && anim && !w.key ? `opacity:${anim.op};transform:translateY(${anim.rise || 0}px);display:inline-block;` : '';
    return `<span style="${vis ? '' : 'opacity:0;'}${a}">${capEsc(w.text)}</span>`;
  };
  const keyStyle = key && keyIdx < shown
    ? (keyIdx === last && anim ? `opacity:${anim.op};filter:blur(${anim.blur}px);transform:scale(${anim.scale});` : '')
    : 'opacity:0;';
  const big = key && [...capEsc(key.text)].length > 9 ? 104 : 136;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FONT_CSS}
html,body{margin:0;width:1080px;height:1920px;background:transparent}
.box{position:absolute;top:70px;left:50px;right:50px;height:225px;display:flex;flex-direction:column;align-items:center;justify-content:${key ? 'flex-end' : 'center'};
font-family:'${b.font}','Plus Jakarta Sans','Noto Sans','Noto Sans Telugu','Noto Sans Devanagari','Noto Sans Tamil','Noto Sans Kannada','Noto Sans Malayalam',sans-serif,'Noto Color Emoji';text-align:center}
.lead{font-size:${key ? 50 : 64}px;font-weight:${key ? 700 : 800};color:${col};letter-spacing:-.5px;line-height:1.1;display:flex;gap:0 16px;flex-wrap:wrap;justify-content:center;${sh}}
.key{font-size:${big}px;font-weight:800;color:${kc};letter-spacing:-4px;line-height:1.02;margin-top:4px;white-space:nowrap;transform-origin:50% 60%;${sh}${keyStyle}}
</style></head><body><div class="box">${lead.length ? `<div class="lead">${lead.map((w) => word(w, chunk.indexOf(w))).join('')}</div>` : ''}${key ? `<div class="key">${capEsc(key.text)}</div>` : ''}</div></body></html>`;
};

// Keyword pop: 6 frames (0.2 s) from blurred and large to sharp; small words fade up in 3 frames.
const KEY_ANIM = [{ blur: 22, scale: 1.35, op: 0.15 }, { blur: 14, scale: 1.2, op: 0.45 }, { blur: 8, scale: 1.1, op: 0.7 }, { blur: 4, scale: 1.04, op: 0.9 }, { blur: 1.5, scale: 1.01, op: 1 }];
const WORD_ANIM = [{ op: 0.25, rise: 14 }, { op: 0.65, rise: 6 }];

/**
 * A transparent caption track (.mov with alpha): words appear as they are spoken.
 * words: [{text, start, end, key}] on the reel's timeline; sceneAt(t) -> scene for colours.
 */
/**
 * "Smart" captions: keep the screen clean. On photo/video scenes the narration is captioned in full.
 * On designed scenes (which already carry their own headline), only a keyword is shown, and only
 * if that word is not already written on the design.
 */
const plainWord = (w) => String(w).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
function smartChunks(chunks, sceneAt) {
  const out = [];
  for (const ch of chunks) {
    const sc = sceneAt(ch[0].start) || {};
    if (!sc.design) { out.push(ch); continue; }
    const key = ch.find((w) => w.key);
    if (!key) continue;
    const d = sc.design.data || {};
    const onScreen = [sc.text, d.kicker, d.body, d.price, d.cta, d.headline].filter(Boolean).join(' ').split(/\s+/).map(plainWord);
    if (onScreen.includes(plainWord(key.text))) continue;
    out.push([key]);
  }
  return out;
}

async function renderCaptions({ words, length, brand, sceneAt, dir, style = 'kinetic', mode = 'smart' }) {
  const b = brandDefaults(brand);
  const ctx = await (await browser()).newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  try {
    const pg = await ctx.newPage();
    const blank = path.join(dir, 'cap-blank.png');
    await pg.setContent('<html><body style="margin:0;background:transparent"></body></html>');
    await pg.screenshot({ path: blank, omitBackground: true });
    const lines = []; let t = 0; let n = 0;
    const push = (file, until) => { if (until - t > 0.001) { lines.push(`file '${file}'`, `duration ${(until - t).toFixed(3)}`); t = until; } };
    const kinetic = style !== 'simple';
    const shot = async (html) => {
      const f = path.join(dir, `cap${n++}.png`);
      await pg.setContent(html, { waitUntil: 'load' });
      await pg.evaluate(() => document.fonts.ready);
      await pg.screenshot({ path: f, omitBackground: true });
      return f;
    };
    let chunks = kinetic ? kineticChunks(words) : captionChunks(words);
    if (mode === 'smart') chunks = smartChunks(chunks, sceneAt);
    for (let c = 0; c < chunks.length; c++) {
      const ch = chunks[c];
      const next = chunks[c + 1] ? chunks[c + 1][0].start : length;
      push(blank, Math.min(ch[0].start, length));
      for (let k = 1; k <= ch.length; k++) {
        const until = Math.min(length, k < ch.length ? ch[k].start : Math.min(next, ch[ch.length - 1].end + 0.7));
        const theme = captionTheme(sceneAt(ch[k - 1].start), b);
        if (!kinetic) { push(await shot(capHtml(ch, k, theme, b)), until); continue; }
        // the word that just appeared animates in, then holds
        for (const a of (ch[k - 1].key ? KEY_ANIM : WORD_ANIM)) {
          if (t + 1 / 30 >= until) break;
          push(await shot(kineticHtml(ch, k, theme, b, a)), t + 1 / 30);
        }
        push(await shot(kineticHtml(ch, k, theme, b)), until);
      }
    }
    push(blank, length); lines.push(`file '${blank}'`);
    const list = path.join(dir, 'captions.txt');
    await fsp.writeFile(list, lines.join('\n'));
    const out = path.join(dir, 'captions.mov');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=30,format=rgba', '-c:v', 'png', out]);
    return out;
  } finally {
    await ctx.close();
  }
}

// ---------- Camera moves and flashes ----------

/**
 * Zoom punches on keywords (the picture moves `zoom` closer for a beat; 0 = none), a black-and-white flash on
 * every third punch, and a short white flash on every other scene cut. Returns ffmpeg filters.
 */
function effectFilters({ words = [], starts = [], length, zoom = 0.025 }) {
  const keys = []; let lastAt = -9;
  for (const w of words) {
    if (!w.key || w.start < 0.6 || w.start - lastAt < 2.5 || w.start > length - 1) continue;
    keys.push(w.start); lastAt = w.start;
    if (keys.length >= 14) break;
  }
  const f = [];
  if (keys.length && zoom > 0) {
    const z = keys.map((a, i) => { const b = Math.min(a + 0.75, keys[i + 1] ?? a + 0.75); return `between(t,${a.toFixed(2)},${b.toFixed(2)})*min(1,(t-${a.toFixed(2)})/0.08)`; }).join('+');
    f.push(`scale=w='2*trunc(540*(1+${Math.min(0.1, zoom).toFixed(3)}*(${z})))':h=-2:eval=frame,crop=1080:1920`);
  }
  if (keys.length) {
    const bw = keys.filter((_, i) => i % 3 === 1).map((a) => `between(t,${a.toFixed(2)},${(a + 0.35).toFixed(2)})`);
    if (bw.length) f.push(`hue=s=0:enable='${bw.join('+')}'`);
  }
  const flashes = starts.slice(1).filter((_, i) => i % 2 === 1).map((c) => `between(t,${(c - 0.02).toFixed(2)},${(c + 0.06).toFixed(2)})`);
  if (flashes.length) f.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.8:t=fill:enable='${flashes.join('+')}'`);
  return f;
}

const IG_GLYPH = `<svg width="190" height="190" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#FEDA75"/><stop offset=".35" stop-color="#FA7E1E"/><stop offset=".6" stop-color="#D62976"/><stop offset=".8" stop-color="#962FBF"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs>
<rect x="8" y="8" width="84" height="84" rx="24" fill="none" stroke="url(#g)" stroke-width="9"/><circle cx="50" cy="50" r="19" fill="none" stroke="url(#g)" stroke-width="9"/><circle cx="73" cy="27" r="5.5" fill="url(#g)"/></svg>`;

/** Closing overlay: the frame darkens and the Instagram glyph with the handle appears. */
async function renderEndCard({ brand, dir }) {
  const b = brandDefaults(brand);
  if (!b.handle) return null;
  const ctx = await (await browser()).newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  try {
    const pg = await ctx.newPage();
    await pg.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${FONT_CSS}
html,body{margin:0;width:1080px;height:1920px;background:rgba(10,10,12,.66)}
.c{position:absolute;left:0;right:0;top:1180px;display:flex;flex-direction:column;align-items:center;gap:26px;
font-family:'${b.font}','Plus Jakarta Sans',sans-serif;color:#fff;font-weight:800;font-size:44px;letter-spacing:1px}</style></head>
<body><div class="c">${IG_GLYPH}<div>${b.handle.replace(/[&<>"]/g, '')}</div></div></body></html>`, { waitUntil: 'load' });
    await pg.evaluate(() => document.fonts.ready);
    const f = path.join(dir, 'endcard.png');
    await pg.screenshot({ path: f, omitBackground: true });
    return f;
  } finally {
    await ctx.close();
  }
}

const sfxFile = (name) => { const f = path.join(SFX_DIR, `${name}.mp3`); return fs.existsSync(f) ? f : null; };

/** Sound-effect cues for the scenes: whoosh on cuts, ring on calls, pop on messages/reveals. */
/**
 * Sound-effect cues, used sparingly: a whoosh on every other cut (with the white flash), the ring
 * on the first call screen only, and a soft pop for chat messages. Levels are set in the mix
 * (SFX_LUFS), well under the voice.
 */
function sfxCues(scenes, starts) {
  const cues = [];
  let rang = false;
  scenes.forEach((sc, i) => {
    const t0 = starts[i]; const secs = starts[i + 1] - t0;
    if (i > 0 && i % 2 === 0) cues.push(['whoosh', Math.max(0, t0 - 0.15)]);
    const tpl = sc.design?.template;
    if (tpl === 'call_screen' && !rang) { cues.push(['ring', t0 + 0.1]); rang = true; }
    if (tpl === 'chat') {
      let t = t0;
      designFrames(tpl, { ...sc.design.data }, secs).forEach((f) => { cues.push(['pop', t + 0.1]); t += f.secs; });
    }
  });
  return cues;
}

// Mix levels (integrated loudness, LUFS): the voice leads; music and effects sit well under it.
const VOICE_LUFS = -16;
const MUSIC_LUFS = -31;       // under narration (and ducked further while the voice speaks)
const MUSIC_ALONE_LUFS = -20; // reels without narration
const SFX_LUFS = { whoosh: -32, ring: -30, pop: -30 };
const loudCache = new Map();
/** Integrated loudness of a file (LUFS), measured once per file. */
async function loudnessOf(file) {
  if (loudCache.has(file)) return loudCache.get(file);
  let lufs = null;
  try {
    const out = await new Promise((resolve) => execFile('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], { timeout: 120000, maxBuffer: 5e6 }, (e, so, se) => resolve(String(se))));
    const m = /I:\s*(-?[\d.]+) LUFS/.exec(out.split('Summary:').pop() || '');
    lufs = m ? Number(m[1]) : null;
  } catch { lufs = null; }
  if (lufs != null && Number.isFinite(lufs) && lufs > -70) loudCache.set(file, lufs); else lufs = null;
  return lufs;
}
/** Linear gain that brings a file to a target loudness (falls back to `def`). */
async function gainTo(file, target, def) {
  const l = await loudnessOf(file);
  return l == null ? def : Math.min(4, Math.pow(10, (target - l) / 20));
}

/** Narration pacing: cut long pauses to a beat and/or change the tempo (pitch unchanged). */
async function paceFile(input, output, voice = {}) {
  const tempo = Math.min(1.25, Math.max(0.85, Number(voice.tempo) || 1));
  const filters = [
    voice.tight_pauses ? 'silenceremove=stop_periods=-1:stop_duration=0.2:stop_threshold=-35dB:stop_silence=0.12' : '',
    Math.abs(tempo - 1) > 0.01 ? `atempo=${tempo.toFixed(3)}` : '',
  ].filter(Boolean).join(',');
  if (!filters) return false;
  await run('ffmpeg', ['-y', '-i', input, '-af', filters, '-c:a', 'libmp3lame', '-b:a', '160k', '-ar', '44100', output]);
  return true;
}

/**
 * Vertical 1080x1920 reel: moving photos / video clips + text overlays + sound.
 * scenes: [{photo_url | video_url, text, seconds, position, start, keep_audio}]
 *   keep_audio: keep the clip's own sound (e.g. AI video with native audio: sizzle, pouring).
 * voiceover_url: optional narration (mp3); the reel is extended if the narration is longer.
 * Sound mix: narration on top, clip sound and music lowered underneath it.
 */
async function renderReel({ scenes, brand, music = true, voiceover_url: voiceUrl = null, voice = {}, captions = null, sfx = false, effects = null }) {
  if (!Array.isArray(scenes) || scenes.length < 2) throw new Error('a reel needs at least 2 scenes');
  const W = 1080; const H = 1920; const FPS = 30;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'reel-'));
  try {
    const clips = [];
    const starts = [];
    let total = 0;
    let clipSound = false;
    const list10 = scenes.slice(0, 16);
    for (const [i, sc] of list10.entries()) {
      const secs = Math.min(Math.max(Number(sc.seconds) || 3, 1.5), 12);
      starts.push(total);
      total += secs;
      const overlay = path.join(tmp, `ov${i}.png`);
      const last = i === list10.length - 1;
      const designed = Boolean(sc.design && DESIGNS.has(sc.design.template));
      if (!designed) await renderToFile({
        template: 'reel_text', type: 'png', width: W, height: H, brand, file: overlay,
        data: { headline: sc.text || '', position: sc.position || (i === 0 && !captions ? 'top' : 'bottom'), big: i === 0 && !captions, highlight: i === 0 || last, show_logo: last, footer: last ? (brand?.whatsapp ? `💬 WhatsApp ${brand.whatsapp}` : brand?.name || '') : '' },
      });
      const clip = path.join(tmp, `c${i}.mp4`);
      // Straight cuts between scenes (a dip to black on every scene reads as a slideshow):
      // only fade in at the very start and out at the very end.
      const fades = [i === 0 ? 'fade=t=in:st=0:d=0.2' : '', last ? `fade=t=out:st=${(secs - 0.4).toFixed(2)}:d=0.4` : ''].filter(Boolean);
      const fade = fades.length ? fades.join(',') : 'null';
      const silence = ['-f', 'lavfi', '-t', String(secs), '-i', 'anullsrc=r=44100:cl=stereo'];
      let args;
      if (designed) {
        // Designed scene: frames that build up, with a slow push-in. The design carries its own text,
        // logo and call to action, so no text overlay goes on top.
        const frames = designFrames(sc.design.template, { ...sc.design.data, headline: sc.text || sc.design.data?.headline || '' }, secs);
        const lines = [];
        for (const [k, f] of frames.entries()) {
          const img = path.join(tmp, `d${i}_${k}.jpg`);
          await renderToFile({ template: sc.design.template, data: f.data, brand, width: W, height: H, file: img });
          lines.push(`file '${img}'`, `duration ${f.secs.toFixed(3)}`);
        }
        lines.push(lines[lines.length - 2]);
        const seq = path.join(tmp, `d${i}.txt`);
        await fsp.writeFile(seq, lines.join('\n'));
        args = ['-y', '-f', 'concat', '-safe', '0', '-i', seq, ...silence, '-filter_complex',
          `[0:v]fps=${FPS},scale=w='${W}*(1+0.04*t/${secs})':h=-2:eval=frame,crop=${W}:${H},setsar=1,${fade},format=yuv420p[v]`,
          '-map', '[v]', '-map', '1:a', '-t', String(secs)];
      } else if (sc.video_url) {
        const v = await download(sc.video_url, tmp);
        const sound = Boolean(sc.keep_audio) && await hasAudio(v);
        clipSound = clipSound || sound;
        const audio = sound
          ? `;[0:a]aresample=44100,aformat=channel_layouts=stereo,apad,atrim=0:${secs},afade=t=out:st=${Math.max(secs - 0.3, 0).toFixed(2)}:d=0.3[a]`
          : '';
        args = ['-y', '-ss', String(sc.start || 0), '-t', String(secs), '-i', v, '-i', overlay, ...(sound ? [] : silence), '-filter_complex',
          `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1,tpad=stop_mode=clone:stop_duration=${secs}[bg];[bg][1:v]overlay=0:0,${fade},format=yuv420p[v]${audio}`,
          '-map', '[v]', '-map', sound ? '[a]' : '2:a', '-t', String(secs)];
      } else if (sc.photo_url) {
        const img = await download(sc.photo_url, tmp);
        const frames = Math.round(secs * FPS);
        const zoomIn = i % 2 === 0;
        const z = zoomIn ? `min(1+0.10*on/${frames},1.10)` : `max(1.10-0.10*on/${frames},1.0)`;
        args = ['-y', '-loop', '1', '-t', String(secs), '-i', img, '-i', overlay, ...silence, '-filter_complex',
          `[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1[bg];[bg][1:v]overlay=0:0,${fade},format=yuv420p[v]`,
          '-map', '[v]', '-map', '2:a', '-t', String(secs)];
      } else {
        const color = (brand?.primary || '#C8102E').replace('#', '0x');
        args = ['-y', '-f', 'lavfi', '-t', String(secs), '-i', `color=c=${color}:s=${W}x${H}:r=${FPS}`, '-i', overlay, ...silence, '-filter_complex',
          `[0:v][1:v]overlay=0:0,${fade},format=yuv420p[v]`, '-map', '[v]', '-map', '2:a', '-t', String(secs)];
      }
      await run('ffmpeg', [...args, '-r', String(FPS), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', ...AUDIO, clip]);
      clips.push(clip);
    }
    const list = path.join(tmp, 'list.txt');
    await fsp.writeFile(list, clips.map((c) => `file '${c}'`).join('\n'));
    const joined = path.join(tmp, 'joined.mp4');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);

    // Narration decides the length: hold the last frame if it runs longer than the pictures.
    let vo = voiceUrl ? await download(voiceUrl, tmp) : null;
    // Pacing: cut long pauses to a beat and speed up without changing pitch.
    if (vo) { const paced = path.join(tmp, 'vo-paced.mp3'); if (await paceFile(vo, paced, voice)) vo = paced; }
    const voSecs = vo ? await probeSeconds(vo) : 0;
    const length = Math.max(total, vo ? voSecs + 0.8 : 0);
    const hold = length - total;

    const track = music ? pickMusic() : null;
    const inputs = ['-i', joined];
    const mix = [];
    let n = 1;
    // Clip sound: full when alone, lowered under narration.
    mix.push(`[0:a]apad,atrim=0:${length.toFixed(2)},volume=${vo ? 0.35 : 1}[s]`);
    const labels = ['[s]'];
    let musicIdx = -1;
    if (track) {
      inputs.push('-stream_loop', '-1', '-i', track);
      musicIdx = n;
      n += 1;
    }
    if (vo) {
      // Steady narration level, then a copy that drives the music ducking.
      inputs.push('-i', vo);
      mix.push(`[${n}:a]aresample=44100,aformat=channel_layouts=stereo,loudnorm=I=${VOICE_LUFS}:TP=-1.5:LRA=7,aresample=44100,adelay=300|300,apad,atrim=0:${length.toFixed(2)},asplit=2[n][duck]`);
      labels.push('[n]');
      n += 1;
    }
    if (track) {
      const vol = vo ? await gainTo(track, MUSIC_LUFS, 0.06) : clipSound ? 0.3 : await gainTo(track, MUSIC_ALONE_LUFS, 0.5);
      const shaped = `[${musicIdx}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${length.toFixed(2)},afade=t=in:d=0.8,afade=t=out:st=${Math.max(length - 1.5, 0).toFixed(2)}:d=1.5,volume=${vol.toFixed(4)}`;
      // While the founder speaks, the music dips a further ~8 dB and comes back up in the pauses.
      mix.push(vo ? `${shaped}[mraw];[mraw][duck]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=450[m]` : `${shaped}[m]`);
      labels.push('[m]');
    } else if (vo) {
      mix.push('[duck]anullsink');
    }
    // Sound effects (if the library has them): whoosh on cuts, ring on calls, pop on messages.
    if (sfx) {
      const shown = list10.slice(0, starts.length);
      for (const [name, at] of sfxCues(shown, [...starts, length])) {
        const f = sfxFile(name);
        if (!f || at >= length - 0.2) continue;
        const ms = Math.round(at * 1000);
        const vol = await gainTo(f, SFX_LUFS[name] ?? -32, 0.2);
        inputs.push('-i', f);
        mix.push(`[${n}:a]aresample=44100,aformat=channel_layouts=stereo,volume=${vol.toFixed(4)},adelay=${ms}|${ms}[x${n}]`);
        labels.push(`[x${n}]`);
        n += 1;
      }
    }
    mix.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:normalize=0,alimiter=limit=0.95[a]`);
    // Captions: word-by-word text synced to the narration, over every scene.
    let capFile = null;
    if (captions?.words?.length) {
      const sceneAt = (t) => { let k = 0; while (k + 1 < starts.length && starts[k + 1] <= t) k += 1; return list10[k] || {}; };
      capFile = await renderCaptions({ words: captions.words, length, brand, sceneAt, dir: tmp, style: captions.style || 'kinetic', mode: captions.mode || 'smart' });
      inputs.push('-i', capFile);
    }
    // Closing overlay (darken + Instagram handle) over the last 1.8 s.
    const endAt = Math.max(0, length - 1.8);
    const endCard = effects?.end_card !== false && effects ? await renderEndCard({ brand, dir: tmp }) : null;
    const endIdx = endCard ? n + (capFile ? 1 : 0) : -1;
    if (endCard) inputs.push('-loop', '1', '-t', length.toFixed(2), '-i', endCard);
    const vf = [];
    let cur = '[0:v]';
    if (hold > 0.05) { vf.push(`${cur}tpad=stop_mode=clone:stop_duration=${hold.toFixed(2)}[vh]`); cur = '[vh]'; }
    // Zoom punches and flashes act on the picture only (captions and end card stay steady on top).
    const fx = effects && effects.moves !== false ? effectFilters({ words: captions?.words || [], starts, length, zoom: effects.zoom ?? 0.025 }) : [];
    if (fx.length) { vf.push(`${cur}${fx.join(',')}[vf]`); cur = '[vf]'; }
    if (capFile) { vf.push(`${cur}[${n}:v]overlay=0:0:format=auto[vc]`); cur = '[vc]'; }
    if (endCard) { vf.push(`[${endIdx}:v]format=rgba,fade=t=in:st=${endAt.toFixed(2)}:d=0.35:alpha=1[ec]`, `${cur}[ec]overlay=0:0:format=auto:enable='gte(t,${endAt.toFixed(2)})'[ve]`); cur = '[ve]'; }
    const video = vf.length
      ? ['-filter_complex', `${vf.join(';')};${cur}format=yuv420p[v];${mix.join(';')}`, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']
      : ['-filter_complex', mix.join(';'), '-map', '0:v', '-c:v', 'copy'];

    const name = newName('mp4');
    const outFile = path.join(MEDIA_DIR, name);
    await run('ffmpeg', ['-y', ...inputs, ...video, '-map', '[a]', '-t', length.toFixed(2), ...AUDIO, '-movflags', '+faststart', outFile]);
    const cover = newName('jpg');
    await run('ffmpeg', ['-y', '-ss', '0.8', '-i', outFile, '-frames:v', '1', '-q:v', '3', path.join(MEDIA_DIR, cover)]);
    // A few frames for the quality check (AI video can drift away from the real product).
    const frames = [];
    for (const f of [0.3, 0.55, 0.8]) {
      const fn = newName('jpg');
      await run('ffmpeg', ['-y', '-ss', (length * f).toFixed(2), '-i', outFile, '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', path.join(MEDIA_DIR, fn)]);
      frames.push(publicUrl(fn));
    }
    const size = (await fsp.stat(outFile)).size;
    return {
      url: publicUrl(name), cover_url: publicUrl(cover), frames, seconds: Number(length.toFixed(1)), bytes: size,
      music: Boolean(track), voiceover: Boolean(vo), clip_sound: clipSound,
    };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

const EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov' };
const TYPES = { ogg: 'audio/ogg', mp3: 'audio/mpeg', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp' };

/** Store uploaded bytes. Images are normalised to JPEG (Instagram only accepts JPEG). */
async function store(buf, contentType) {
  const ct = String(contentType || '').split(';')[0];
  const ext = EXT[ct];
  if (!ext) throw new Error(`unsupported type ${ct}`);
  if (ct.startsWith('image/')) {
    const tmp = path.join(os.tmpdir(), `${crypto.randomBytes(6).toString('hex')}.${ext}`);
    await fsp.writeFile(tmp, buf);
    const name = newName('jpg');
    await run('ffmpeg', ['-y', '-i', tmp, '-vf', "scale='min(1440,iw)':-2", '-q:v', '3', path.join(MEDIA_DIR, name)]);
    await fsp.rm(tmp, { force: true });
    return { url: publicUrl(name), kind: 'image' };
  }
  const name = newName(ext);
  await fsp.writeFile(path.join(MEDIA_DIR, name), buf);
  return { url: publicUrl(name), kind: ct.startsWith('audio/') ? 'audio' : 'video' };
}

function readBody(req, limit = 100 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Pace a narration and store it. -> {url, seconds} */
async function paceAudio({ url, tempo = 1, tight_pauses: tight = false }) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'pace-'));
  try {
    const src = await download(url, tmp);
    const name = newName('mp3');
    const out = path.join(MEDIA_DIR, name);
    if (!(await paceFile(src, out, { tempo, tight_pauses: tight }))) await fsp.copyFile(src, out);
    return { url: publicUrl(name), seconds: Number((await probeSeconds(out)).toFixed(3)) };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

/** An mp3 as a WhatsApp voice note: OGG/Opus mono (what WhatsApp plays as a voice message). */
async function voiceNote({ url }) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'vn-'));
  try {
    const src = await download(url, tmp);
    const name = newName('ogg');
    const out = path.join(MEDIA_DIR, name);
    await run('ffmpeg', ['-y', '-i', src, '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', out]);
    return { url: publicUrl(name), seconds: Number((await probeSeconds(out)).toFixed(2)) };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

/** Sound effects (SFX_DIR/<name>.mp3) and music tracks (MUSIC_DIR) for reels. */
function libraryList() {
  const ls = (dir, re) => { try { return fs.readdirSync(dir).filter((f) => re.test(f)); } catch { return []; } };
  return { sfx: ls(SFX_DIR, /\.mp3$/i).map((f) => f.replace(/\.mp3$/i, '')), music: [...musicFiles(MUSIC_DIR), ...musicFiles(AI_MUSIC_DIR)].map((f) => path.basename(f)) };
}
async function libraryUpload(kind, name, buf) {
  if (!['sfx', 'music'].includes(kind)) throw new Error('kind must be sfx or music');
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name || '')) throw new Error('bad name');
  if (buf.length < 1000) throw new Error('file too small');
  const dir = kind === 'sfx' ? SFX_DIR : AI_MUSIC_DIR;
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${name}.mp3`), buf);
  return libraryList();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  try {
    if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
      const name = path.basename(url.pathname);
      const file = path.join(MEDIA_DIR, name);
      if (!/^[\w.-]+$/.test(name) || !fs.existsSync(file)) return json(404, { error: 'not found' });
      const st = fs.statSync(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/health') return json(200, { ok: true, publicUrl: PUBLIC_URL });
    if (req.method === 'POST' && url.pathname === '/store') return json(200, await store(await readBody(req), req.headers['content-type']));
    if (req.method === 'POST' && url.pathname.startsWith('/render/')) {
      const body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');
      if (url.pathname === '/render/images') return json(200, await renderImages(body));
      if (url.pathname === '/render/reel') return json(200, await renderReel(body));
    }
    if (req.method === 'POST' && url.pathname === '/audio/pace') return json(200, await paceAudio(JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}')));
    if (req.method === 'POST' && url.pathname === '/audio/voice-note') return json(200, await voiceNote(JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}')));
    if (req.method === 'POST' && url.pathname === '/library/list') return json(200, libraryList());
    if (req.method === 'POST' && url.pathname === '/library/upload') return json(200, await libraryUpload(url.searchParams.get('kind'), url.searchParams.get('name'), await readBody(req, 30 * 1024 * 1024)));
    return json(404, { error: 'not found' });
  } catch (e) {
    return json(500, { error: e.message });
  }
});

if (require.main === module) {
  // Reels can take a few minutes on a small server: don't cut long requests.
  server.requestTimeout = 15 * 60e3;
  server.headersTimeout = 60e3;
  server.listen(PORT, '0.0.0.0', () => console.log(`GrowthPilot media service on :${PORT}, public ${PUBLIC_URL}`));
}

module.exports = { server, renderImages, renderReel, store, designFrames, paceAudio, voiceNote, libraryList, libraryUpload, captionChunks, kineticChunks, smartChunks, sfxCues, effectFilters, loudnessOf };

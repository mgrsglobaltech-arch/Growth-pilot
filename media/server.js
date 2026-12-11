'use strict';
// GrowthPilot media service.
//   POST /render/images  {slides:[{template,data,photo_url}], brand, width, height} -> {urls:[...]}
//   POST /render/reel    {scenes:[{photo_url|video_url,text,seconds,position}], brand, music:true} -> {url, cover_url, seconds}
//   POST /store          raw bytes (Content-Type header) -> {url}      (owner photos/videos from WhatsApp)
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
const { render, TEMPLATES } = require('./templates');

const PORT = Number(process.env.PORT || 4100);
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(__dirname, 'data');
const MUSIC_DIR = process.env.MUSIC_DIR || path.join(MEDIA_DIR, 'music');
const PUBLIC_URL = (process.env.MEDIA_PUBLIC_URL || `http://localhost:${PORT}/media`).replace(/\/$/, '');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

let browserPromise = null;
function browser() {
  if (!browserPromise) {
    const { chromium } = require('playwright');
    browserPromise = chromium.launch({ args: ['--no-sandbox', '--font-render-hinting=none'] })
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

function pickMusic() {
  try {
    const tracks = fs.readdirSync(MUSIC_DIR).filter((f) => /\.(mp3|m4a|aac|wav)$/i.test(f));
    return tracks.length ? path.join(MUSIC_DIR, tracks[Math.floor(Math.random() * tracks.length)]) : null;
  } catch {
    return null;
  }
}

/** Vertical 1080x1920 reel: moving photos/clips + text overlays + fades + music. */
async function renderReel({ scenes, brand, music = true }) {
  if (!Array.isArray(scenes) || scenes.length < 2) throw new Error('a reel needs at least 2 scenes');
  const W = 1080; const H = 1920; const FPS = 30;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'reel-'));
  try {
    const clips = [];
    let total = 0;
    for (const [i, sc] of scenes.slice(0, 10).entries()) {
      const secs = Math.min(Math.max(Number(sc.seconds) || 3, 1.5), 8);
      total += secs;
      const overlay = path.join(tmp, `ov${i}.png`);
      const last = i === scenes.length - 1;
      await renderToFile({
        template: 'reel_text', type: 'png', width: W, height: H, brand, file: overlay,
        data: { headline: sc.text || '', position: sc.position || (i === 0 ? 'top' : 'bottom'), big: i === 0, highlight: i === 0 || last, show_logo: last, footer: last ? (brand?.whatsapp ? `💬 WhatsApp ${brand.whatsapp}` : brand?.name || '') : '' },
      });
      const clip = path.join(tmp, `c${i}.mp4`);
      const fade = `fade=t=in:st=0:d=0.25,fade=t=out:st=${(secs - 0.25).toFixed(2)}:d=0.25`;
      let args;
      if (sc.video_url) {
        const v = await download(sc.video_url, tmp);
        args = ['-y', '-ss', String(sc.start || 0), '-t', String(secs), '-i', v, '-i', overlay, '-filter_complex',
          `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1[bg];[bg][1:v]overlay=0:0,${fade},format=yuv420p[v]`,
          '-map', '[v]', '-an', '-t', String(secs)];
      } else if (sc.photo_url) {
        const img = await download(sc.photo_url, tmp);
        const frames = Math.round(secs * FPS);
        const zoomIn = i % 2 === 0;
        const z = zoomIn ? `min(1+0.10*on/${frames},1.10)` : `max(1.10-0.10*on/${frames},1.0)`;
        args = ['-y', '-loop', '1', '-t', String(secs), '-i', img, '-i', overlay, '-filter_complex',
          `[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1[bg];[bg][1:v]overlay=0:0,${fade},format=yuv420p[v]`,
          '-map', '[v]', '-an', '-t', String(secs)];
      } else {
        const color = (brand?.primary || '#C8102E').replace('#', '0x');
        args = ['-y', '-f', 'lavfi', '-t', String(secs), '-i', `color=c=${color}:s=${W}x${H}:r=${FPS}`, '-i', overlay, '-filter_complex',
          `[0:v][1:v]overlay=0:0,${fade},format=yuv420p[v]`, '-map', '[v]', '-an', '-t', String(secs)];
      }
      await run('ffmpeg', [...args, '-r', String(FPS), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', clip]);
      clips.push(clip);
    }
    const list = path.join(tmp, 'list.txt');
    await fsp.writeFile(list, clips.map((c) => `file '${c}'`).join('\n'));
    const silent = path.join(tmp, 'joined.mp4');
    await run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', silent]);

    const name = newName('mp4');
    const outFile = path.join(MEDIA_DIR, name);
    const track = music ? pickMusic() : null;
    const audioIn = track ? ['-stream_loop', '-1', '-i', track] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo'];
    await run('ffmpeg', ['-y', '-i', silent, ...audioIn, '-filter_complex', `[1:a]afade=t=in:d=0.5,afade=t=out:st=${Math.max(total - 1, 0).toFixed(2)}:d=1,volume=0.8[a]`,
      '-map', '0:v', '-map', '[a]', '-t', total.toFixed(2), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outFile]);
    const cover = newName('jpg');
    await run('ffmpeg', ['-y', '-ss', '0.8', '-i', outFile, '-frames:v', '1', '-q:v', '3', path.join(MEDIA_DIR, cover)]);
    const size = (await fsp.stat(outFile)).size;
    return { url: publicUrl(name), cover_url: publicUrl(cover), seconds: Number(total.toFixed(1)), bytes: size, music: Boolean(track) };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov' };
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp' };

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
  return { url: publicUrl(name), kind: 'video' };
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

module.exports = { server, renderImages, renderReel, store };

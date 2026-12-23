'use strict';
// HTML/CSS design templates rendered to JPEG by headless Chromium.
// Every template is brand-aware (colours, font, logo) and auto-shrinks text to fit.

const fs = require('fs');
const path = require('path');

// Bundled brand fonts (fonts/fonts.css), with each font file inlined so designs never depend on
// what is installed on the server. A brand's "font" can name any family declared there.
const FONT_CSS = (() => {
  const dir = path.join(__dirname, 'fonts');
  try {
    return fs.readFileSync(path.join(dir, 'fonts.css'), 'utf8').replace(/url\(([^)]+\.woff2)\)/g, (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(dir, f)).toString('base64')})`);
  } catch {
    return '';
  }
})();

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const TEMPLATES = ['photo', 'photo_caption', 'offer', 'tip', 'quote', 'festival', 'testimonial', 'cover', 'list', 'cta', 'reel_text', 'call_screen', 'chat', 'stat', 'before_after'];

function brandDefaults(b = {}) {
  return {
    name: b.name || '',
    primary: b.primary || '#C8102E',
    secondary: b.secondary || '#FFB400',
    dark: b.dark || '#1B1B1B',
    light: b.light || '#FFF8EE',
    font: b.font || 'Inter',
    logo_url: b.logo_url || '',
    // Logo version for dark or coloured backgrounds (e.g. a white wordmark).
    logo_on_dark_url: b.logo_on_dark_url || '',
    // Logo for brand-colour backgrounds (e.g. all white), where a brand-coloured mark would vanish.
    logo_on_brand_url: b.logo_on_brand_url || '',
    whatsapp: b.whatsapp || '',
    handle: b.handle || '',
  };
}

// Shrinks font-size of every .fit element until it no longer overflows its box.
const FIT_SCRIPT = `
<script>
  window.__fit = () => {
    for (const el of document.querySelectorAll('.fit')) {
      let size = parseFloat(getComputedStyle(el).fontSize);
      const min = parseFloat(el.dataset.min || 18);
      // Tall glyphs (descenders, accents) poke out of tight line-heights; allow a little slack.
      const over = () => el.scrollHeight > el.clientHeight + size * 0.35 || el.scrollWidth > el.clientWidth + 2;
      while (over() && size > min) {
        size -= 2; el.style.fontSize = size + 'px';
      }
      if (over()) el.dataset.overflow = '1';
    }
    window.__fitDone = true;
  };
</script>`;

// stage: the design is laid out for 1080x1350; on taller canvases (reels, 1080x1920) it is centred
// and the background fills the rest, which also keeps it clear of the app's top and bottom bars.
function page({ w, h, brand, body, css, transparent = false, stage = false }) {
  const b = brand;
  if (stage && h > 1350) body = `<div style="position:absolute;left:0;right:0;top:${Math.round((h - 1350) / 2)}px;height:1350px">${body}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8">${FIT_SCRIPT}<style>${FONT_CSS}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${w}px; height: ${h}px; overflow: hidden; background: ${transparent ? 'transparent' : b.light}; }
  body { font-family: '${b.font}', 'Inter', 'Noto Sans', 'DejaVu Sans', 'Noto Sans Telugu', 'Noto Sans Devanagari', 'Noto Sans Tamil', 'Noto Sans Kannada', 'Noto Sans Malayalam', 'Noto Sans Bengali', 'Noto Sans Arabic', sans-serif, 'Noto Color Emoji'; color: ${b.dark}; }
  .bg { position: absolute; inset: 0; background-size: cover; background-position: center; }
  .shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0) 35%, rgba(0,0,0,.78) 100%); }
  .logo { position: absolute; top: 48px; right: 48px; height: 96px; max-width: 280px; object-fit: contain; }
  .brandtag { position: absolute; top: 56px; left: 56px; font-weight: 700; font-size: 30px; letter-spacing: 2px; text-transform: uppercase; }
  .fit { overflow: hidden; }
  .footer { position: absolute; left: 0; right: 0; bottom: 0; height: 110px; display: flex; align-items: center; justify-content: space-between; padding: 0 56px; font-size: 32px; font-weight: 600; }
  ${css}
  </style></head><body>${body}</body></html>`;
}

const logo = (b) => (b.logo_url ? `<img class="logo" src="${esc(b.logo_url)}">` : '');
const photo = (url) => (url ? `<div class="bg" style="background-image:url('${esc(url)}')"></div>` : '');
// Brand mark for any background: the logo for that background, else a text wordmark (never an empty gap).
const mark = (b, onDark, h = 64) => {
  const url = onDark === 'brand' ? (b.logo_on_brand_url || b.logo_on_dark_url || '') : onDark ? (b.logo_on_dark_url || '') : b.logo_url;
  if (url) return `<img src="${esc(url)}" style="height:${h}px;width:auto;display:block">`;
  return `<span style="font-weight:900;font-size:${Math.round(h * 0.7)}px;letter-spacing:-1px;color:${onDark ? '#fff' : b.dark}">${esc(b.name)}<span style="color:${b.primary}">◆</span></span>`;
};
// "a | b | c" or one per line -> ['a','b','c'] (text is already escaped).
const parts = (s) => String(s || '').split(/\s*\|\s*|\n/).map((x) => x.trim()).filter(Boolean);
// First letter of the first two words, by grapheme, so Indian scripts keep whole letters (ప్రియ రెడ్డి -> ప్రిరె).
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const initials = (s) => String(s || 'New lead').replace(/&[a-z]+;/g, '').split(/\s+/).filter(Boolean).slice(0, 2)
  .map((w) => (GRAPHEMES.segment(w)[Symbol.iterator]().next().value?.segment || '').toUpperCase()).join('');
const PHONE_CSS = `
  .phone { position:absolute; background:#0E0F12; border:12px solid #23252B; border-radius:70px; box-shadow:0 40px 90px rgba(0,0,0,.45); overflow:hidden; }
  .phone .notch { position:absolute; top:18px; left:50%; transform:translateX(-50%); width:150px; height:38px; background:#000; border-radius:20px; z-index:2; }`;

const waLine = (b) => (b.whatsapp ? `💬 WhatsApp ${esc(b.whatsapp)}` : esc(b.handle || b.name));

function render({ template, data = {}, photoUrl, brand: rawBrand, w = 1080, h = 1350 }) {
  const b = brandDefaults(rawBrand);
  // Missing fields read as '' (never the word "undefined" on a design).
  const d = new Proxy(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'string' || typeof v === 'number' ? esc(v) : v])), { get: (o, k) => o[k] ?? '' });
  const hasPhoto = Boolean(photoUrl);
  switch (template) {
    case 'offer':
      return page({ w, h, brand: b, css: `
        .panel { position:absolute; left:0; right:0; bottom:110px; padding:56px; color:#fff; }
        .kicker { font-size:34px; font-weight:700; color:${b.secondary}; text-transform:uppercase; letter-spacing:2px; margin-bottom:16px; }
        .head { font-size:92px; font-weight:800; line-height:1.05; max-height:300px; }
        .sub { font-size:40px; margin-top:20px; max-height:130px; opacity:.95; }
        .badge { position:absolute; top:200px; left:56px; background:${b.secondary}; color:${b.dark}; border-radius:28px; padding:26px 40px; font-size:78px; font-weight:900; transform:rotate(-4deg); box-shadow:0 12px 30px rgba(0,0,0,.35); max-width:80%; }
        .footer { background:${b.primary}; color:#fff; }`,
      body: `${photo(photoUrl)}<div class="shade" style="${hasPhoto ? '' : `background:${b.primary}`}"></div>${logo(b)}
        ${d.price ? `<div class="badge">${d.price}</div>` : ''}
        <div class="panel"><div class="kicker">${d.kicker || 'Special offer'}</div><div class="head fit">${d.headline}</div><div class="sub fit">${d.body}</div></div>
        <div class="footer"><span>${d.cta || 'Message us to order'}</span><span>${waLine(b)}</span></div>` });

    case 'tip':
    case 'quote':
      return page({ w, h, brand: b, css: `
        body { background:${template === 'tip' ? b.light : b.primary}; color:${template === 'tip' ? b.dark : '#fff'}; }
        .mark { position:absolute; top:150px; left:80px; font-size:220px; line-height:1; color:${b.secondary}; font-weight:900; }
        .head { position:absolute; top:330px; left:80px; right:80px; height:600px; font-size:84px; font-weight:800; line-height:1.15; }
        .sub { position:absolute; top:960px; left:80px; right:80px; height:160px; font-size:40px; opacity:.85; }
        .footer { color:${template === 'tip' ? b.primary : '#fff'}; border-top:4px solid ${b.secondary}; }`,
      body: `<div class="brandtag" style="color:${template === 'tip' ? b.primary : b.secondary}">${d.kicker || (template === 'tip' ? 'Tip' : esc(b.name))}</div>${logo(b)}
        <div class="mark">${template === 'tip' ? '💡' : '“'}</div><div class="head fit">${d.headline}</div><div class="sub fit">${d.body}</div>
        <div class="footer"><span>${d.cta || esc(b.name)}</span><span>${waLine(b)}</span></div>` });

    case 'festival':
      return page({ w, h, brand: b, css: `
        body { background: radial-gradient(circle at 50% 30%, ${b.secondary} 0%, ${b.primary} 70%); color:#fff; text-align:center; }
        .ph { position:absolute; top:120px; left:50%; transform:translateX(-50%); width:620px; height:620px; border-radius:50%; background-size:cover; background-position:center; border:14px solid #fff; box-shadow:0 20px 60px rgba(0,0,0,.3); }
        .head { position:absolute; top:${hasPhoto ? 790 : 330}px; left:70px; right:70px; height:${hasPhoto ? 230 : 420}px; font-size:${hasPhoto ? 96 : 120}px; font-weight:900; line-height:1.05; text-shadow:0 4px 18px rgba(0,0,0,.25); }
        .sub { position:absolute; top:${hasPhoto ? 1030 : 790}px; left:90px; right:90px; height:150px; font-size:42px; }
        .footer { justify-content:center; }`,
      body: `${hasPhoto ? `<div class="ph" style="background-image:url('${esc(photoUrl)}')"></div>` : ''}${logo(b)}
        <div class="head fit">${d.headline}</div><div class="sub fit">${d.body}</div><div class="footer">— ${esc(b.name)} —</div>` });

    case 'testimonial':
      return page({ w, h, brand: b, css: `
        body { background:${b.light}; }
        .card { position:absolute; top:220px; left:70px; right:70px; bottom:200px; background:#fff; border-radius:40px; box-shadow:0 20px 60px rgba(0,0,0,.12); padding:70px; }
        .stars { font-size:64px; color:${b.secondary}; letter-spacing:8px; }
        .head { margin-top:30px; height:560px; font-size:64px; font-weight:700; line-height:1.25; }
        .name { margin-top:30px; font-size:40px; color:${b.primary}; font-weight:700; }
        .footer { color:${b.primary}; }`,
      body: `<div class="brandtag" style="color:${b.primary}">${d.kicker || 'What customers say'}</div>${logo(b)}
        <div class="card"><div class="stars">★★★★★</div><div class="head fit">“${d.headline}”</div><div class="name">${d.body ? `— ${d.body}` : ''}</div></div>
        <div class="footer"><span>${d.cta || 'Join them today'}</span><span>${waLine(b)}</span></div>` });

    case 'cover':
      return page({ w, h, brand: b, css: `
        .panel { position:absolute; left:56px; right:56px; bottom:180px; color:#fff; }
        .head { font-size:110px; font-weight:900; line-height:1.02; height:520px; display:flex; align-items:flex-end; }
        .sub { margin-top:24px; font-size:44px; height:120px; color:${b.secondary}; font-weight:700; }
        .swipe { position:absolute; right:56px; bottom:60px; color:#fff; font-size:36px; font-weight:700; }
        .shade { background: linear-gradient(180deg, rgba(0,0,0,.05) 20%, rgba(0,0,0,.85) 100%); }`,
      body: `${photo(photoUrl)}<div class="shade" style="${hasPhoto ? '' : `background:${b.primary}`}"></div>${logo(b)}
        <div class="panel"><div class="head fit"><span>${d.headline}</span></div><div class="sub fit">${d.body}</div></div><div class="swipe">Swipe ➜</div>` });

    case 'list':
      return page({ w, h, brand: b, css: `
        body { background:${b.light}; }
        .ph { position:absolute; top:0; left:0; right:0; height:560px; background-size:cover; background-position:center; }
        .num { position:absolute; top:${hasPhoto ? 480 : 150}px; left:70px; width:160px; height:160px; border-radius:50%; background:${b.primary}; color:#fff; font-size:84px; font-weight:900; display:flex; align-items:center; justify-content:center; border:8px solid ${b.light}; }
        .head { position:absolute; top:${hasPhoto ? 670 : 350}px; left:70px; right:70px; height:${hasPhoto ? 200 : 330}px; font-size:72px; font-weight:800; line-height:1.1; }
        .sub { position:absolute; top:${hasPhoto ? 880 : 700}px; left:70px; right:70px; height:${hasPhoto ? 300 : 440}px; font-size:42px; line-height:1.35; }
        .footer { color:${b.primary}; font-size:28px; }`,
      body: `${hasPhoto ? `<div class="ph" style="background-image:url('${esc(photoUrl)}')"></div>` : ''}
        <div class="num">${d.index || '•'}</div><div class="head fit">${d.headline}</div><div class="sub fit">${d.body}</div>
        <div class="footer"><span>${esc(b.name)}</span><span>${d.index && d.total ? `${d.index}/${d.total}` : ''}</span></div>` });

    case 'cta':
      return page({ w, h, brand: b, stage: true, css: `
        body { background:${b.primary}; color:#fff; text-align:center; }
        .logo { position:static; display:block; margin:150px auto 0; height:180px; max-width:480px; }
        .head { margin:70px 80px 0; height:380px; font-size:96px; font-weight:900; line-height:1.08; }
        .btn { margin:40px auto 0; display:inline-block; background:${b.secondary}; color:${b.dark}; border-radius:80px; padding:34px 70px; font-size:52px; font-weight:800; }
        .sub { margin:50px 90px 0; height:120px; font-size:40px; opacity:.9; }`,
      body: `<div style="display:flex;justify-content:center;margin-top:150px">${mark(b, 'brand', 120)}</div>
        <div class="head fit">${d.headline || 'Ready to order?'}</div><div class="btn">${d.cta || waLine(b)}</div><div class="sub fit">${d.body}</div>` });

    case 'reel_text':
      // Transparent overlay laid over a moving photo/video in reels (1080x1920).
      return page({ w, h, brand: b, transparent: true, css: `
        .box { position:absolute; left:70px; right:70px; ${d.position === 'top' ? 'top:260px' : 'bottom:420px'}; height:520px; display:flex; align-items:${d.position === 'top' ? 'flex-start' : 'flex-end'}; }
        .head { width:100%; max-height:520px; font-size:${d.big ? 110 : 84}px; font-weight:900; line-height:1.1; color:#fff; text-shadow:0 4px 24px rgba(0,0,0,.65), 0 2px 4px rgba(0,0,0,.8); }
        .head span { background:${d.highlight ? b.primary : 'transparent'}; box-decoration-break:clone; -webkit-box-decoration-break:clone; padding:${d.highlight ? '4px 18px' : '0'}; border-radius:14px; }
        .tag { position:absolute; bottom:200px; left:0; right:0; text-align:center; color:#fff; font-size:40px; font-weight:700; text-shadow:0 2px 12px rgba(0,0,0,.8); }
        .logo { top:120px; }`,
      body: `${d.show_logo ? logo(b) : ''}<div class="box"><div class="head fit" data-min="40"><span>${d.headline}</span></div></div>${d.footer ? `<div class="tag">${d.footer}</div>` : ''}` });

    case 'call_screen': {
      // Incoming AI call on a phone: kicker = caller name, price = time to call (e.g. "0:04"), body = what the agent says.
      const caller = d.kicker || 'New lead';
      return page({ w, h, brand: b, stage: true, css: `${PHONE_CSS}
        body { background: radial-gradient(circle at 70% 75%, ${b.primary}55 0%, ${b.dark} 55%); color:#fff; }
        .top { position:absolute; top:64px; left:72px; right:72px; display:flex; justify-content:space-between; align-items:center; }
        .chip { font-size:28px; font-weight:700; color:#fff; border:2px solid ${b.primary}; border-radius:40px; padding:10px 24px; }
        .head { position:absolute; top:170px; left:72px; right:72px; height:240px; font-size:72px; font-weight:900; line-height:1.05; letter-spacing:-1.5px; }
        .phone { left:290px; top:450px; width:500px; height:780px; }
        .scr { position:absolute; inset:0; background:linear-gradient(180deg,#1c1f26,#0d0e11); text-align:center; padding-top:80px; }
        .lbl { font-size:24px; color:#9aa0aa; letter-spacing:1px; }
        .av { margin:34px auto 22px; width:150px; height:150px; border-radius:50%; background:${b.primary}; display:flex; align-items:center; justify-content:center; font-size:62px; font-weight:800; }
        .nm { font-size:46px; font-weight:800; }
        .via { font-size:24px; color:#9aa0aa; margin-top:10px; }
        .btns { position:absolute; bottom:40px; left:0; right:0; display:flex; justify-content:space-around; }
        .btn { width:110px; height:110px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:50px; }
        .timer { position:absolute; left:72px; top:600px; width:240px; background:#fff; color:${b.dark}; border-radius:28px; padding:26px; box-shadow:0 20px 50px rgba(0,0,0,.35); }
        .timer b { display:block; font-size:72px; line-height:1; color:${b.primary}; font-weight:900; }
        .timer span { font-size:24px; font-weight:600; }
        .bub { position:absolute; right:56px; top:870px; width:420px; height:190px; background:#fff; color:${b.dark}; border-radius:30px 30px 6px 30px; padding:24px 28px; font-size:29px; line-height:1.28; font-weight:500; box-shadow:0 20px 50px rgba(0,0,0,.35); }
        .bub small { display:block; font-size:22px; font-weight:700; color:${b.primary}; margin-bottom:8px; letter-spacing:1px; }
        .cta { position:absolute; left:72px; bottom:38px; font-size:32px; font-weight:800; color:#fff; background:${b.primary}; border-radius:40px; padding:18px 34px; }`,
      body: `<div class="top">${mark(b, true, 70)}<span class="chip">AI voice agent</span></div>
        <div class="head fit">${d.headline}</div>
        <div class="phone"><div class="notch"></div><div class="scr">
          <div class="lbl">AI AGENT CALLING…</div><div class="av">${initials(caller)}</div>
          <div class="nm">${caller}</div><div class="via">New lead · Meta form</div>
          <div class="btns"><div class="btn" style="background:#E5484D">✕</div><div class="btn" style="background:#30A46C">✆</div></div>
        </div></div>
        ${d.price ? `<div class="timer"><b>${d.timer || d.price}</b><span>after the form was filled</span></div>` : ''}
        ${d.body && !data.hide_bubble ? `<div class="bub fit" data-min="22"><small>AI AGENT</small>“${d.body}”</div>` : ''}
        ${d.cta ? `<div class="cta">${d.cta}</div>` : ''}` });
    }

    case 'chat': {
      // WhatsApp-style chat: body = messages separated by "|", starting with the customer, then alternating.
      // step (reels): how many messages are shown so far, so the chat can build up message by message.
      const msgs = parts(d.body).slice(0, 5).slice(0, Number(data.step) > 0 ? Number(data.step) : 5);
      return page({ w, h, brand: b, stage: true, css: `
        body { background:${b.light}; }
        .top { position:absolute; top:64px; left:72px; right:72px; display:flex; justify-content:space-between; align-items:center; }
        .kick { font-size:28px; font-weight:800; color:${b.primary}; letter-spacing:2px; text-transform:uppercase; }
        .head { position:absolute; top:170px; left:72px; right:72px; height:230px; font-size:76px; font-weight:900; line-height:1.05; letter-spacing:-1.5px; color:${b.dark}; }
        .card { position:absolute; left:72px; right:72px; top:430px; border-radius:40px; overflow:hidden; background:#EFE7DE; box-shadow:0 30px 70px rgba(0,0,0,.18); }
        .bar { height:110px; background:#008069; color:#fff; display:flex; align-items:center; gap:22px; padding:0 34px; }
        .bar .av { width:66px; height:66px; border-radius:50%; background:#fff; display:flex; align-items:center; justify-content:center; overflow:hidden; padding:8px; }
        .bar b { font-size:32px; display:block; } .bar span { font-size:22px; opacity:.85; }
        .msgs { padding:30px 34px; display:flex; flex-direction:column; gap:20px; max-height:660px; }
        .m { max-width:78%; padding:18px 24px 30px; border-radius:22px; font-size:31px; line-height:1.3; position:relative; color:#111B21; box-shadow:0 2px 2px rgba(0,0,0,.08); }
        .m i { position:absolute; right:16px; bottom:6px; font-size:18px; font-style:normal; color:#667781; }
        .in { align-self:flex-start; background:#fff; border-top-left-radius:6px; }
        .out { align-self:flex-end; background:#D9FDD3; border-top-right-radius:6px; }
        .footer { color:${b.dark}; font-size:30px; }`,
      body: `<div class="top"><span class="kick">${d.kicker || 'Real conversation'}</span>${mark(b, false, 64)}</div>
        <div class="head fit">${d.headline}</div>
        <div class="card"><div class="bar"><div class="av">${mark(b, false, 30)}</div><div><b>${esc(b.name)}</b><span>online · replies instantly</span></div></div>
          <div class="msgs fit" data-min="20">${msgs.map((m, i) => `<div class="m ${i % 2 ? 'out' : 'in'}">${m}<i>10:0${i + 2}${i % 2 ? ' ✓✓' : ''}</i></div>`).join('')}</div></div>
        <div class="footer"><span>${d.cta || ''}</span><span style="color:${b.primary}">${esc(b.handle || '')}</span></div>` });
    }

    case 'stat':
      // One big number: price = the number ("4 sec"), kicker = what it measures, headline = why it matters, body = source.
      return page({ w, h, brand: b, stage: true, css: `
        body { background:${b.dark}; color:#fff; overflow:hidden; }
        .dia { position:absolute; width:900px; height:900px; right:-420px; bottom:-380px; background:${b.primary}; opacity:.14; transform:rotate(45deg); border-radius:60px; }
        .top { position:absolute; top:64px; left:72px; right:72px; display:flex; justify-content:space-between; align-items:center; }
        .kick { position:absolute; top:250px; left:72px; right:72px; font-size:40px; font-weight:800; text-transform:uppercase; letter-spacing:2px; color:${b.primary}; }
        .num { position:absolute; top:310px; left:60px; right:60px; height:340px; font-size:300px; font-weight:900; line-height:1.1; letter-spacing:-10px; color:${b.primary}; white-space:nowrap; }
        .rule { position:absolute; top:700px; left:72px; width:160px; height:12px; background:#fff; }
        .head { position:absolute; top:760px; left:72px; right:72px; height:300px; font-size:68px; font-weight:800; line-height:1.12; }
        .sub { position:absolute; top:1090px; left:72px; right:72px; height:80px; font-size:28px; font-weight:600; opacity:.8; }
        .footer { font-size:30px; font-weight:800; }`,
      body: `<div class="dia"></div><div class="top">${mark(b, true, 64)}</div>
        <div class="kick">${d.kicker}</div><div class="num fit" data-min="120">${d.num || d.price || d.headline}</div><div class="rule"></div>
        <div class="head fit">${d.price ? d.headline : ''}</div><div class="sub fit">${d.body}</div>
        <div class="footer"><span>${d.cta || ''}</span><span>${esc(b.handle || '')}</span></div>` });

    case 'before_after': {
      // body = "before item; before item | after item; after item"; kicker = "Before label | After label".
      const [l = '', r = ''] = parts(d.body);
      const [lt = 'Without', rt = `With ${esc(b.name)}`] = parts(d.kicker);
      const [ln = '', rn = ''] = parts(d.price);
      const items = (s) => s.split(/(?<!&[a-z]{2,6}|&#\d{1,5});\s*/).filter(Boolean).slice(0, 4);
      return page({ w, h, brand: b, stage: true, css: `
        body { background:${b.light}; color:${b.dark}; }
        .top { position:absolute; top:64px; left:72px; right:72px; display:flex; justify-content:space-between; align-items:center; }
        .head { position:absolute; top:160px; left:72px; right:72px; height:220px; font-size:76px; font-weight:900; line-height:1.05; letter-spacing:-1.5px; }
        .cols { position:absolute; top:420px; left:72px; right:72px; bottom:150px; display:flex; gap:28px; }
        .col { flex:1; border-radius:36px; padding:44px 38px; display:flex; flex-direction:column; gap:26px; }
        .bad { background:#E9E4E0; color:#5b5754; } .good { background:${b.dark}; color:#fff; box-shadow:0 30px 70px rgba(0,0,0,.25); }
        .ttl { font-size:36px; font-weight:900; text-transform:uppercase; letter-spacing:1px; }
        .good .ttl { color:${b.primary}; }
        .it { font-size:38px; line-height:1.25; font-weight:600; display:flex; gap:16px; }
        .res { margin-top:auto; font-size:110px; font-weight:900; letter-spacing:-3px; line-height:1; }
        .res small { display:block; font-size:26px; font-weight:700; letter-spacing:1px; text-transform:uppercase; margin-top:12px; opacity:.7; }
        .good .res { color:${b.primary}; }
        .it b { flex:none; width:44px; height:44px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:26px; }
        .bad .it b { background:#cfc8c2; color:#5b5754; } .good .it b { background:${b.primary}; color:#fff; }
        .footer { font-size:30px; }`,
      body: `<div class="top">${mark(b, false, 64)}</div><div class="head fit">${d.headline}</div>
        <div class="cols"><div class="col bad"><div class="ttl">${lt}</div>${items(l).map((x) => `<div class="it"><b>✕</b><span>${x}</span></div>`).join('')}${ln ? `<div class="res">${ln}</div>` : ''}</div>
        <div class="col good" style="${Number(data.step) === 1 ? 'visibility:hidden' : ''}"><div class="ttl">${rt}</div>${items(r).map((x) => `<div class="it"><b>✓</b><span>${x}</span></div>`).join('')}${rn ? `<div class="res">${rn}</div>` : ''}</div></div>
        <div class="footer"><span>${d.cta || ''}</span><span style="color:${b.primary}">${esc(b.handle || '')}</span></div>` });
    }

    case 'photo':
      // Plain photo, only a small logo: for great shots that need no text.
      return page({ w, h, brand: b, css: '', body: `${photo(photoUrl)}${hasPhoto ? '' : `<div class="shade" style="background:${b.primary}"></div>`}${logo(b)}` });

    case 'photo_caption':
    default:
      return page({ w, h, brand: b, css: `
        .panel { position:absolute; left:56px; right:56px; bottom:140px; color:#fff; }
        .head { font-size:80px; font-weight:800; line-height:1.08; max-height:340px; }
        .sub { margin-top:18px; font-size:38px; max-height:120px; opacity:.95; }
        .footer { color:#fff; font-size:30px; }`,
      body: `${photo(photoUrl)}<div class="shade" style="${hasPhoto ? '' : `background:${b.primary}`}"></div>${logo(b)}
        <div class="panel"><div class="head fit">${d.headline}</div><div class="sub fit">${d.body}</div></div>
        <div class="footer"><span>${d.cta || ''}</span><span>${waLine(b)}</span></div>` });
  }
}

module.exports = { render, TEMPLATES, brandDefaults, FONT_CSS };

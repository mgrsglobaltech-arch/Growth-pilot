'use strict';
// HTML/CSS design templates rendered to JPEG by headless Chromium.
// Every template is brand-aware (colours, font, logo) and auto-shrinks text to fit.

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const TEMPLATES = ['photo', 'photo_caption', 'offer', 'tip', 'quote', 'festival', 'testimonial', 'cover', 'list', 'cta', 'reel_text'];

function brandDefaults(b = {}) {
  return {
    name: b.name || '',
    primary: b.primary || '#C8102E',
    secondary: b.secondary || '#FFB400',
    dark: b.dark || '#1B1B1B',
    light: b.light || '#FFF8EE',
    font: b.font || 'Inter',
    logo_url: b.logo_url || '',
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

function page({ w, h, brand, body, css, transparent = false }) {
  const b = brand;
  return `<!doctype html><html><head><meta charset="utf-8">${FIT_SCRIPT}<style>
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
const waLine = (b) => (b.whatsapp ? `💬 WhatsApp ${esc(b.whatsapp)}` : esc(b.handle || b.name));

function render({ template, data = {}, photoUrl, brand: rawBrand, w = 1080, h = 1350 }) {
  const b = brandDefaults(rawBrand);
  const d = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'string' || typeof v === 'number' ? esc(v) : v]));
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
      return page({ w, h, brand: b, css: `
        body { background:${b.primary}; color:#fff; text-align:center; }
        .logo { position:static; display:block; margin:150px auto 0; height:180px; max-width:480px; }
        .head { margin:70px 80px 0; height:380px; font-size:96px; font-weight:900; line-height:1.08; }
        .btn { margin:40px auto 0; display:inline-block; background:${b.secondary}; color:${b.dark}; border-radius:80px; padding:34px 70px; font-size:52px; font-weight:800; }
        .sub { margin:50px 90px 0; height:120px; font-size:40px; opacity:.9; }`,
      body: `${b.logo_url ? `<img class="logo" src="${esc(b.logo_url)}">` : '<div style="height:330px"></div>'}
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

module.exports = { render, TEMPLATES, brandDefaults };

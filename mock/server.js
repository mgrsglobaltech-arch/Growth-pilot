'use strict';
// Local stand-in for the Meta Graph API (Pages, Instagram, WhatsApp, Marketing API),
// the Claude API and Google Trends, so GrowthPilot can be tested end to end
// without real accounts or spending money. Every request is recorded at GET /__calls.
const http = require('http');

// A real (tiny) JPEG so tools that decode images work against the mock.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgQEBMQExYWFhYWFhoYGhsbGxoaGhobGxsdHR0iIiIdHR0bGx0dICAiIiUmJSMjIiMmJigoKDAwLi44ODpFRVP/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAUABAAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AigE9rQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/9k=', 'base64');

function createMock() {
  const calls = [];
  const state = { ownerWindowClosed: false, ownerWa: '', insights: { spend: '0', actions: [] }, accountSpend: '0', seq: 0 };
  const nextId = (p) => `${p}_${++state.seq}`;

  const slide = (template, headline, asset = 0) => ({ template, kicker: '', headline, body: 'Fresh every day', price: '', cta: 'WhatsApp us', asset });
  const specFor = (format, i = 0) => ({
    format,
    slides: format === 'reel' ? [] : format === 'carousel'
      ? [slide('cover', '5 reasons to try us', i), slide('list', 'Slow-cooked'), slide('list', 'Fresh spices'), slide('cta', 'Order today', -1)]
      : [slide('photo_caption', 'Weekend biryani', i)],
    scenes: format === 'reel' ? [
      { text: 'Hungry?', asset: 0, seconds: 2.5, motion: 'steam rising, slow push-in' },
      { text: 'Fresh biryani', asset: 1, seconds: 3, motion: '' },
      { text: 'WhatsApp to order', asset: -1, seconds: 3, motion: '' },
    ] : [],
    voiceover: format === 'reel' ? 'Hungry? Our dum biryani is slow-cooked fresh every day. Message us on WhatsApp to order.' : '',
    image_prompt: 'A plate of biryani',
  });

  function claudeReply(body) {
    const schema = body.output_config?.format?.schema || {};
    const props = Object.keys(schema.properties || {});
    const prompt = JSON.stringify(body.messages || '');
    state.claudeCalls = (state.claudeCalls || 0) + 1;
    if (Array.isArray(body.messages?.[0]?.content)) state.visionCalls = (state.visionCalls || 0) + 1;
    let out;
    if (props.includes('posts')) {
      const n = Number((/Write exactly (\d+) post/.exec(prompt) || [])[1] || 1);
      const formats = [...prompt.matchAll(/\\n(\d+): [^\\]*? - (image|carousel|reel)/g)].map((m) => m[2]);
      out = {
        posts: Array.from({ length: n }, (_, i) => ({
          slot: i,
          idea: `Mock idea ${i + 1}`,
          caption: `Weekend special at our place! Post ${i + 1}. Message us on WhatsApp to book.`,
          hashtags: ['foodie', '#hyderabadfood'],
          ...specFor(formats[i] || 'image', i),
          trend_used: '',
          why: 'Weekends drive the most orders.',
        })),
      };
    } else if (props.includes('intent')) {
      out = { intent: 'new_post', post_ids: [], when: '', instruction: '', answer: '', ...(state.intent || {}) };
    } else if (props.includes('ok') && props.includes('fixed')) {
      const ok = state.qaOk !== false;
      out = { ok, issues: ok ? [] : ['Headline is cut off'], fixed: specFor(/\\?"format\\?":\\?"(\w+)/.exec(prompt)?.[1] || 'image') };
    } else if (props.includes('quality')) {
      out = { description: 'A plate of chicken biryani on a brass plate', quality: state.photoQuality || 'good', issues: '' };
    } else if (props.includes('daily_budget')) {
      out = {
        daily_budget: 5000, days: 30, expected: 'Roughly 20-40 conversations, not guaranteed.', rationale: 'Best engagement this week.',
        variants: [
          { primary_text: 'Craving biryani? Tap to WhatsApp us and order now!', headline: 'Order on WhatsApp' },
          { primary_text: 'Family biryani for 4 at ₹599. Message us to order.', headline: 'Family pack ₹599' },
          { primary_text: 'Hyderabad loves our dum biryani. Try it today!', headline: 'Loved locally' },
        ],
      };
    } else if (props.includes('reply')) {
      const hot = state.leadHot ?? /price|order|book/i.test(prompt);
      out = { reply: 'Hi! Our family biryani is ₹599. Shall I take your order?', qualified: hot, needs_human: false, summary: 'Asked about biryani price' };
    } else if (props.includes('caption')) {
      out = { caption: 'Shorter mock caption. WhatsApp us!', hashtags: ['biryani'], why: 'Made it shorter', ...specFor('image') };
    } else {
      out = {};
    }
    return {
      id: nextId('msg'), type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: JSON.stringify(out) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    };
  }

  function graphReply(method, path, body, query, base) {
    const parts = path.split('/').filter(Boolean); // [id, edge?]
    const [id, edge] = parts;
    const validateOnly = (body.execution_options || []).includes('validate_only');
    if (method === 'POST' && edge === 'messages') {
      if (state.ownerWindowClosed && body.to === state.ownerWa && body.type !== 'template') {
        return [400, { error: { message: 'Re-engagement message', code: 131047 } }];
      }
      if ((state.closedWindows || []).includes(body.to) && body.type !== 'template') {
        return [400, { error: { message: 'Re-engagement message', code: 131047 } }];
      }
      return [200, { messaging_product: 'whatsapp', messages: [{ id: nextId('wamid') }] }];
    }
    if (method === 'GET' && id === 'oauth' && edge === 'access_token') {
      return query.code === 'good_code' ? [200, { access_token: 'mock_business_token', token_type: 'bearer' }] : [400, { error: { message: 'Invalid verification code format.', code: 100 } }];
    }
    if (method === 'POST' && edge === 'subscribed_apps') return [200, { success: true }];
    if (method === 'GET' && edge === 'subscribed_apps') return [200, { data: [{ whatsapp_business_api_data: { id: 'app1', name: 'GrowthPilot' } }] }];
    if (method === 'POST' && edge === 'message_templates') {
      state.createdTemplates = [...(state.createdTemplates || []), body];
      return [200, { id: nextId('tmpl'), status: 'PENDING', category: body.category }];
    }
    if (method === 'GET' && edge === 'message_templates') {
      return [200, { data: [{ name: 'gp_updates_waiting', status: 'APPROVED', category: 'UTILITY', language: 'en' }, { name: 'old_promo', status: 'REJECTED', category: 'MARKETING', language: 'en' }] }];
    }
    if (method === 'POST' && edge === 'smb_app_data') return [200, { success: true }];
    if (method === 'POST' && edge === 'register') return [200, { success: true }];
    if (method === 'GET' && !edge && String(query.fields).startsWith('display_phone_number')) {
      if (String(query.fields).includes('is_on_biz_app') && state.noBizAppField) return [400, { error: { message: 'Tried accessing nonexisting field (is_on_biz_app)', code: 100 } }];
      return [200, { id, display_phone_number: '+91 90190 86169', verified_name: 'MGRS Global', quality_rating: 'GREEN', name_status: 'APPROVED', code_verification_status: 'VERIFIED', platform_type: 'CLOUD_API', throughput: { level: 'STANDARD' } }];
    }
    if (method === 'GET' && !id && query.ids) {
      const ids = query.ids.split(',');
      return [200, Object.fromEntries(ids.map((x, i) => [x, state.rejectAds && i === 0
        ? { id: x, effective_status: 'DISAPPROVED', ad_review_feedback: { global: { POLICY: 'Ad text makes claims we cannot verify' } } }
        : { id: x, effective_status: 'ACTIVE' }]))];
    }
    if (method === 'GET' && id === 'me' && edge === 'permissions') {
      return [200, { data: ['ads_management', 'pages_manage_posts', 'pages_read_engagement', 'instagram_content_publish', 'whatsapp_business_messaging', 'leads_retrieval', 'pages_manage_ads'].map((permission) => ({ permission, status: 'granted' })) }];
    }
    if (method === 'GET' && id?.startsWith('wamedia') && !edge) return [200, { url: `${base}/wa-download/${id}`, mime_type: 'image/jpeg', id }];
    if (method === 'GET' && !edge && query.fields === 'access_token') return [200, { access_token: 'mock_page_token', id }];
    if (method === 'GET' && !edge && String(query.fields).startsWith('status_code')) return [200, { status_code: 'FINISHED', id }];
    if (method === 'GET' && !edge && query.fields === 'permalink') return [200, { id, permalink: `https://instagram.com/p/${id}` }];
    if (method === 'GET' && !edge && query.fields === 'post_id') return [200, { id, post_id: String(900000 + (++state.seq)) }];
    if (method === 'GET' && id?.startsWith('act_') && !edge) {
      return [200, { id, name: 'Mock account', currency: state.currency || 'INR', account_status: state.accountStatus || 1, timezone_name: 'Asia/Kolkata' }];
    }
    if (method === 'GET' && !edge && String(query.fields).includes('instagram_business_account')) {
      return [200, { id, name: 'Spice Route Kitchen', instagram_business_account: { id: state.igId || '17840000000000000' }, leadgen_tos_accepted: true }];
    }
    if (method === 'GET' && !edge && String(query.fields).includes('last_fired_time')) return [200, { id, name: 'Mock pixel', last_fired_time: '2026-12-01T10:00:00+0000' }];
    if (method === 'POST' && edge === 'photos') return [200, body.published === false ? { id: nextId('uphoto') } : { id: nextId('photo'), post_id: `${id}_${nextId('post')}` }];
    if (method === 'POST' && edge === 'feed') return [200, { id: `${id}_${nextId('feedpost')}` }];
    if (method === 'POST' && edge === 'videos') return [200, { id: nextId('video') }];
    if (method === 'POST' && edge === 'media') return [200, { id: nextId('container') }];
    if (method === 'POST' && edge === 'media_publish') return [200, { id: nextId('igmedia') }];
    if (method === 'POST' && edge === 'leadgen_forms') return [200, { id: nextId('form') }];
    if (method === 'GET' && edge === 'leads') {
      const leads = state.formLeads || [];
      state.formLeads = [];
      return [200, { data: leads }];
    }
    if (method === 'GET' && edge === 'insights' && id.startsWith('act_')) return [200, { data: [{ spend: state.accountSpend }] }];
    if (method === 'GET' && edge === 'insights' && id.startsWith('igmedia')) {
      return [200, { data: ['reach', 'likes', 'comments', 'shares', 'saved', 'views'].map((name, i) => ({ name, values: [{ value: [900, 40, 6, 3, 5, 2000][i] }] })) }];
    }
    if (method === 'GET' && edge === 'insights' && query.level === 'ad') return [200, { data: state.adInsights || [] }];
    if (method === 'GET' && edge === 'insights') return [200, { data: [state.insights] }];
    if (method === 'GET' && !edge) return [200, { id, reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 2 } }, shares: { count: 1 } }];
    if (validateOnly) return [200, { success: true }];
    if (method === 'POST' && edge === 'campaigns') return [200, { id: nextId('campaign') }];
    if (method === 'POST' && edge === 'adsets') return [200, { id: nextId('adset') }];
    if (method === 'POST' && edge === 'adimages') return [200, { images: { bytes: { hash: 'mockhash123' } } }];
    if (method === 'POST' && edge === 'adcreatives') return [200, { id: nextId('creative') }];
    if (method === 'POST' && edge === 'ads') return [200, { id: nextId('ad') }];
    if (method === 'POST' && !edge) return [200, { success: true }];
    return [404, { error: { message: `mock: no route for ${method} /${path}`, code: 100 } }];
  }

  // Media service stand-in (designs/reels are not really rendered here).
  function mediaReply(path, body, base, ctype = '') {
    if (path === '/render/images') {
      const slides = (body.slides || []).map((sl) => ({ url: `${base}/img/${nextId('slide')}.jpg`, overflow: Boolean(state.overflow), template: sl.template }));
      return { urls: slides.map((x) => x.url), slides };
    }
    if (path === '/render/reel') {
      return {
        url: `${base}/img/${nextId('reel')}.mp4`, cover_url: `${base}/img/${nextId('cover')}.jpg`, seconds: 8.5, bytes: 1000,
        frames: [1, 2, 3].map(() => `${base}/img/${nextId('frame')}.jpg`), voiceover: Boolean(body.voiceover_url),
      };
    }
    if (path === '/store') {
      const kind = /video/.test(ctype) ? 'video' : /audio/.test(ctype) ? 'audio' : 'image';
      const ext = { video: 'mp4', audio: 'mp3', image: 'jpg' }[kind];
      return { url: `${base}/img/${nextId(`upload_${kind}`)}.${ext}`, kind };
    }
    return null;
  }

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://mock');
      const query = Object.fromEntries(url.searchParams);
      let body = {};
      const base = `http://${req.headers.host}`;
      if (!/json/.test(req.headers['content-type'] || '') && raw) body = { bytes: raw.length };
      else { try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw }; } }
      const send = (code, data, type = 'application/json') => {
        res.writeHead(code, { 'Content-Type': type });
        res.end(type === 'application/json' ? JSON.stringify(data) : data);
      };
      if (url.pathname === '/__calls') return send(200, calls);
      if (url.pathname === '/__reset') { calls.length = 0; return send(200, { ok: true }); }
      if (url.pathname === '/__config') { Object.assign(state, body); return send(200, state); }

      calls.push({
        method: req.method, path: url.pathname, query, body,
        auth: req.headers.authorization || req.headers['x-api-key'] || req.headers['x-goog-api-key'] || req.headers['xi-api-key'] || null,
      });

      if (url.pathname.startsWith('/v1/messages')) return send(200, claudeReply(body));
      if (url.pathname.startsWith('/trends')) {
        return send(200, `<?xml version="1.0"?><rss><channel>
<item><title>Hyderabad rain</title><ht:approx_traffic>10000+</ht:approx_traffic><ht:news_item_title>Heavy rain lashes city</ht:news_item_title></item>
<item><title>India vs Australia</title><ht:approx_traffic>500000+</ht:approx_traffic></item>
</channel></rss>`, 'application/rss+xml');
      }
      if (url.pathname.startsWith('/img/') || url.pathname.startsWith('/wa-download/')) return send(200, JPEG, 'image/jpeg');
      if (url.pathname === '/health') return send(200, { ok: true });
      if (req.method === 'POST' && ['/render/images', '/render/reel', '/store'].includes(url.pathname)) {
        return send(200, mediaReply(url.pathname, body, base, req.headers['content-type'] || ''));
      }
      // Google Gemini API stand-ins: Veo (image -> video) and image editing.
      if (url.pathname.startsWith('/v1beta/')) {
        const key = req.headers['x-goog-api-key'];
        if (!key) return send(403, { error: { message: 'API key missing' } });
        if (req.method === 'POST' && url.pathname.endsWith(':predictLongRunning')) {
          if (state.veoFail) return send(400, { error: { message: state.veoFail } });
          state.veoStarts = (state.veoStarts || 0) + 1;
          return send(200, { name: `models/veo/operations/op${state.veoStarts}` });
        }
        if (req.method === 'GET' && /\/operations\//.test(url.pathname)) {
          state.veoPolls = (state.veoPolls || 0) + 1;
          if (state.veoPolls % 2 === 1) return send(200, { name: url.pathname.slice(8), done: false });
          return send(200, {
            name: url.pathname.slice(8), done: true,
            response: { generateVideoResponse: { generatedSamples: [{ video: { uri: `${base}/v1beta/files/veo${state.veoPolls}:download?alt=media` } }] } },
          });
        }
        if (req.method === 'GET' && url.pathname.startsWith('/v1beta/files/')) {
          // The real API redirects downloads to a storage host.
          res.writeHead(302, { Location: `${base}/files-cdn/veo.mp4` });
          return res.end();
        }
        if (req.method === 'POST' && url.pathname.endsWith(':generateContent')) {
          return send(200, { candidates: [{ content: { parts: [{ text: 'Here you go' }, { inlineData: { mimeType: 'image/jpeg', data: JPEG.toString('base64') } }] }, finishReason: 'STOP' }] });
        }
        return send(404, { error: { message: 'mock: unknown Gemini route' } });
      }
      if (url.pathname.startsWith('/files-cdn/')) {
        calls[calls.length - 1].auth = req.headers['x-goog-api-key'] || null;
        return send(200, Buffer.from('mock-mp4-bytes'), 'video/mp4');
      }
      // ElevenLabs text-to-speech stand-in.
      if (req.method === 'POST' && url.pathname.startsWith('/v1/text-to-speech/')) {
        if (!req.headers['xi-api-key']) return send(401, { detail: 'missing key' });
        return send(200, Buffer.from('ID3mock-mp3-bytes'), 'audio/mpeg');
      }
      if (url.pathname.startsWith('/holidays.ics')) {
        return send(200, `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${state.holidayDate || '20261225'}\r\nSUMMARY:Christmas\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`, 'text/calendar');
      }
      const m = /^\/v\d+\.\d+\/(.*)$/.exec(url.pathname);
      if (m) {
        const [code, data] = graphReply(req.method, m[1], body, query, base);
        return send(code, data);
      }
      return send(404, { error: 'not found' });
    });
  });
  return { server, calls, state };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4010);
  createMock().server.listen(port, '0.0.0.0', () => console.log(`GrowthPilot mock APIs on :${port}`));
}

module.exports = { createMock };

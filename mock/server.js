'use strict';
// Local stand-in for the Meta Graph API (Pages, Instagram, WhatsApp, Marketing API),
// the Claude API and Google Trends, so GrowthPilot can be tested end to end
// without real accounts or spending money. Every request is recorded at GET /__calls.
const http = require('http');

function createMock() {
  const calls = [];
  const state = { ownerWindowClosed: false, ownerWa: '', insights: { spend: '0', actions: [] }, accountSpend: '0', seq: 0 };
  const nextId = (p) => `${p}_${++state.seq}`;

  function claudeReply(body) {
    const schema = body.output_config?.format?.schema || {};
    const props = Object.keys(schema.properties || {});
    const prompt = JSON.stringify(body.messages || '');
    let out;
    if (props.includes('posts')) {
      const n = Number((/Write exactly (\d+) post/.exec(prompt) || [])[1] || 1);
      out = {
        posts: Array.from({ length: n }, (_, i) => ({
          slot: i,
          idea: `Mock idea ${i + 1}`,
          caption: `Weekend special at our place! Post ${i + 1}. Message us on WhatsApp to book.`,
          hashtags: ['foodie', '#hyderabadfood'],
          image_index: i,
          image_prompt: 'A plate of biryani',
          trend_used: '',
          why: 'Weekends drive the most orders.',
        })),
      };
    } else if (props.includes('daily_budget')) {
      out = { daily_budget: 5000, days: 30, primary_text: 'Craving biryani? Tap to WhatsApp us and order now!', expected: 'Roughly 20-40 conversations, not guaranteed.', rationale: 'Best engagement this week.' };
    } else if (props.includes('reply')) {
      const hot = /price|order|book/i.test(prompt);
      out = { reply: 'Hi! Our family biryani is ₹599. Shall I take your order?', qualified: hot, needs_human: false, summary: 'Asked about biryani price' };
    } else if (props.includes('caption')) {
      out = { caption: 'Shorter mock caption. WhatsApp us!', hashtags: ['biryani'], why: 'Made it shorter' };
    } else {
      out = {};
    }
    return {
      id: nextId('msg'), type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: JSON.stringify(out) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    };
  }

  function graphReply(method, path, body, query) {
    const parts = path.split('/').filter(Boolean); // [id, edge?]
    const [id, edge] = parts;
    if (method === 'POST' && edge === 'messages') {
      if (state.ownerWindowClosed && body.to === state.ownerWa && body.type !== 'template') {
        return [400, { error: { message: 'Re-engagement message', code: 131047 } }];
      }
      return [200, { messaging_product: 'whatsapp', messages: [{ id: nextId('wamid') }] }];
    }
    if (method === 'GET' && !edge && query.fields === 'access_token') return [200, { access_token: 'mock_page_token', id }];
    if (method === 'POST' && edge === 'photos') return [200, { id: nextId('photo'), post_id: `${id}_${nextId('post')}` }];
    if (method === 'POST' && edge === 'media') return [200, { id: nextId('container') }];
    if (method === 'GET' && !edge && query.fields === 'status_code') return [200, { status_code: 'FINISHED', id }];
    if (method === 'POST' && edge === 'media_publish') return [200, { id: nextId('igmedia') }];
    if (method === 'GET' && edge === 'insights' && id.startsWith('act_')) return [200, { data: [{ spend: state.accountSpend }] }];
    if (method === 'GET' && edge === 'insights' && id.startsWith('igmedia')) {
      return [200, { data: ['reach', 'likes', 'comments', 'shares', 'saved'].map((name, i) => ({ name, values: [{ value: [900, 40, 6, 3, 5][i] }] })) }];
    }
    if (method === 'GET' && edge === 'insights') return [200, { data: [state.insights] }];
    if (method === 'GET' && !edge) return [200, { id, reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 2 } }, shares: { count: 1 } }];
    if (method === 'POST' && edge === 'campaigns') return [200, { id: nextId('campaign') }];
    if (method === 'POST' && edge === 'adsets') return [200, { id: nextId('adset') }];
    if (method === 'POST' && edge === 'adimages') return [200, { images: { bytes: { hash: 'mockhash123' } } }];
    if (method === 'POST' && edge === 'adcreatives') return [200, { id: nextId('creative') }];
    if (method === 'POST' && edge === 'ads') return [200, { id: nextId('ad') }];
    if (method === 'POST' && !edge) return [200, { success: true }];
    return [404, { error: { message: `mock: no route for ${method} /${path}`, code: 100 } }];
  }

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://mock');
      const query = Object.fromEntries(url.searchParams);
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw }; }
      const send = (code, data, type = 'application/json') => {
        res.writeHead(code, { 'Content-Type': type });
        res.end(type === 'application/json' ? JSON.stringify(data) : data);
      };
      if (url.pathname === '/__calls') return send(200, calls);
      if (url.pathname === '/__reset') { calls.length = 0; return send(200, { ok: true }); }
      if (url.pathname === '/__config') { Object.assign(state, body); return send(200, state); }

      calls.push({ method: req.method, path: url.pathname, query, body, auth: req.headers.authorization || req.headers['x-api-key'] || null });

      if (url.pathname.startsWith('/v1/messages')) return send(200, claudeReply(body));
      if (url.pathname.startsWith('/trends')) {
        return send(200, `<?xml version="1.0"?><rss><channel>
<item><title>Hyderabad rain</title><ht:approx_traffic>10000+</ht:approx_traffic><ht:news_item_title>Heavy rain lashes city</ht:news_item_title></item>
<item><title>India vs Australia</title><ht:approx_traffic>500000+</ht:approx_traffic></item>
</channel></rss>`, 'application/rss+xml');
      }
      if (url.pathname.startsWith('/img/')) return send(200, Buffer.from('fakejpegbytes'), 'image/jpeg');
      const m = /^\/v\d+\.\d+\/(.*)$/.exec(url.pathname);
      if (m) {
        const [code, data] = graphReply(req.method, m[1], body, query);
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

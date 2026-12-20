'use strict';
// The engine's own server, replacing n8n for the multi-client product:
//   GET  /webhook/whatsapp   Meta's verification handshake
//   POST /webhook/whatsapp   WhatsApp events (signature checked, routed to the right tenant)
//   GET  /webhook/connect    "Connect WhatsApp" page
//   POST /webhook/connect    its finish step
//   GET  /health             for Docker and monitoring
// and the scheduler (scheduler.js). Same paths as the n8n workflows, so Meta's webhook
// settings and Caddy stay as they are.
//
// Run: node server.js   Settings: PORT (5678), GP_SCHEDULER = on | dry | off
const http = require('http');
const { env } = require('./config');

const MAX_BODY = 5 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body);
}

const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json');

/**
 * Build the HTTP server. `gp` is the engine (index.js); `log` records what happened.
 * `background` collects the WhatsApp work still running after the reply was sent (tests wait on it).
 */
function createServer({ gp = require('./index'), log = (e) => console.log(JSON.stringify({ at: new Date().toISOString(), ...e })), background = new Set() } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const query = Object.fromEntries(url.searchParams);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (path === '/health' && req.method === 'GET') return json(res, 200, { ok: true });

      if (path === '/webhook/whatsapp' && req.method === 'GET') {
        const r = gp.verifyWhatsApp(query);
        return send(res, r.status, r.body);
      }
      if (path === '/webhook/whatsapp' && req.method === 'POST') {
        const rawBody = await readBody(req);
        let body;
        try {
          body = JSON.parse(rawBody);
        } catch {
          return send(res, 400, 'Bad JSON');
        }
        // Answer Meta at once (it retries slow webhooks), then do the work.
        send(res, 200, 'OK');
        const work = gp.handleWhatsApp({ body, rawBody, signature: req.headers['x-hub-signature-256'] })
          .then((r) => log({ webhook: 'whatsapp', ok: r?.ok !== false, processed: r?.processed, tenant: r?.tenant }))
          .catch((e) => log({ webhook: 'whatsapp', ok: false, error: e.message }))
          .finally(() => background.delete(work));
        background.add(work);
        return undefined;
      }
      if (path === '/webhook/connect' && req.method === 'GET') {
        const r = await gp.connectPage(query);
        return send(res, r.status || 200, r.html || '', 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
      }
      if (path === '/webhook/connect' && req.method === 'POST') {
        let out;
        try {
          out = await gp.finishConnect(await readBody(req));
        } catch (e) {
          out = { status: 500, ok: false, message: `Something went wrong: ${e.message}` };
        }
        return json(res, out.status || 200, { ok: out.ok, message: out.message });
      }
      return send(res, 404, 'Not found');
    } catch (e) {
      log({ http: path, ok: false, error: e.message });
      if (!res.headersSent) send(res, e.status || 500, e.status ? e.message : 'Server error');
      return undefined;
    }
  });
  server.background = background;
  return server;
}

function main() {
  const port = Number(env('PORT', '5678'));
  const mode = env('GP_SCHEDULER', 'on');
  const server = createServer();
  server.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ server: 'listening', port, scheduler: mode })));
  const stopScheduler = mode === 'off' ? async () => {} : require('./scheduler').start({ mode });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    server.close();
    await stopScheduler();
    await Promise.allSettled([...server.background]);
    await require('./db').close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) main();

module.exports = { createServer };

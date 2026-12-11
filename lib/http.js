'use strict';
// A small fetch() built on node:http/https, used for every outbound call of the engine.
//
// Why not the global fetch? Inside n8n's task runner the built-in Error classes are frozen,
// and Node's fetch (undici) builds its network errors by assigning `this.name`. That throws
// inside the sandbox. When it happens in a background keep-alive timer ("socket idle timeout")
// the exception is uncaught and the whole runner process dies, killing every job in flight.
// This client opens a fresh connection per request (no idle sockets, no background timers)
// and only creates plain Error objects.
const http = require('http');
const https = require('https');

class SimpleHeaders {
  constructor(raw = {}) {
    this.map = new Map();
    for (const [k, v] of Object.entries(raw)) this.map.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v));
  }
  get(name) { return this.map.has(name.toLowerCase()) ? this.map.get(name.toLowerCase()) : null; }
  has(name) { return this.map.has(name.toLowerCase()); }
  forEach(fn) { this.map.forEach((v, k) => fn(v, k, this)); }
  entries() { return this.map.entries(); }
  [Symbol.iterator]() { return this.map.entries(); }
}

function plainError(message, code) {
  const e = new Error(message);
  if (code) e.code = code;
  return e;
}

function normalizeBody(body) {
  if (body == null) return null;
  if (Buffer.isBuffer(body) || typeof body === 'string') return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
  throw plainError('Unsupported request body type');
}

function headersObject(h) {
  if (!h) return {};
  if (typeof h.forEach === 'function' && !Array.isArray(h)) {
    const o = {};
    h.forEach((v, k) => { o[k] = v; });
    return o;
  }
  if (Array.isArray(h)) return Object.fromEntries(h);
  return { ...h };
}

/** Raw request -> {status, statusText, headers, buffer}. */
function rawRequest(url, { method = 'GET', headers = {}, body = null, signal = null, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { reject(plainError(`Invalid URL: ${url}`)); return; }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) { reject(plainError(`Unsupported protocol ${u.protocol}`)); return; }
    const data = normalizeBody(body);
    const hdrs = headersObject(headers);
    if (data != null && !Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-length')) hdrs['Content-Length'] = Buffer.byteLength(data);
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); if (signal) signal.removeEventListener?.('abort', onAbort); fn(v); } };
    const req = lib.request(u, { method, headers: hdrs, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => finish(resolve, { status: res.statusCode, statusText: res.statusMessage || '', headers: res.headers, buffer: Buffer.concat(chunks) }));
      res.on('error', (e) => finish(reject, plainError(`Response error from ${u.host}: ${e.message}`, e.code)));
    });
    const timer = setTimeout(() => { req.destroy(); finish(reject, plainError(`Request to ${u.host} timed out after ${Math.round(timeoutMs / 1000)}s`, 'ETIMEDOUT')); }, timeoutMs);
    const onAbort = () => { req.destroy(); finish(reject, plainError(`Request to ${u.host} was aborted`, 'ABORT_ERR')); };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener?.('abort', onAbort, { once: true });
    }
    req.on('error', (e) => finish(reject, plainError(`Could not reach ${u.host}: ${e.message}`, e.code)));
    if (data != null) req.write(data);
    req.end();
  });
}

/** Follow redirects (GET only). Credentials are dropped when the redirect leaves the host. */
async function requestFollow(url, opts, hops = 5) {
  let current = String(url);
  let o = { ...opts };
  for (let i = 0; i <= hops; i++) {
    const r = await rawRequest(current, o);
    const loc = r.headers.location;
    if (![301, 302, 303, 307, 308].includes(r.status) || !loc || o.follow === false) return { ...r, url: current };
    const next = new URL(loc, current);
    if (next.host !== new URL(current).host) {
      const h = headersObject(o.headers);
      for (const k of Object.keys(h)) if (/^(authorization|x-goog-api-key|xi-api-key)$/i.test(k)) delete h[k];
      o = { ...o, headers: h };
    }
    if (r.status === 303 || (o.method && o.method !== 'GET' && [301, 302].includes(r.status))) o = { ...o, method: 'GET', body: null };
    current = next.toString();
  }
  throw plainError(`Too many redirects from ${url}`);
}

/** fetch-compatible: returns a Response-like object. Timeout via opts.timeoutMs (default 120 s). */
async function fetch(url, opts = {}) {
  const timeoutMs = opts.timeoutMs || 120000;
  const r = await requestFollow(String(url), { ...opts, timeoutMs });
  const buf = r.buffer;
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    statusText: r.statusText,
    url: String(url),
    headers: new SimpleHeaders(r.headers),
    text: async () => buf.toString('utf8'),
    json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    buffer: async () => buf,
  };
}

/**
 * fetch for SDKs that need a real Response (e.g. the Anthropic SDK). The request itself still
 * goes through node:http; only the finished, fully-read response is wrapped.
 */
async function sdkFetch(url, init = {}) {
  const r = await rawRequest(String(url?.url || url), {
    method: init.method || 'GET', headers: init.headers, body: init.body, signal: init.signal, timeoutMs: 15 * 60e3,
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(r.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
  const noBody = r.status === 204 || r.status === 304;
  return new Response(noBody ? null : r.buffer, { status: r.status, statusText: r.statusText, headers });
}

module.exports = { fetch, sdkFetch, rawRequest };

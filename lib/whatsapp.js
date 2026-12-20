'use strict';
// WhatsApp Cloud API: messages to the owner (approvals, reports) and to leads.
//
// WhatsApp only allows free-form messages within 24h of the person's last
// message. Messages to the owner outside that window are queued in gp_outbox
// and a single pre-approved "updates waiting" template is sent; when the owner
// replies, the queue is delivered.
const { fetch } = require('./http');
const crypto = require('crypto');
const { cfg } = require('./config');
const { graph } = require('./meta');
const { q, getState, setState, logEvent } = require('./db');

const WINDOW_MS = 23.5 * 3600e3;
const WAKEUP_EVERY_MS = 6 * 3600e3;

const clip = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));

// ---------- message builders ----------

function text(body) {
  return { type: 'text', text: { body: clip(body, 4096), preview_url: false } };
}

function image(link, caption = '') {
  return { type: 'image', image: { link, ...(caption ? { caption: clip(caption, 1024) } : {}) } };
}

function video(link, caption = '') {
  return { type: 'video', video: { link, ...(caption ? { caption: clip(caption, 1024) } : {}) } };
}

/** Up to 3 reply buttons: [{id, title}], optional image or video header. */
function buttons({ body, footer, imageUrl, videoUrl, buttons: btns }) {
  const interactive = {
    type: 'button',
    body: { text: clip(body, 1024) },
    action: { buttons: btns.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: clip(b.title, 20) } })) },
  };
  if (footer) interactive.footer = { text: clip(footer, 60) };
  if (videoUrl) interactive.header = { type: 'video', video: { link: videoUrl } };
  else if (imageUrl) interactive.header = { type: 'image', image: { link: imageUrl } };
  return { type: 'interactive', interactive };
}

/**
 * A list message: one button that opens up to 10 tappable rows.
 * sections: [{ title, rows: [{ id, title, description }] }]
 */
function list({ header, body, footer, button = 'Choose', sections }) {
  let left = 10;
  const secs = [];
  for (const s of sections) {
    const rows = s.rows.slice(0, left).map((r) => ({ id: r.id, title: clip(r.title, 24), ...(r.description ? { description: clip(r.description, 72) } : {}) }));
    left -= rows.length;
    if (rows.length) secs.push({ ...(sections.length > 1 && s.title ? { title: clip(s.title, 24) } : {}), rows });
  }
  const interactive = { type: 'list', body: { text: clip(body, 1024) }, action: { button: clip(button, 20), sections: secs } };
  if (header) interactive.header = { type: 'text', text: clip(header, 60) };
  if (footer) interactive.footer = { text: clip(footer, 60) };
  return { type: 'interactive', interactive };
}

/** Remember which post a message is about, so a swipe-reply to it can change that post. */
function about(message, postId) {
  return postId ? { ...message, _ref: { post: Number(postId) } } : message;
}

/** Remember which customer a message is about, so a swipe-reply to it is sent to that customer. */
function aboutLead(message, waId) {
  return waId ? { ...message, _ref: { lead: String(waId) } } : message;
}

function template(name, lang, bodyParams = []) {
  const t = { name, language: { code: lang } };
  if (bodyParams.length) t.components = [{ type: 'body', parameters: bodyParams.map((p) => ({ type: 'text', text: String(p) })) }];
  return { type: 'template', template: t };
}

// ---------- sending ----------

/**
 * The number GrowthPilot sends from: the one connected on the "Connect WhatsApp" page
 * (kept in the database), otherwise WA_PHONE_NUMBER_ID from .env.
 */
// Per tenant, refreshed every 30 s: { at, conn, token }.
const connCache = new Map();
async function connection() {
  const c = cfg();
  const id = c.tenantId;
  let entry = connCache.get(id);
  if (!entry || Date.now() - entry.at > 30000) {
    let conn = await getState('wa_connection').catch(() => null);
    let token = null;
    try {
      token = await require('./tenants').getSecret(id, 'waToken');
    } catch { /* no GP_MASTER_KEY or unreadable: fall back below */ }
    // Older installs kept the connected number's token in plain text: move it to the encrypted store.
    if (conn?.token && require('./secrets').available()) {
      try {
        await require('./tenants').setSecret(id, 'waToken', conn.token);
        token = conn.token;
        const { token: _plain, ...rest } = conn;
        conn = rest;
        await setState('wa_connection', conn);
      } catch { /* keep using it as it is */ }
    }
    entry = { at: Date.now(), conn, token: token || conn?.token || null };
    connCache.set(id, entry);
  }
  const { conn, token } = entry;
  if (conn?.phone_number_id) {
    return { phoneNumberId: conn.phone_number_id, token: token || c.waToken, businessNumber: conn.number || c.waBusinessNumber, connected: true, appOnboarding: Boolean(conn.app_onboarding) };
  }
  return { phoneNumberId: c.waPhoneNumberId, token: c.waToken, businessNumber: c.waBusinessNumber, connected: false };
}
const forgetConnection = () => { connCache.clear(); };

async function send(to, message) {
  const w = await connection();
  if (!w.phoneNumberId) throw new Error('WA_PHONE_NUMBER_ID is not set');
  const { _ref: ref, ...payload } = message;
  const r = await graph('POST', `${w.phoneNumberId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload }, w.token);
  const id = r.messages?.[0]?.id;
  // So an echo of our own message (business app + API on one number) is never taken for the owner typing.
  if (id) await q('INSERT INTO gp_processed_messages(id) VALUES($1) ON CONFLICT DO NOTHING', [`echo:${id}`]);
  if (id && ref?.post) await q('INSERT INTO gp_msg_ref(wamid, post_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, ref.post]);
  if (id && ref?.lead) await q('INSERT INTO gp_msg_map(wamid, lead_wa_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, ref.lead]);
  return id;
}

const isWindowError = (e) => e && (e.code === 131047 || e.subcode === 2018278);

async function ownerWindowOpen() {
  const last = await getState('owner_last_inbound');
  return Boolean(last && Date.now() - new Date(last).getTime() < WINDOW_MS);
}

async function queueForOwner(messages) {
  for (const m of messages) await q('INSERT INTO gp_outbox(payload) VALUES($1)', [JSON.stringify(m)]);
  const c = cfg();
  const lastWake = await getState('last_wakeup');
  if (lastWake && Date.now() - new Date(lastWake).getTime() < WAKEUP_EVERY_MS) return 'queued';
  if (!c.waWakeupTemplate) {
    await logEvent('warning', { msg: 'Owner message queued but WA_WAKEUP_TEMPLATE is not set; it will be delivered on the owner\'s next message' });
    return 'queued';
  }
  // Count updates, not the preview images/videos that go with them.
  const pending = (await q("SELECT count(*)::int AS n FROM gp_outbox WHERE sent_at IS NULL AND coalesce(payload->>'type','') NOT IN ('image','video')"))[0].n;
  await send(c.ownerWa, template(c.waWakeupTemplate, c.waTemplateLang, [pending]));
  await setState('last_wakeup', new Date().toISOString());
  return 'queued+wakeup';
}

/**
 * Send one message (or an array) to the owner now if the 24h window is open,
 * otherwise queue them and send one wake-up template.
 */
async function sendToOwner(messageOrList) {
  const c = cfg();
  if (!c.ownerWa) throw new Error('OWNER_WHATSAPP is not set');
  if (!(await connection()).phoneNumberId) {
    // WhatsApp not connected yet (first setup): keep the message in the log instead of failing the workflow.
    const msgs = Array.isArray(messageOrList) ? messageOrList : [messageOrList];
    const preview = msgs.map((m) => m?.text?.body || m?.interactive?.body?.text || m?.type).join(' | ').slice(0, 500);
    await logEvent('whatsapp_not_configured', { preview });
    return 'whatsapp_not_configured';
  }
  const list = Array.isArray(messageOrList) ? [...messageOrList] : [messageOrList];
  if (await ownerWindowOpen()) {
    while (list.length) {
      try {
        await send(c.ownerWa, list[0]);
        list.shift();
      } catch (e) {
        if (!isWindowError(e)) throw e;
        break;
      }
    }
    if (!list.length) return 'sent';
  }
  return queueForOwner(list);
}

async function flushOutbox() {
  const c = cfg();
  const rows = await q('SELECT id, payload FROM gp_outbox WHERE sent_at IS NULL ORDER BY id LIMIT 40');
  for (const r of rows) {
    await send(c.ownerWa, r.payload);
    await q('UPDATE gp_outbox SET sent_at=now() WHERE id=$1', [r.id]);
  }
  return rows.length;
}

// ---------- inbound ----------

/** Download media a user sent (two steps: media id -> short-lived url -> bytes). */
async function downloadMedia(mediaId) {
  const { token } = await connection();
  const info = await graph('GET', mediaId, {}, token);
  if (!info.url) throw new Error('WhatsApp media has no url');
  const res = await fetch(info.url, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 120000 });
  if (!res.ok) throw new Error(`WhatsApp media download HTTP ${res.status}`);
  return { buffer: Buffer.from(await res.arrayBuffer()), mime: info.mime_type || res.headers.get('content-type') || 'application/octet-stream' };
}

/** Verify Meta's X-Hub-Signature-256 header against the raw request body. */
function verifySignature(rawBody, header) {
  const secret = cfg().metaAppSecret;
  if (!secret) return { ok: true, skipped: true };
  if (!rawBody || !header) return { ok: false };
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(header));
  return { ok: a.length === b.length && crypto.timingSafeEqual(a, b) };
}

/** Flatten a WhatsApp webhook payload into simple message objects. */
function parseWebhook(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const names = Object.fromEntries((v.contacts || []).map((ct) => [ct.wa_id, ct.profile?.name]));
      for (const m of v.messages || []) {
        let action = null;
        let txt = null;
        let media = null;
        if (m.type === 'text') txt = m.text?.body;
        else if (m.type === 'interactive') action = m.interactive?.button_reply?.id || m.interactive?.list_reply?.id;
        else if (m.type === 'button') { action = m.button?.payload; txt = m.button?.text; }
        else if (m.type === 'image' || m.type === 'video') {
          const md = m[m.type] || {};
          media = { kind: m.type, id: md.id, mime: md.mime_type, caption: md.caption || '' };
          txt = md.caption || `[sent a ${m.type}]`;
        } else txt = `[sent a ${m.type}]`;
        // Click-to-WhatsApp ads attach a referral to the first message.
        const referral = m.referral ? {
          source_id: m.referral.source_id || null, source_type: m.referral.source_type || null,
          ctwa_clid: m.referral.ctwa_clid || null, headline: m.referral.headline || null,
        } : null;
        out.push({
          id: m.id, from: m.from, name: names[m.from] || null, type: m.type, text: txt, action, media, referral,
          context: m.context?.id || null, timestamp: m.timestamp,
        });
      }
    }
  }
  return out;
}

const bodyOf = (m) => m?.text?.body || m?.[m?.type]?.caption || (m?.type ? `[sent a ${m.type}]` : '');
const digitsOnly = (s) => String(s || '').replace(/\D/g, '');

/**
 * Webhook fields for a number that is on the WhatsApp Business app and the API at once:
 * echoes of what the owner sends from the app, the one-time chat history and contact syncs.
 */
function parseAppSync(body) {
  const out = { echoes: [], history: [], historyErrors: [], historyProgress: [], contacts: [] };
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      for (const e of v.message_echoes || []) {
        out.echoes.push({ id: e.id, from: digitsOnly(e.from), to: digitsOnly(e.to), type: e.type, text: bodyOf(e), timestamp: Number(e.timestamp) || null });
      }
      for (const h of v.history || []) {
        if (h.errors?.length) out.historyErrors.push(...h.errors);
        if (h.metadata) out.historyProgress.push(h.metadata);
        for (const t of h.threads || []) {
          for (const m of t.messages || []) {
            out.history.push({ thread: digitsOnly(t.id), id: m.id, from: digitsOnly(m.from), type: m.type, text: bodyOf(m), timestamp: Number(m.timestamp) || null });
          }
        }
      }
      for (const st of v.state_sync || []) {
        if (st.type !== 'contact' || !st.contact) continue;
        const phone = digitsOnly(st.contact.phone_number);
        if (phone) out.contacts.push({ wa_id: phone, name: st.contact.full_name || st.contact.first_name || null, action: st.action || 'add' });
      }
    }
  }
  return out;
}

module.exports = { text, image, video, buttons, list, about, aboutLead, template, downloadMedia, send, sendToOwner, flushOutbox, verifySignature, parseWebhook, ownerWindowOpen, clip, isWindowError, connection, forgetConnection, parseAppSync };

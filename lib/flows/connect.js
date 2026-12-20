'use strict';
// "Connect WhatsApp": put the business number on GrowthPilot while it stays on the
// WhatsApp Business app (Meta's coexistence onboarding through Embedded Signup).
// The owner asks for a link on WhatsApp (CONNECT), opens it, signs in with Facebook
// and scans a QR code in the app. Then GrowthPilot answers customers on that number,
// sees what the owner sends from the app, and copies contacts and chat history once.
const crypto = require('crypto');
const { fetch } = require('../http');
const { cfg } = require('../config');
const { graph } = require('../meta');
const { q, one, getState, setState, logEvent } = require('../db');
const wa = require('../whatsapp');
const tenants = require('../tenants');
const secrets = require('../secrets');
const { currentId, DEFAULT_ID } = require('../tenant');

const LINK_TTL_MS = 3600e3;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function missingSettings() {
  const c = cfg();
  return [
    !c.metaAppId && 'META_APP_ID',
    !c.waSignupConfigId && 'WA_SIGNUP_CONFIG_ID',
    !c.metaAppSecret && 'META_APP_SECRET',
    !c.publicUrl.startsWith('https://') && 'PUBLIC_URL (https)',
    !masterKeyOk() && 'GP_MASTER_KEY',
  ].filter(Boolean);
}

function masterKeyOk() {
  try {
    return secrets.available();
  } catch {
    return false;
  }
}

/** The tenant a connect link was made for ("<tenant id>.<random>"; older links: tenant 1). */
function tenantOfKey(k) {
  const m = /^(\d{1,9})\.[0-9a-f]+$/.exec(String(k || ''));
  return m ? Number(m[1]) : DEFAULT_ID;
}

/** Owner command CONNECT: a one-time link to the connect page, valid for an hour. */
async function connectLink() {
  const missing = missingSettings();
  if (missing.length) {
    return `To connect your WhatsApp Business app number, first add these to .env on the server: ${missing.join(', ')}. See docs/connect-whatsapp.md.`;
  }
  const key = `${currentId()}.${crypto.randomBytes(18).toString('hex')}`;
  await setState('connect_key', { key, expires: new Date(Date.now() + LINK_TTL_MS).toISOString() });
  return `🔗 Connect your business WhatsApp number (open on a computer, valid for 1 hour):\n${cfg().publicUrl}webhook/connect?k=${key}\n\nKeep the WhatsApp Business app open on your phone: you'll scan a QR code in it. Your chats stay in the app.`;
}

async function keyOk(k) {
  const st = await getState('connect_key');
  if (!st?.key || !k || new Date(st.expires) < new Date()) return false;
  const a = Buffer.from(String(st.key));
  const b = Buffer.from(String(k));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const page = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;color:#1c1e21;line-height:1.5}
h1{font-size:24px;margin-bottom:8px}ol{padding-left:20px}li{margin:6px 0}
button{background:#25d366;color:#fff;border:0;border-radius:8px;padding:14px 22px;font-size:16px;font-weight:600;cursor:pointer}
button:disabled{opacity:.6;cursor:default}.alt{background:none;color:#555;padding:8px 0;font-size:14px;font-weight:400;text-decoration:underline}
#status{margin-top:20px;padding:12px 14px;border-radius:8px;background:#f0f2f5;display:none;white-space:pre-line}
#status.ok{background:#e7f8ee}#status.err{background:#fdecea}
</style></head><body>${inner}</body></html>`;

/** GET /webhook/connect?k=… : the page with the Facebook sign-in button. */
async function connectPage(query = {}) {
  const missing = missingSettings();
  if (missing.length) {
    return { status: 503, html: page('Connect WhatsApp', `<h1>Not set up yet</h1><p>Add ${esc(missing.join(', '))} to the server's .env file, restart GrowthPilot, then send <b>CONNECT</b> on WhatsApp for a new link.</p>`) };
  }
  if (!(await keyOk(query.k))) {
    return { status: 403, html: page('Connect WhatsApp', '<h1>This link has expired</h1><p>Send <b>CONNECT</b> to GrowthPilot on WhatsApp for a new link. Each link works for one hour.</p>') };
  }
  const c = cfg();
  const conf = JSON.stringify({ appId: c.metaAppId, configId: c.waSignupConfigId, version: c.graphVersion, key: String(query.k) }).replace(/</g, '\\u003c');
  return {
    status: 200,
    html: page('Connect WhatsApp · GrowthPilot', `
<h1>Connect your business WhatsApp</h1>
<p>Your number stays on the <b>WhatsApp Business app</b> with all its chats. GrowthPilot answers customers on the same number, and you can still reply from your phone.</p>
<ol>
<li>Update the WhatsApp Business app on your phone to the latest version and keep it open.</li>
<li>Click the button and sign in with the Facebook account that manages your business.</li>
<li>Choose <b>Connect your existing WhatsApp Business app</b>, enter your number, and scan the QR code with the app.</li>
<li>When asked, choose whether to share your chat history (the last 6 months of one-to-one chats). This can only be done now.</li>
</ol>
<button id="go">Connect WhatsApp</button><br>
<button id="fresh" class="alt">Or connect a number that is not on the WhatsApp Business app</button>
<div id="status"></div>
<script>
const CONF = ${conf};
let code = null, info = null, sent = false;
const st = document.getElementById('status');
function show(text, cls) { st.style.display = 'block'; st.className = cls || ''; st.textContent = text; }
window.fbAsyncInit = function () { FB.init({ appId: CONF.appId, cookie: true, xfbml: false, version: CONF.version }); };
window.addEventListener('message', function (event) {
  if (!/(^|\\.)facebook\\.com$/.test(new URL(event.origin).hostname)) return;
  let data; try { data = JSON.parse(event.data); } catch (e) { return; }
  if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;
  if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' || data.event === 'FINISH_ONLY_WABA') {
    info = { event: data.event, waba_id: data.data && data.data.waba_id, phone_number_id: data.data && data.data.phone_number_id };
    finish();
  } else if (data.event === 'CANCEL' || data.event === 'ERROR') {
    show('Not connected: ' + ((data.data && (data.data.error_message || data.data.current_step)) || 'cancelled') + '. You can try again.', 'err');
    enable(true);
  }
});
function enable(on) { document.getElementById('go').disabled = !on; document.getElementById('fresh').disabled = !on; }
async function finish() {
  if (!code || !info || sent) return;
  sent = true;
  show('Connecting… this can take up to a minute.');
  try {
    const r = await fetch('connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ k: CONF.key, code: code }, info)) });
    const out = await r.json();
    if (out.ok) show(out.message, 'ok'); else { show(out.message || 'Something went wrong.', 'err'); sent = false; enable(true); }
  } catch (e) { show('Could not reach GrowthPilot: ' + e.message, 'err'); sent = false; enable(true); }
}
function start(appOnboarding) {
  enable(false); code = null; info = null; sent = false;
  const extras = { setup: {}, sessionInfoVersion: '3' };
  if (appOnboarding) extras.featureType = 'whatsapp_business_app_onboarding';
  FB.login(function (response) {
    if (response.authResponse && response.authResponse.code) { code = response.authResponse.code; finish(); }
    else if (!info) { show('Sign-in was closed. You can try again.', 'err'); enable(true); }
  }, { config_id: CONF.configId, response_type: 'code', override_default_response_type: true, extras: extras });
}
document.getElementById('go').onclick = function () { start(true); };
document.getElementById('fresh').onclick = function () { start(false); };
</script>
<script async defer crossorigin="anonymous" src="https://connect.facebook.net/en_US/sdk.js"></script>`),
  };
}

async function exchangeCode(code) {
  const c = cfg();
  const url = new URL(`${c.graphBase}/${c.graphVersion}/oauth/access_token`);
  url.searchParams.set('client_id', c.metaAppId);
  url.searchParams.set('client_secret', c.metaAppSecret);
  url.searchParams.set('code', code);
  const res = await fetch(url, { timeoutMs: 30000 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Meta did not accept the sign-in: ${data.error?.message || `HTTP ${res.status}`}`);
  return data.access_token;
}

/** POST /webhook/connect : finish Embedded Signup with what the page collected. */
async function finishConnect(input) {
  const body = typeof input === 'string' ? JSON.parse(input || '{}') : (input || {});
  if (!(await keyOk(body.k))) return { status: 403, ok: false, message: 'This link has expired. Send CONNECT on WhatsApp for a new one.' };
  const phoneId = String(body.phone_number_id || '').replace(/\D/g, '');
  const wabaId = String(body.waba_id || '').replace(/\D/g, '');
  if (!body.code || !phoneId || !wabaId) return { status: 400, ok: false, message: 'Meta did not send the number details. Please try again.' };
  const appOnboarding = body.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';

  let token;
  try {
    token = await exchangeCode(String(body.code));
    await graph('POST', `${wabaId}/subscribed_apps`, {}, token);
  } catch (e) {
    await logEvent('connect_failed', { step: 'token', error: e.message });
    return { status: 502, ok: false, message: e.message };
  }
  const num = await graph('GET', phoneId, { fields: 'display_phone_number,verified_name' }, token).catch(() => ({}));
  const number = String(num.display_phone_number || '').replace(/\D/g, '');

  // A number that isn't on the app has to be registered for the API, with a two-step PIN.
  let pin = null;
  if (!appOnboarding) {
    pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    try {
      await graph('POST', `${phoneId}/register`, { messaging_product: 'whatsapp', pin }, token);
    } catch (e) {
      await logEvent('connect_failed', { step: 'register', error: e.message });
      return { status: 502, ok: false, message: `The number could not be registered: ${e.message}` };
    }
  }

  // The token is kept encrypted; the state only says which number is connected.
  const tid = currentId();
  await tenants.setSecret(tid, 'waToken', token);
  await setState('wa_connection', {
    phone_number_id: phoneId, waba_id: wabaId, number, name: num.verified_name || null,
    app_onboarding: appOnboarding, connected_at: new Date().toISOString(),
  });
  await tenants.setPhoneNumberId(tid, phoneId);
  if (tid !== DEFAULT_ID) await tenants.update(tid, { settings: { waPhoneNumberId: phoneId, ...(number ? { waBusinessNumber: number } : {}) } });
  wa.forgetConnection();
  await setState('connect_key', null);

  // Contacts first, then chat history. Meta allows each once, soon after connecting.
  const sync = {};
  if (appOnboarding) {
    for (const [name, type] of [['contacts', 'smb_app_state_sync'], ['history', 'history']]) {
      try {
        await graph('POST', `${phoneId}/smb_app_data`, { messaging_product: 'whatsapp', sync_type: type }, token);
        sync[name] = 'requested';
      } catch (e) {
        sync[name] = 'failed';
        await logEvent('connect_sync_failed', { sync: name, error: e.message });
      }
    }
  }
  await logEvent('whatsapp_connected', { phone_number_id: phoneId, waba_id: wabaId, number, app_onboarding: appOnboarding, sync });

  const shown = number ? `+${number}` : 'your number';
  await wa.sendToOwner(wa.text([
    `✅ WhatsApp connected: ${shown}${num.verified_name ? ` (${num.verified_name})` : ''}.`,
    appOnboarding
      ? 'It stays on the WhatsApp Business app: reply from your phone whenever you like, and GrowthPilot keeps the AI quiet in that chat for 12 hours.'
      : `Two-step verification PIN for this number: ${pin}. Keep it safe.`,
    sync.history === 'requested' ? 'Your contacts and chat history are being copied (if you chose to share them). I\'ll tell you when it\'s done.' : '',
    tid === DEFAULT_ID ? `Set WA_PHONE_NUMBER_ID=${phoneId} and WA_BUSINESS_NUMBER=${number} in .env so ads and links use this number too.` : '',
  ].filter(Boolean).join('\n\n'))).catch((e) => logEvent('connect_notice_failed', { error: e.message }));

  return {
    status: 200, ok: true, number, app_onboarding: appOnboarding, sync,
    message: `Connected ${shown}. You can close this page. On your phone, message your business number "Hi" from your own WhatsApp to finish.`,
  };
}

/** Contacts, chat history and app-sent messages for a number on the app and the API. */
async function handleAppSync(sync) {
  const c = cfg();
  const done = { contacts: 0, history: 0 };
  for (const ct of sync.contacts) {
    if (ct.action === 'remove') {
      await q('UPDATE gp_contacts SET removed=true, updated_at=now() WHERE wa_id=$1', [ct.wa_id]);
    } else {
      await q(`INSERT INTO gp_contacts(wa_id, name) VALUES($1,$2)
               ON CONFLICT (tenant_id, wa_id) DO UPDATE SET name=COALESCE(EXCLUDED.name, gp_contacts.name), removed=false, updated_at=now()`, [ct.wa_id, ct.name]);
      if (ct.name) await q('UPDATE gp_leads SET name=$2 WHERE wa_id=$1', [ct.wa_id, ct.name]);
    }
    done.contacts += 1;
  }
  for (const m of sync.history) {
    if (!m.thread || m.thread === c.ownerWa) continue;
    const fresh = await q('INSERT INTO gp_processed_messages(id) VALUES($1) ON CONFLICT DO NOTHING RETURNING id', [`hist:${m.id}`]);
    if (!fresh.length) continue;
    const at = m.timestamp ? new Date(m.timestamp * 1000) : new Date();
    const contact = await one('SELECT name FROM gp_contacts WHERE wa_id=$1 AND NOT removed', [m.thread]);
    // Old chats are not new leads: first_seen goes back to their first message.
    await q(`INSERT INTO gp_leads(wa_id, name, source, first_seen, last_seen) VALUES($1,$2,'history',$3,$3)
             ON CONFLICT (tenant_id, wa_id) DO UPDATE SET first_seen=LEAST(gp_leads.first_seen, EXCLUDED.first_seen),
               last_seen=GREATEST(gp_leads.last_seen, EXCLUDED.last_seen), name=COALESCE(gp_leads.name, EXCLUDED.name)`,
    [m.thread, contact?.name || null, at]);
    await q('INSERT INTO gp_lead_messages(wa_id, role, text, created_at) VALUES($1,$2,$3,$4)', [m.thread, m.from === m.thread ? 'user' : 'owner', m.text, at]);
    done.history += 1;
  }
  if (sync.historyErrors.length) {
    await logEvent('history_sync_error', { errors: sync.historyErrors });
    if (!(await getState('history_reported'))) {
      await setState('history_reported', true);
      await wa.sendToOwner(wa.text('ℹ️ Your old chats were not copied to GrowthPilot (history was not shared). New chats are saved from now on.'));
    }
  }
  if (sync.historyProgress.some((h) => Number(h.progress) >= 100) && !(await getState('history_reported'))) {
    await setState('history_reported', true);
    const n = await one("SELECT count(*)::int n FROM gp_leads WHERE source='history'");
    await wa.sendToOwner(wa.text(`✅ Chat history copied: ${n.n} customer chats. Send CHATS to see recent ones.`));
  }
  return done;
}

module.exports = { tenantOfKey, connectLink, connectPage, finishConnect, handleAppSync };

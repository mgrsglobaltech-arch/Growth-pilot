#!/usr/bin/env node
'use strict';
// Sends a fake WhatsApp webhook to your GrowthPilot n8n, signed like Meta signs it.
// Usage:
//   node scripts/simulate-whatsapp.js "PLAN"                      (text from the owner)
//   node scripts/simulate-whatsapp.js --button post:approve:1     (owner taps a button)
//   node scripts/simulate-whatsapp.js --from 919812345678 "price?" (a customer/lead)
//   node scripts/simulate-whatsapp.js --from 919812345678 --referral AD_ID "hi"  (lead clicked an ad)
//   node scripts/simulate-whatsapp.js --image MEDIA_ID "caption"  (owner sends a photo; mock/test setups)
//   node scripts/simulate-whatsapp.js --reply-to WAMID "SOLD 2500" (owner replies to a message)
// Options: --url http://localhost:5678/webhook/whatsapp  --env .env
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const envPath = opt('env', path.join(__dirname, '..', '.env'));
const env = {};
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const url = opt('url', 'http://localhost:5678/webhook/whatsapp');
const from = opt('from', String(env.OWNER_WHATSAPP || '').replace(/\D/g, ''));
const button = opt('button', null);
const image = opt('image', null);
const referral = opt('referral', null);
const replyTo = opt('reply-to', null);
const text = args.join(' ');
if (!from || (!button && !text && !image)) {
  console.error('Usage: node scripts/simulate-whatsapp.js [--from NUMBER] ("message" | --button ID)');
  process.exit(1);
}

const id = `wamid.sim${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const ts = `${Math.floor(Date.now() / 1000)}`;
let message;
if (button) message = { id, from, timestamp: ts, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: button, title: button } } };
else if (image) message = { id, from, timestamp: ts, type: 'image', image: { id: image, mime_type: 'image/jpeg', ...(text ? { caption: text } : {}) } };
else message = { id, from, timestamp: ts, type: 'text', text: { body: text } };
if (referral) message.referral = { source_type: 'ad', source_id: referral, ctwa_clid: `sim${Date.now()}` };
if (replyTo) message.context = { id: replyTo };
const body = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [{ id: 'sim', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts: [{ wa_id: from, profile: { name: 'Simulator' } }], messages: [message] } }] }],
});
const headers = { 'Content-Type': 'application/json' };
if (env.META_APP_SECRET) headers['X-Hub-Signature-256'] = `sha256=${crypto.createHmac('sha256', env.META_APP_SECRET).update(body).digest('hex')}`;

fetch(url, { method: 'POST', headers, body })
  .then(async (r) => console.log(r.status, await r.text()))
  .catch((e) => { console.error(e.message); process.exit(1); });

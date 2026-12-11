'use strict';
// Incoming WhatsApp messages: owner approvals/commands and customer leads.
const { cfg, loadProfile } = require('../config');
const { q, one, setState, logEvent } = require('../db');
const { askJSON, obj } = require('../claude');
const wa = require('../whatsapp');
const { fmt } = require('../time');
const content = require('./content');
const ads = require('./ads');
const { businessContext } = require('./content');

const HELP = `🤖 *GrowthPilot commands*
• Send any idea → I create a post from it
• *PLAN* → create the next posts now
• *STATUS* → what's waiting and scheduled
• *BOOST* → propose an ad for your best post
• *REPORT* → today's numbers
• *PAUSE* → stop all ads immediately
• *CANCEL 12* → cancel post #12
• *RETRY 12* → retry a failed post
Tap the buttons on my messages to approve, edit or reject.`;

const reply = (message) => wa.sendToOwner(message);
const say = (t) => reply(wa.text(t));

// ---------- owner: buttons ----------

async function onPostButton(verb, id) {
  const p = loadProfile();
  const post = await one('SELECT * FROM gp_posts WHERE id=$1', [id]);
  if (!post) return say(`Post #${id} not found.`);
  if (!['pending_approval', 'awaiting_edit'].includes(post.status)) {
    return say(`Post #${id} is already ${post.status.replace('_', ' ')}.`);
  }
  if (verb === 'approve') {
    const when = new Date(post.scheduled_at) < new Date() ? new Date() : new Date(post.scheduled_at);
    await q("UPDATE gp_posts SET status='approved', decided_at=now(), scheduled_at=$2 WHERE id=$1", [id, when]);
    return say(`✅ Post #${id} approved. Goes live ${fmt(when, p.timezone)}.`);
  }
  if (verb === 'reject') {
    await q("UPDATE gp_posts SET status='rejected', decided_at=now() WHERE id=$1", [id]);
    return say(`❌ Post #${id} skipped. Send me an idea anytime, or reply PLAN for fresh posts.`);
  }
  if (verb === 'edit') {
    await q("UPDATE gp_posts SET status='pending_approval' WHERE status='awaiting_edit'");
    await q("UPDATE gp_posts SET status='awaiting_edit' WHERE id=$1", [id]);
    return say(`✏️ What should I change in post #${id}? e.g. "shorter", "mention free delivery", "write it in Telugu".`);
  }
  return null;
}

async function onAdButton(verb, id) {
  const p = loadProfile();
  const camp = await one('SELECT * FROM gp_campaigns WHERE id=$1', [id]);
  if (!camp) return say(`Ad proposal #${id} not found.`);
  if (!['proposed', 'awaiting_budget'].includes(camp.status)) return say(`Ad #${id} is already ${camp.status}.`);
  if (verb === 'approve') {
    if (camp.status !== 'proposed') return say('Send the new daily budget first (just the number).');
    return ads.launchCampaign(id);
  }
  if (verb === 'reject') {
    await q("UPDATE gp_campaigns SET status='rejected', decided_at=now() WHERE id=$1", [id]);
    return say(`👍 Ad #${id} cancelled. Nothing was spent.`);
  }
  if (verb === 'budget') {
    await q("UPDATE gp_campaigns SET status='proposed' WHERE status='awaiting_budget'");
    await q("UPDATE gp_campaigns SET status='awaiting_budget' WHERE id=$1", [id]);
    return say(`💰 Send the daily budget for ad #${id} as a number (max ${ads.money(p.ads.max_daily_budget, p.ads.currency)}/day). You can add days too, e.g. "300 for 5 days".`);
  }
  return null;
}

// ---------- owner: text ----------

async function statusText() {
  const p = loadProfile();
  const pending = await q("SELECT id, scheduled_at FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit') ORDER BY scheduled_at");
  const upcoming = await q("SELECT id, scheduled_at, idea FROM gp_posts WHERE status='approved' ORDER BY scheduled_at LIMIT 6");
  const camps = await q("SELECT id, status, daily_budget, spend, leads FROM gp_campaigns WHERE status IN ('proposed','awaiting_budget','active') ORDER BY id");
  return `📋 *Status*
Waiting for your approval: ${pending.length ? pending.map((x) => `#${x.id}`).join(', ') : 'none'}
Scheduled:
${upcoming.length ? upcoming.map((x) => `• #${x.id} ${fmt(x.scheduled_at, p.timezone)}: ${(x.idea || '').slice(0, 50)}`).join('\n') : '• nothing yet'}
Ads:
${camps.length ? camps.map((x) => `• #${x.id} ${x.status}: ${ads.money(x.daily_budget, p.ads.currency)}/day, spent ${ads.money(x.spend, p.ads.currency)}, ${x.leads} leads`).join('\n') : '• none running'}`;
}

function parseBudget(textIn) {
  const nums = (String(textIn).replace(/,/g, '').match(/\d+(\.\d+)?/g) || []).map(Number);
  if (!nums.length) return null;
  const days = /day/i.test(textIn) && nums.length > 1 ? Math.round(nums[1]) : null;
  return { daily: nums[0], days };
}

async function onOwnerText(raw) {
  const t = String(raw || '').trim();
  const upper = t.toUpperCase();
  const { report } = require('./report');

  if (['HELP', 'MENU', '?', 'HI', 'HELLO'].includes(upper)) return say(HELP);
  if (['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(upper)) return say("✅ You're all caught up. Reply STATUS to see what's scheduled.");
  if (upper === 'PLAN') {
    await say('🧠 Planning your next posts…');
    const r = await content.planContent();
    return r.created ? null : say(`Nothing to plan: ${r.note}`);
  }
  if (upper === 'STATUS') return say(await statusText());
  if (upper === 'REPORT') return report();
  if (upper === 'BOOST' || upper === 'ADS') {
    const r = await ads.proposeCampaign();
    return r.proposed || r.id ? null : say(`📣 ${r.reason}`);
  }
  if (upper === 'PAUSE' || upper === 'STOP ADS') {
    const n = await ads.pauseAll('Paused by owner on WhatsApp');
    return say(n ? `⏸️ Paused ${n} ad(s).` : 'No ads are running.');
  }
  let m = /^CANCEL\s*#?(\d+)$/.exec(upper);
  if (m) {
    const r = await q("UPDATE gp_posts SET status='rejected', decided_at=now() WHERE id=$1 AND status IN ('approved','pending_approval','awaiting_edit') RETURNING id", [m[1]]);
    return say(r.length ? `🗑️ Post #${m[1]} cancelled.` : `Post #${m[1]} can't be cancelled (already published or not found).`);
  }
  m = /^RETRY\s*#?(\d+)$/.exec(upper);
  if (m) {
    const r = await q("UPDATE gp_posts SET status='approved', error=NULL, scheduled_at=now() WHERE id=$1 AND status='failed' RETURNING id", [m[1]]);
    return say(r.length ? `🔁 Post #${m[1]} will be retried within 5 minutes.` : `Post #${m[1]} is not in a failed state.`);
  }

  // A pending edit or budget change takes the free text.
  const editing = await one("SELECT * FROM gp_posts WHERE status='awaiting_edit' ORDER BY id DESC LIMIT 1");
  if (editing) {
    await say(`✏️ Updating post #${editing.id}…`);
    await content.rewritePost(editing, t);
    return null;
  }
  const budgeting = await one("SELECT * FROM gp_campaigns WHERE status='awaiting_budget' ORDER BY id DESC LIMIT 1");
  if (budgeting) {
    const b = parseBudget(t);
    if (!b) return say('Please send just the daily budget as a number, e.g. 300');
    const p = loadProfile();
    const { daily, days } = ads.clampBudget({ daily: b.daily, days: b.days || budgeting.days }, p.ads, p.ads.monthly_cap);
    const camp = await one("UPDATE gp_campaigns SET daily_budget=$2, days=$3, status='proposed' WHERE id=$1 RETURNING *", [budgeting.id, daily, days]);
    if (daily < b.daily) await say(`Note: capped at your max of ${ads.money(p.ads.max_daily_budget, p.ads.currency)}/day.`);
    return ads.sendCampaignProposal(camp, p);
  }

  // Anything else is treated as a post idea.
  if (t.length < 8) return say(HELP);
  await say('💡 Got it, turning that into a post…');
  const r = await content.planContent({ brief: t, count: 1 });
  return r.created ? null : say(`Couldn't schedule it: ${r.note}`);
}

async function handleOwner(msg) {
  await setState('owner_last_inbound', new Date().toISOString());
  const flushed = await wa.flushOutbox();
  const action = msg.action;
  const m = /^(post|ad):(approve|edit|reject|budget):(\d+)$/.exec(action || '');
  if (m) return m[1] === 'post' ? onPostButton(m[2], Number(m[3])) : onAdButton(m[2], Number(m[3]));
  if (action && !msg.text) return flushed ? null : say(HELP);
  if (!msg.text || /^\[sent a /.test(msg.text)) return flushed ? null : say("I can only read text messages for now. Reply HELP for commands.");
  if (flushed && ['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(String(msg.text).trim().toUpperCase())) return null;
  return onOwnerText(msg.text);
}

// ---------- leads (customers messaging the business number) ----------

const LEAD_SCHEMA = obj({
  reply: { type: 'string', description: 'WhatsApp reply to the customer, short and friendly' },
  qualified: { type: 'boolean', description: 'true if the customer shows clear buying intent or asked for booking/price/order' },
  needs_human: { type: 'boolean', description: 'true if the owner must step in (complaint, custom request, question not answered by the profile)' },
  summary: { type: 'string', description: 'one line for the owner: who they are and what they want' },
});

async function handleLead(msg) {
  const p = loadProfile();
  const text = msg.text || `[${msg.type}]`;
  await q(
    `INSERT INTO gp_leads(wa_id, name) VALUES($1,$2)
     ON CONFLICT (wa_id) DO UPDATE SET last_seen=now(), name=COALESCE(EXCLUDED.name, gp_leads.name)`,
    [msg.from, msg.name],
  );
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [msg.from, 'user', text]);
  if (!p.lead_autoreply) {
    await wa.sendToOwner(wa.text(`💬 New message from ${msg.name || ''} +${msg.from}:\n${text}`));
    return;
  }
  const history = (await q('SELECT role, text FROM gp_lead_messages WHERE wa_id=$1 ORDER BY id DESC LIMIT 12', [msg.from])).reverse();
  const out = await askJSON({
    system: `You answer WhatsApp messages for "${p.name}". Voice: ${p.tone}. Reply in the customer's language.
Use ONLY the business profile for facts (prices, timings, offers, location). If you don't know, say the owner will reply shortly.
Goal: help the customer and move them toward a booking/order/visit. Ask at most one question per message. Keep replies under 60 words. Never promise discounts that are not in the profile.`,
    prompt: `Business profile:\n${businessContext(p)}\n\nConversation (oldest first):\n${history.map((h) => `${h.role === 'user' ? 'Customer' : 'You'}: ${h.text}`).join('\n')}\n\nWrite the next reply.`,
    schema: LEAD_SCHEMA,
    maxTokens: 4000,
  });
  await wa.send(msg.from, wa.text(out.reply));
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [msg.from, 'assistant', out.reply]);
  const lead = await one('UPDATE gp_leads SET summary=$2, qualified = qualified OR $3 WHERE wa_id=$1 RETURNING *', [msg.from, out.summary, out.qualified]);
  if ((out.qualified || out.needs_human) && !lead.owner_notified) {
    await q('UPDATE gp_leads SET owner_notified=true WHERE wa_id=$1', [msg.from]);
    await wa.sendToOwner(wa.text(`${out.needs_human ? '🙋 Needs you' : '🔥 Hot lead'}: ${msg.name || ''} +${msg.from}\n${out.summary}\n\nLast message: "${text.slice(0, 200)}"\nChat: https://wa.me/${msg.from}`));
  }
}

// ---------- entry points ----------

/** n8n POST webhook entry. Returns a summary for the execution log. */
async function handleWebhook({ body, rawBody, signature }) {
  const c = cfg();
  const sig = wa.verifySignature(rawBody, signature);
  if (!sig.ok) {
    await logEvent('webhook_rejected', { reason: 'bad signature' });
    return { ok: false, reason: 'bad signature' };
  }
  const messages = wa.parseWebhook(typeof body === 'string' ? JSON.parse(body) : body);
  const results = [];
  for (const msg of messages) {
    const fresh = await q('INSERT INTO gp_processed_messages(id) VALUES($1) ON CONFLICT DO NOTHING RETURNING id', [msg.id]);
    if (!fresh.length) { results.push({ id: msg.id, skipped: 'duplicate' }); continue; }
    try {
      if (msg.from === c.ownerWa) await handleOwner(msg);
      else await handleLead(msg);
      results.push({ id: msg.id, from: msg.from === c.ownerWa ? 'owner' : 'lead', ok: true });
    } catch (e) {
      results.push({ id: msg.id, ok: false, error: e.message });
      await logEvent('inbox_error', { id: msg.id, error: e.message });
      if (msg.from === c.ownerWa) await say(`⚠️ Something went wrong: ${e.message}`).catch(() => {});
    }
  }
  return { ok: true, processed: results.length, results };
}

/** n8n GET webhook entry (Meta's one-time verification handshake). */
function verifyWebhook(query) {
  const c = cfg();
  if (query['hub.mode'] === 'subscribe' && c.waVerifyToken && query['hub.verify_token'] === c.waVerifyToken) {
    return { status: 200, body: String(query['hub.challenge'] || '') };
  }
  return { status: 403, body: 'Forbidden' };
}

module.exports = { handleWebhook, verifyWebhook, parseBudget, HELP };

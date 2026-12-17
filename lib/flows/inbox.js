'use strict';
// Incoming WhatsApp messages: owner approvals/commands and customer leads.
const { cfg, loadProfile } = require('../config');
const { q, one, setState, logEvent, withLock } = require('../db');
const { askJSON, obj } = require('../claude');
const wa = require('../whatsapp');
const { fmt, parseWhen } = require('../time');
const content = require('./content');
const ads = require('./ads');
const { businessContext } = require('./content');
const media = require('../media');

const HELP = `🤖 *GrowthPilot commands*
📸 Send a photo or video → saved for posts (add a caption to post it right away)
💡 Send any idea → I create a post from it
• *PLAN* → create the next posts now
• *REEL* / *CAROUSEL* → make one of those next
• *STATUS* → what's waiting and scheduled
• *REPORT* → today's numbers
• *AI* → premium AI video/voice spend this month

📣 Ads (you approve every budget):
• *BOOST* → promote your best post
• *LEADS* → get WhatsApp enquiries
• *SALES* → get orders/purchases
• *SOLD 2500* → reply to a lead alert when they buy
• *RESULTS* → leads, sales and return on ad spend
• *CHECK ADS* → test your Meta ads setup
• *PAUSE* → stop all ads immediately

• *CANCEL 12* / *RETRY 12* → cancel or retry post #12
• *MOVE 12 3pm* / *MOVE 12 tomorrow 10am* → change when post #12 goes out
• *NOW 12* → publish approved post #12 right away
Tap the buttons on my messages to approve, edit or reject.`;

const reply = (message) => wa.sendToOwner(message);
const say = (t) => reply(wa.text(t));

/** Change when a post goes out. NOW only applies to approved posts; MOVE keeps the post's status. */
async function movePost(id, when, now) {
  const p = loadProfile();
  const post = await one('SELECT id, status FROM gp_posts WHERE id=$1', [id]);
  if (!post) return say(`Post #${id} not found. Send STATUS to see post numbers.`);
  if (!['approved', 'pending_approval', 'awaiting_edit'].includes(post.status)) {
    return say(`Post #${id} is ${post.status.replace('_', ' ')}, so its time can't be changed.${post.status === 'failed' ? ` Send RETRY ${id} to try again.` : ''}`);
  }
  if (now && post.status !== 'approved') return say(`Post #${id} isn't approved yet. Approve it first, then send NOW ${id}.`);
  await q('UPDATE gp_posts SET scheduled_at=$2 WHERE id=$1', [id, when]);
  await logEvent('post_rescheduled', { id, at: when.toISOString() });
  if (now) return say(`🚀 Post #${id} will be published within 5 minutes.`);
  return say(`🕒 Post #${id} moved to ${fmt(when, p.timezone)}.${post.status === 'approved' ? '' : ' It still needs your approval.'}`);
}

/**
 * Making posts can take minutes (premium AI video). Such jobs run after the owner's message
 * lock is released, so taps on Approve/Edit buttons meanwhile are handled right away.
 * The 'plan' lock still keeps two planning runs from overlapping.
 */
function later(msg, fn) {
  if (msg && Array.isArray(msg.later)) { msg.later.push(fn); return null; }
  return fn();
}

function makingNote(what) {
  const av = require('../genai').available();
  return av.video ? `${what} (with AI video this takes 3–8 minutes; you can keep using me meanwhile)…` : `${what}…`;
}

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
  if (verb === 'scale') { const r = await ads.applyScale(id); return r.scaled || r.reason ? null : say(`Ad #${id} has no pending budget increase.`); }
  if (verb === 'noscale') { await ads.declineScale(id); return say(`👍 Ad #${id} keeps ${ads.money(camp.daily_budget, p.ads.currency)}/day.`); }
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
  const camps = await q("SELECT id, type, status, daily_budget, spend, leads FROM gp_campaigns WHERE status IN ('proposed','awaiting_budget','active') ORDER BY id");
  return `📋 *Status*
Waiting for your approval: ${pending.length ? pending.map((x) => `#${x.id}`).join(', ') : 'none'}
Scheduled:
${upcoming.length ? upcoming.map((x) => `• #${x.id} ${fmt(x.scheduled_at, p.timezone)}: ${(x.idea || '').slice(0, 50)}`).join('\n') : '• nothing yet'}
Ads:
${camps.length ? camps.map((x) => `• #${x.id} ${x.type} ${x.status}: ${ads.money(x.daily_budget, p.ads.currency)}/day, spent ${ads.money(x.spend, p.ads.currency)}, ${x.leads} leads`).join('\n') : '• none running'}`;
}

function parseBudget(textIn) {
  const nums = (String(textIn).replace(/,/g, '').match(/\d+(\.\d+)?/g) || []).map(Number);
  if (!nums.length) return null;
  const days = /day/i.test(textIn) && nums.length > 1 ? Math.round(nums[1]) : null;
  return { daily: nums[0], days };
}

/** "SOLD 2500" (as a reply to a lead alert) or "SOLD 2500 9876543210". */
async function onSold(t, msg) {
  const m = /^SOLD\s+(?:RS\.?|₹|INR)?\s*([\d,]+(?:\.\d+)?)\s*(.*)$/i.exec(t);
  if (!m) return say('Send it like this: SOLD 2500 (as a reply to my lead alert), or SOLD 2500 9876543210');
  const amount = Number(m[1].replace(/,/g, ''));
  const rest = m[2] || '';
  let leadId = null;
  if (msg?.context) leadId = (await one('SELECT lead_wa_id FROM gp_msg_map WHERE wamid=$1', [msg.context]))?.lead_wa_id || null;
  const phone = (rest.match(/\+?\d[\d\s-]{6,}/) || [''])[0].replace(/\D/g, '');
  if (!leadId && phone) {
    const lead = await one("SELECT wa_id FROM gp_leads WHERE wa_id=$1 OR wa_id LIKE '%' || $1 OR phone LIKE '%' || $1 ORDER BY last_seen DESC LIMIT 1", [phone.slice(-10)]);
    leadId = lead?.wa_id || null;
  }
  const p = loadProfile();
  const { lead } = await ads.recordSale({ amount, leadWaId: leadId, note: rest.replace(phone, '').trim() || null });
  const src = lead ? (lead.campaign_id ? `from ad #${lead.campaign_id}` : `from ${lead.source === 'form' ? 'a form' : 'an organic chat'}`) : 'not linked to a lead';
  return say(`🎉 Sale recorded: ${ads.money(amount, p.ads.currency)} ${lead ? `– ${lead.name || `+${lead.wa_id}`} ` : ''}(${src}).${lead ? '' : '\nTip: reply to my lead alert with SOLD so I can tell which ads bring sales.'}\nSend RESULTS to see your return on ad spend.`);
}

async function onOwnerMedia(msg) {
  const p = loadProfile();
  if (!['image', 'video'].includes(msg.media?.kind)) return say('I can use photos and videos. Send a photo with a caption to make a post.');
  await say(msg.media.caption ? `📸 Got it, making a ${msg.media.kind === 'video' ? 'reel' : 'post'} from this…` : '📥 Saving to your media library…');
  let stored;
  try {
    const file = await wa.downloadMedia(msg.media.id);
    stored = await media.store(file.buffer, file.mime);
  } catch (e) {
    await logEvent('upload_failed', { error: e.message });
    return say(`⚠️ I couldn't read that ${msg.media.kind}. Please send it again as a normal photo/video (not as a document).`);
  }
  const r = await content.ingestOwnerMedia({ url: stored.url, kind: stored.kind || msg.media.kind, caption: msg.media.caption });
  if (msg.media.caption && !r.created) await say(`Couldn't schedule it: ${r.note || 'no free slot'}`);
  return r || p;
}

async function onOwnerText(raw, msg = null) {
  const t = String(raw || '').trim();
  const upper = t.toUpperCase();
  const { report } = require('./report');

  if (['HELP', 'MENU', '?', 'HI', 'HELLO'].includes(upper)) return say(HELP);
  if (['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(upper)) return say("✅ You're all caught up. Reply STATUS to see what's scheduled.");
  if (upper === 'PLAN') {
    await say(makingNote('🧠 Planning your next posts'));
    return later(msg, async () => {
      const r = await content.planContent();
      return r.created ? null : say(`Nothing to plan: ${r.note}`);
    });
  }
  if (upper === 'STATUS') return say(await statusText());
  if (['AI', 'AI COST', 'AI SPEND', 'PREMIUM'].includes(upper)) return say(await require('../genai').spendText());
  if (upper === 'REPORT') return report();
  if (['BOOST', 'LEADS', 'SALES', 'ADS', 'LEAD', 'SALE'].includes(upper)) {
    const type = { BOOST: 'boost', LEADS: 'leads', LEAD: 'leads', SALES: 'sales', SALE: 'sales' }[upper] || null;
    await say('📣 Preparing an ad proposal…');
    const r = await ads.proposeCampaign({ type });
    return r.proposed || r.id ? null : say(`📣 ${r.reason}`);
  }
  if (upper === 'REEL' || upper === 'CAROUSEL' || upper === 'REELS' || upper === 'CAROUSELS') {
    const format = upper.startsWith('REEL') ? 'reel' : 'carousel';
    await say(format === 'reel' ? makingNote('🎬 Making a reel') : '🖼️ Making a carousel…');
    return later(msg, async () => {
      const r = await content.planContent({ count: 1, format });
      return r.created ? null : say(`Nothing to plan: ${r.note}`);
    });
  }
  if (upper === 'RESULTS' || upper === 'ROI' || upper === 'ROAS') {
    const p = loadProfile();
    return say(ads.salesText(await ads.salesSummary(30), p.ads.currency));
  }
  if (upper === 'CHECK ADS' || upper === 'CHECK') {
    await say('🔧 Checking your Meta ads setup (nothing will be spent)…');
    await ads.checkAds();
    return null;
  }
  if (/^SOLD\b/.test(upper)) return onSold(t, msg);
  if (upper === 'PAUSE' || upper === 'STOP ADS') {
    const n = await ads.pauseAll('Paused by owner on WhatsApp');
    return say(n ? `⏸️ Paused ${n} ad(s).` : 'No ads are running.');
  }
  let m = /^CANCEL\s*#?(\d+)$/.exec(upper);
  if (m) {
    const r = await q("UPDATE gp_posts SET status='rejected', decided_at=now() WHERE id=$1 AND status IN ('approved','pending_approval','awaiting_edit') RETURNING id", [m[1]]);
    return say(r.length ? `🗑️ Post #${m[1]} cancelled.` : `Post #${m[1]} can't be cancelled (already published or not found).`);
  }
  m = /^(?:NOW|POST NOW|PUBLISH)\s*#?(\d+)(?:\s+NOW)?$/.exec(upper) || /^(?:POST|PUBLISH)\s*#?(\d+)\s+NOW$/.exec(upper);
  if (m) return movePost(Number(m[1]), new Date(), true);
  m = /^(?:MOVE|RESCHEDULE|CHANGE TIME)\s*#?(\d+)\s+(?:TO\s+)?(.+)$/.exec(upper);
  if (m) {
    const tz = loadProfile().timezone;
    const when = parseWhen(m[2], tz);
    if (!when) return say(`I couldn't read "${m[2].toLowerCase()}" as a time. Try *MOVE ${m[1]} 3pm*, *MOVE ${m[1]} 15:30* or *MOVE ${m[1]} tomorrow 10am*.`);
    if (when.getTime() < Date.now() - 60e3) return say(`${fmt(when, tz)} has already passed. Send *NOW ${m[1]}* to publish it right away.`);
    return movePost(Number(m[1]), when, false);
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
  return later(msg, async () => {
    const r = await content.planContent({ brief: t, count: 1 });
    return r.created ? null : say(`Couldn't schedule it: ${r.note}`);
  });
}

async function handleOwner(msg) {
  await setState('owner_last_inbound', new Date().toISOString());
  const flushed = await wa.flushOutbox();
  const action = msg.action;
  const m = /^(post|ad):(approve|edit|reject|budget|scale|noscale):(\d+)$/.exec(action || '');
  if (m) return m[1] === 'post' ? onPostButton(m[2], Number(m[3])) : onAdButton(m[2], Number(m[3]));
  if (action && !msg.text) return flushed ? null : say(HELP);
  if (msg.media) return onOwnerMedia(msg);
  if (!msg.text || /^\[sent a /.test(msg.text)) return flushed ? null : say('I can read text, photos and videos. Reply HELP for commands.');
  if (flushed && ['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(String(msg.text).trim().toUpperCase())) return null;
  return onOwnerText(msg.text, msg);
}

// ---------- leads (customers messaging the business number) ----------

/** Lead alerts are remembered by message id so "SOLD 2500" as a reply links the sale to the lead. */
async function alertOwnerAboutLead(leadWaId, message) {
  const c = cfg();
  if (await wa.ownerWindowOpen()) {
    try {
      const id = await wa.send(c.ownerWa, message);
      if (id) await q('INSERT INTO gp_msg_map(wamid, lead_wa_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, leadWaId]);
      return;
    } catch { /* fall back to the queue */ }
  }
  await wa.sendToOwner(message);
}

const LEAD_SCHEMA = obj({
  reply: { type: 'string', description: 'WhatsApp reply to the customer, short and friendly' },
  qualified: { type: 'boolean', description: 'true if the customer shows clear buying intent or asked for booking/price/order' },
  needs_human: { type: 'boolean', description: 'true if the owner must step in (complaint, custom request, question not answered by the profile)' },
  summary: { type: 'string', description: 'one line for the owner: who they are and what they want' },
});

async function handleLead(msg) {
  const p = loadProfile();
  const text = msg.text || `[${msg.type}]`;
  // Click-to-WhatsApp ads tell us which ad brought this person (first message only).
  let campaignId = null;
  if (msg.referral?.source_id) {
    const camp = await one(
      "SELECT id FROM gp_campaigns WHERE meta_ad_ids ? $1 OR meta_ad_id=$1 OR meta_campaign_id=$1 ORDER BY id DESC LIMIT 1",
      [msg.referral.source_id],
    );
    campaignId = camp?.id || null;
  }
  await q(
    `INSERT INTO gp_leads(wa_id, name, source, campaign_id, ad_id, ctwa_clid) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT (wa_id) DO UPDATE SET last_seen=now(), name=COALESCE(EXCLUDED.name, gp_leads.name),
       source=CASE WHEN EXCLUDED.source='ad' THEN 'ad' ELSE gp_leads.source END,
       campaign_id=COALESCE(EXCLUDED.campaign_id, gp_leads.campaign_id), ad_id=COALESCE(EXCLUDED.ad_id, gp_leads.ad_id),
       ctwa_clid=COALESCE(EXCLUDED.ctwa_clid, gp_leads.ctwa_clid)`,
    [msg.from, msg.name, msg.referral ? 'ad' : 'organic', campaignId, msg.referral?.source_id || null, msg.referral?.ctwa_clid || null],
  );
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [msg.from, 'user', text]);
  if (!p.lead_autoreply) {
    await alertOwnerAboutLead(msg.from, wa.text(`💬 New message from ${msg.name || ''} +${msg.from}:\n${text}\n\nReply "SOLD 2500" to this message when they buy.`));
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
    const fromAd = lead.campaign_id ? ` (from ad #${lead.campaign_id})` : '';
    await alertOwnerAboutLead(msg.from, wa.text(`${out.needs_human ? '🙋 Needs you' : '🔥 Hot lead'}${fromAd}: ${msg.name || ''} +${msg.from}\n${out.summary}\n\nLast message: "${text.slice(0, 200)}"\nChat: https://wa.me/${msg.from}\n\nWhen they buy, reply to this message: SOLD <amount>`));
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
      // Messages from the same person are handled one at a time, in order.
      if (msg.from === c.ownerWa) {
        msg.later = [];
        await withLock('owner', () => handleOwner(msg));
        for (const job of msg.later.splice(0)) await job();
      } else {
        await withLock(`lead:${msg.from}`, () => handleLead(msg));
      }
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

module.exports = { handleWebhook, verifyWebhook, parseBudget, HELP, onSold };

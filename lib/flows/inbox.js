'use strict';
// Incoming WhatsApp messages: owner approvals/commands and customer leads.
const { cfg, loadProfile } = require('../config');
const { q, one, getState, setState, logEvent, withLock } = require('../db');
const { askJSON, obj } = require('../claude');
const wa = require('../whatsapp');
const { fmt, parseWhen } = require('../time');
const content = require('./content');
const ads = require('./ads');
const { businessContext } = require('./content');
const media = require('../media');
const ui = require('./ownerui');
const connect = require('./connect');

const HELP = `🤖 *GrowthPilot help*
Send *Menu* (or Hi) for a tap menu. You can also just type what you want, e.g.:
• "make a post about our AI voice agent for clinics"
• "move today's evening post to 8pm"
• "post tomorrow's post now" · "cancel the clinic post"
• "how many leads this week?" · "stop all ads"

✏️ *To change a post*, swipe-reply to its message and type a time ("3pm", "tomorrow 11am", "now"), "cancel", "approve" or what to change ("make it shorter").

💬 *To answer a customer*, swipe-reply to any message about them and type your answer: it goes from your business number, and the AI stays quiet in that chat for 12 hours. Send *Chats* to see recent customer chats.

📸 Send a photo or video → saved for posts (add a caption to post it right away)

🎙️ *Voice messages work too*, in English, Telugu or Hindi: say what you want ("make a reel about our voice agent for clinics", "approve", "post it now"). I show what I heard first. Customers can send voice notes as well: the AI reads them and replies.

Short commands still work: PLAN, REEL, CAROUSEL, STATUS, REPORT, RESULTS, BOOST, LEADS, SALES, CHECK ADS, WA STATUS, TEMPLATE, PAUSE, AI, SOLD 2500 (reply to a lead alert), and with post numbers: MOVE 12 3pm, NOW 12, CANCEL 12, RETRY 12.
Ads always wait for you to approve the budget.`;

const reply = (message) => wa.sendToOwner(message);
const say = (t) => reply(wa.text(t));
const sayAbout = (postId, t) => reply(wa.about(wa.text(t), postId));

const OPEN = ['pending_approval', 'awaiting_edit', 'approved'];

/** Change when a post goes out. "now" also approves a post that is waiting for approval. */
async function movePost(id, when, now) {
  const p = loadProfile();
  const post = await one('SELECT * FROM gp_posts WHERE id=$1', [id]);
  if (!post) return say('I couldn\'t find that post. Tap *What\'s scheduled* in the menu to see your posts.');
  const name = ui.topic(post);
  if (!OPEN.includes(post.status)) {
    if (post.status === 'failed') return onPostButton('open', id);
    return sayAbout(id, `"${name}" is ${ui.STATUS[post.status] || post.status}, so its time can't be changed.`);
  }
  if (now) {
    await q("UPDATE gp_posts SET status='approved', decided_at=coalesce(decided_at, now()), scheduled_at=now() WHERE id=$1", [id]);
    await logEvent('post_rescheduled', { id, at: 'now' });
    return sayAbout(id, `🚀 "${name}" will be posted within 5 minutes. I'll send you the links when it's live.`);
  }
  await q('UPDATE gp_posts SET scheduled_at=$2 WHERE id=$1', [id, when]);
  await logEvent('post_rescheduled', { id, at: when.toISOString() });
  if (post.status === 'approved') return sayAbout(id, `🕒 "${name}" now goes out ${ui.when(when, p.timezone)}.`);
  return reply(wa.about(wa.buttons({
    body: `🕒 "${name}" moved to ${ui.when(when, p.timezone)}. It still needs your approval.`,
    buttons: [{ id: `post:approve:${id}`, title: '✅ Approve' }, { id: `post:open:${id}`, title: '👀 See post' }],
  }), id));
}

async function approveAll() {
  const p = loadProfile();
  const rows = await q(
    `UPDATE gp_posts SET status='approved', decided_at=now(), scheduled_at=greatest(scheduled_at, now())
     WHERE status='pending_approval' AND scheduled_at > now() - interval '24 hours' RETURNING *`,
  );
  if (!rows.length) return say('✅ Nothing is waiting for approval.');
  rows.sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at));
  return say(`✅ Approved ${rows.length} post${rows.length > 1 ? 's' : ''}:\n${rows.map((x) => `• ${ui.label(x, p.timezone)}`).join('\n')}`);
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

async function onPostButton(verb, id, extra = null, msg = null) {
  const p = loadProfile();
  if (verb === 'approveall') return approveAll();
  const post = await one('SELECT * FROM gp_posts WHERE id=$1', [id]);
  if (!post) return say('I couldn\'t find that post. Tap *What\'s scheduled* in the menu to see your posts.');
  const name = ui.topic(post);
  if (verb === 'open') {
    if (['pending_approval', 'awaiting_edit'].includes(post.status)) return reply(content.approvalMessages(post, p).slice(-1));
    if (['approved', 'failed'].includes(post.status)) return reply(ui.scheduledCard(post, p));
    if (post.status === 'published') return reply(ui.postedNotice(post, p));
    return sayAbout(id, `"${name}" is ${ui.STATUS[post.status] || post.status}.`);
  }
  if (verb === 'retry') {
    const r = await q("UPDATE gp_posts SET status='approved', error=NULL, scheduled_at=now() WHERE id=$1 AND status='failed' RETURNING id", [id]);
    return sayAbout(id, r.length ? `🔁 Trying "${name}" again within 5 minutes.` : `"${name}" is ${ui.STATUS[post.status] || post.status}, nothing to retry.`);
  }
  if (verb === 'reject') {
    if (![...OPEN, 'failed'].includes(post.status)) return sayAbout(id, `"${name}" is ${ui.STATUS[post.status] || post.status}, so it can't be cancelled.`);
    await q("UPDATE gp_posts SET status='rejected', decided_at=now() WHERE id=$1", [id]);
    return reply(wa.buttons({ body: `❌ Skipped: "${name}". It won't be posted.`, buttons: [{ id: 'menu:plan', title: '🧠 Make new posts' }, { id: 'menu:status', title: '📋 See posts' }] }));
  }
  if (!OPEN.includes(post.status)) {
    if (post.status === 'failed') return reply(ui.scheduledCard(post, p));
    return sayAbout(id, `"${name}" is already ${ui.STATUS[post.status] || post.status}.`);
  }
  if (verb === 'approve') {
    if (post.status === 'approved') return sayAbout(id, `"${name}" is already approved for ${ui.when(post.scheduled_at, p.timezone)}.`);
    const when = new Date(post.scheduled_at) < new Date() ? new Date() : new Date(post.scheduled_at);
    await q("UPDATE gp_posts SET status='approved', decided_at=now(), scheduled_at=$2 WHERE id=$1", [id, when]);
    return sayAbout(id, `✅ Approved: "${name}" goes live ${ui.when(when, p.timezone)}. I'll send you the links when it's posted.`);
  }
  if (verb === 'edit') {
    await q("UPDATE gp_posts SET status='pending_approval' WHERE status='awaiting_edit'");
    await q("UPDATE gp_posts SET status='awaiting_edit' WHERE id=$1", [id]);
    return sayAbout(id, `✏️ What should I change in "${name}"? e.g. "shorter", "mention our free demo", "write it in Telugu".`);
  }
  if (verb === 'time') return reply(ui.timePicker(post, p));
  if (verb === 'more') return reply(ui.moreList(post));
  if (verb === 'now') return movePost(id, new Date(), true);
  if (verb === 'at') {
    const when = new Date(Number(extra) * 60e3);
    if (!(when.getTime() > Date.now() - 60e3)) return reply(ui.timePicker(post, p));
    return movePost(id, when, false);
  }
  if (verb === 'typetime') {
    await setState('owner_awaiting_time', String(id));
    return sayAbout(id, `⌨️ Type the new time for "${name}", e.g. 4:15pm, 18:45 or tomorrow 11am.`);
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

const MENU_COMMANDS = {
  plan: 'PLAN', reel: 'REEL', carousel: 'CAROUSEL', status: 'STATUS', report: 'REPORT', results: 'RESULTS',
  leads: 'LEADS', sales: 'SALES', boost: 'BOOST', help: 'HELP', open: 'MENU', checkads: 'CHECK ADS', ai: 'AI',
};

async function onMenuButton(key, msg) {
  if (key === 'pause') {
    return reply(wa.buttons({ body: '⏸️ Pause all running ads now?', buttons: [{ id: 'menu:pauseyes', title: '⏸️ Yes, pause all' }, { id: 'menu:open', title: 'No, keep them' }] }));
  }
  if (key === 'pauseyes') return onOwnerText('PAUSE', msg);
  if (key === 'chats') return chatsList();
  if (key === 'idea') {
    const t = await getState('owner_last_text');
    await setState('owner_last_text', '');
    if (!t) return say('💡 Send me the idea again and I\'ll turn it into a post.');
    return newPostFromIdea(t, msg);
  }
  if (MENU_COMMANDS[key]) return onOwnerText(MENU_COMMANDS[key], msg);
  return reply(ui.menu());
}

// ---------- owner: text ----------

async function adsLine() {
  const p = loadProfile();
  const camps = await q("SELECT id, type, status, daily_budget, spend, leads FROM gp_campaigns WHERE status IN ('proposed','awaiting_budget','active') ORDER BY id");
  if (!camps.length) return null;
  return `📣 *Ads*\n${camps.map((x) => `• #${x.id} ${x.type} ${x.status}: ${ads.money(x.daily_budget, p.ads.currency)}/day, spent ${ads.money(x.spend, p.ads.currency)}, ${x.leads} leads`).join('\n')}`;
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

async function newPostFromIdea(t, msg) {
  await say('💡 Got it, turning that into a post…');
  return later(msg, async () => {
    const r = await content.planContent({ brief: t, count: 1 });
    return r.created ? null : say(`Couldn't schedule it: ${r.note}`);
  });
}

// ---------- owner: plain language ----------

const INTENTS = [
  'new_post', 'move_post', 'post_now', 'cancel_post', 'approve_post', 'edit_post', 'approve_all', 'show_posts', 'menu',
  'plan_posts', 'make_reel', 'make_carousel', 'today_numbers', 'results', 'pause_ads', 'boost', 'leads_ad', 'sales_ad',
  'check_ads', 'ai_spend', 'question', 'unclear',
];

const INTENT_SCHEMA = obj({
  intent: { type: 'string', enum: INTENTS, description: 'What the owner wants' },
  post_ids: { type: 'array', items: { type: 'integer' }, description: 'Ids of the posts they mean (from the list). Several if it is ambiguous, empty if none.' },
  when: { type: 'string', description: 'For move_post: the new time exactly as the owner said it, e.g. "3pm", "tomorrow 10am", "8:30 pm". Else empty.' },
  instruction: { type: 'string', description: 'For edit_post: the change. For new_post: the idea, in the owner\'s words. Else empty.' },
  answer: { type: 'string', description: 'For question: a short helpful answer (max 60 words) about using GrowthPilot. Else empty.' },
});

async function understand(t, contextPost) {
  const p = loadProfile();
  const posts = await q(
    `SELECT * FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved','failed') OR (status='published' AND published_at > now() - interval '3 days')
     ORDER BY scheduled_at LIMIT 25`,
  );
  const listText = posts.map((x) => `id ${x.id}: ${ui.when(x.scheduled_at, p.timezone)} · ${x.format} · ${x.status} · ${ui.topic(x, 80)}`).join('\n') || '(no posts)';
  return askJSON({
    system: `You route WhatsApp messages from the owner of "${p.name}" to actions in GrowthPilot, their social media assistant.
GrowthPilot makes posts for Facebook and Instagram, schedules them, and runs Meta ads after the owner approves a budget.
Pick the single best intent. Use new_post only when the owner describes something to post about. If the message is too vague to act on, use unclear.
Times: keep the owner's words in "when"; do not convert them. "now"/"right away" means post_now.
"Today's evening post" means the post scheduled later today, and so on: match by day, time and topic.`,
    prompt: `Now: ${ui.when(new Date(), p.timezone)} (${p.timezone}).
Posts:
${listText}
${contextPost ? `\nThe owner is replying to the message about post id ${contextPost.id}, so "it/this/the post" means that post.` : ''}
Owner's message: "${t}"`,
    schema: INTENT_SCHEMA,
    maxTokens: 2000,
  });
}

/** Find the post the owner means; ask with a list when it's ambiguous. Returns a post, or null after asking. */
async function pickPost(ids, contextPost, verb, extra = null) {
  if (contextPost) return contextPost;
  const p = loadProfile();
  const allowed = verb === 'open' ? null : (verb === 'reject' ? [...OPEN, 'failed'] : OPEN);
  let posts = ids.length ? await q('SELECT * FROM gp_posts WHERE id = ANY($1::int[]) ORDER BY scheduled_at', [ids]) : [];
  if (allowed) posts = posts.filter((x) => allowed.includes(x.status));
  if (!posts.length && !ids.length) {
    const open = await q("SELECT * FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved') ORDER BY scheduled_at LIMIT 10");
    if (open.length === 1) return open[0];
    posts = open;
  }
  if (posts.length === 1) return posts[0];
  if (!posts.length) {
    await reply(wa.buttons({ body: 'I couldn\'t find that post among your scheduled posts.', buttons: [{ id: 'menu:status', title: '📋 See posts' }] }));
    return null;
  }
  await reply(wa.list({
    body: 'Which post do you mean?',
    button: 'Choose post',
    sections: [{ title: 'Posts', rows: posts.slice(0, 10).map((x) => ({ id: `post:${verb}:${x.id}${extra != null ? `:${extra}` : ''}`, title: ui.when(x.scheduled_at, p.timezone), description: ui.topic(x, 70) })) }],
  }));
  return null;
}

/** A reply to a post's message: understand simple answers without asking Claude. */
function quickPostReply(t, tz) {
  const s = t.trim().toLowerCase().replace(/[.!]+$/, '');
  if (/^(post )?(it )?(now|right now|immediately|asap)$|^post (it )?now$/.test(s)) return { verb: 'now' };
  if (/^(cancel|skip|delete|remove|reject|don'?t post( it)?|no)$/.test(s)) return { verb: 'reject' };
  if (/^(ok|okay|yes|approve|approved|good|go|go ahead|👍|✅|fine|post it)$/.test(s)) return { verb: 'approve' };
  if (/^(change time|change the time|reschedule|time)$/.test(s)) return { verb: 'time' };
  const at = parseWhen(s.replace(/^(at|to|move( it)?( to)?|post( it)?( at)?|reschedule( to)?)\s+/, ''), tz);
  if (at) return { verb: 'at', at };
  return null;
}

async function onPlainText(t, msg, contextPost) {
  const p = loadProfile();
  let r;
  try {
    r = await understand(t, contextPost);
  } catch (e) {
    await logEvent('intent_failed', { error: e.message });
    r = { intent: 'unclear', post_ids: [], when: '', instruction: '', answer: '' };
  }
  const ids = r.post_ids || [];
  const cmd = {
    show_posts: 'STATUS', menu: 'MENU', plan_posts: 'PLAN', make_reel: 'REEL', make_carousel: 'CAROUSEL', today_numbers: 'REPORT',
    results: 'RESULTS', boost: 'BOOST', leads_ad: 'LEADS', sales_ad: 'SALES', check_ads: 'CHECK ADS', ai_spend: 'AI',
  }[r.intent];
  if (cmd) return onOwnerText(cmd, msg);
  switch (r.intent) {
    case 'new_post':
      if (contextPost) break; // "make it about X" on a post's message is an edit, handled below
      return newPostFromIdea(t, msg);
    case 'approve_all': return approveAll();
    case 'pause_ads': return onMenuButton('pause', msg);
    case 'question':
      return reply(wa.buttons({ body: r.answer || 'Tap Menu to see what I can do.', buttons: [{ id: 'menu:open', title: '📋 Menu' }] }));
    case 'move_post': {
      const at = parseWhen(r.when, p.timezone);
      if (at && at.getTime() < Date.now() - 60e3) return say(`${ui.when(at, p.timezone)} has already passed. Say "post it now" to publish it right away.`);
      const post = await pickPost(ids, contextPost, at ? 'at' : 'time', at ? Math.round(at.getTime() / 60e3) : null);
      if (!post) return null;
      return at ? movePost(post.id, at, false) : onPostButton('time', post.id);
    }
    case 'post_now': {
      const post = await pickPost(ids, contextPost, 'now');
      return post ? movePost(post.id, new Date(), true) : null;
    }
    case 'approve_post': {
      const post = await pickPost(ids, contextPost, 'approve');
      return post ? onPostButton('approve', post.id) : null;
    }
    case 'cancel_post': {
      const post = await pickPost(ids, contextPost, 'reject');
      if (!post) return null;
      if (contextPost) return onPostButton('reject', post.id);
      return reply(wa.about(wa.buttons({
        body: `Skip "${ui.topic(post)}" (${ui.when(post.scheduled_at, p.timezone)})? It won't be posted.`,
        buttons: [{ id: `post:reject:${post.id}`, title: '❌ Yes, skip it' }, { id: `post:open:${post.id}`, title: 'No, keep it' }],
      }), post.id));
    }
    case 'edit_post': break;
    default:
      if (contextPost && r.intent !== 'unclear') break;
      if (contextPost) {
        return reply(wa.about(wa.buttons({
          body: `What should I do with "${ui.topic(contextPost)}"? You can also reply with a time (e.g. 3pm), "now", "cancel" or the change you want ("make it shorter").`,
          buttons: [{ id: `post:time:${contextPost.id}`, title: '🕒 Change time' }, { id: `post:more:${contextPost.id}`, title: '⋯ More' }],
        }), contextPost.id));
      }
      await setState('owner_last_text', t.slice(0, 1000));
      return reply(wa.buttons({
        body: 'I\'m not sure what you\'d like me to do. Should I turn your message into a new post?',
        buttons: [{ id: 'menu:idea', title: '💡 Make it a post' }, { id: 'menu:open', title: '📋 Show menu' }],
      }));
  }
  // edit_post (or anything else said about a specific post)
  const post = await pickPost(ids, contextPost, 'edit');
  if (!post) return null;
  if (!OPEN.includes(post.status)) return sayAbout(post.id, `"${ui.topic(post)}" is ${ui.STATUS[post.status] || post.status}, so it can't be changed.`);
  await q("UPDATE gp_posts SET status='awaiting_edit' WHERE id=$1", [post.id]);
  await sayAbout(post.id, `✏️ Updating "${ui.topic(post)}"… I'll send the new version for approval.`);
  return later(msg, () => content.rewritePost(post, r.instruction || t));
}

async function onOwnerText(raw, msg = null) {
  const t = String(raw || '').trim();
  // "wa_status", "wa-status" and "WA  STATUS" all mean WA STATUS.
  const upper = t.toUpperCase().replace(/[.!]+$/, '').replace(/_/g, ' ').replace(/(?<=[A-Z])-(?=[A-Z])/g, ' ').replace(/\s+/g, ' ').trim();
  const { report } = require('./report');

  if (['MENU', 'HI', 'HELLO', 'HEY', 'HAI', 'START', 'NAMASTE'].includes(upper)) return reply(ui.menu());
  if (['HELP', '?', 'COMMANDS'].includes(upper)) return reply(wa.buttons({ body: HELP, buttons: [{ id: 'menu:open', title: '📋 Menu' }] }));
  if (['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(upper) && !msg?.context) return reply(wa.buttons({ body: "✅ You're all caught up.", buttons: [{ id: 'menu:status', title: '📋 See posts' }, { id: 'menu:open', title: 'Menu' }] }));
  if (upper === 'PLAN') {
    await say(makingNote('🧠 Planning your next posts'));
    return later(msg, async () => {
      const r = await content.planContent();
      return r.created ? null : say(`Nothing to plan: ${r.note}`);
    });
  }
  if (upper === 'STATUS') {
    await reply(await ui.scheduleList());
    const a = await adsLine();
    return a ? say(a) : null;
  }
  if (['AI', 'AI COST', 'AI SPEND', 'PREMIUM'].includes(upper)) return say(await require('../genai').spendText());
  if (upper === 'REPORT') return report();
  if (['CHATS', 'CUSTOMERS', 'ENQUIRIES', 'INBOX'].includes(upper)) return chatsList();
  if (upper === 'CONNECT' || upper === 'CONNECT WHATSAPP') return say(await connect.connectLink());
  if (['WA STATUS', 'WHATSAPP STATUS', 'CHECK WHATSAPP'].includes(upper)) return say(await connect.whatsappStatus());
  if (upper === 'TEMPLATE' || upper === 'TEMPLATE NEW') return say(await connect.createTemplate({ fresh: upper === 'TEMPLATE NEW' }));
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
  if (upper === 'APPROVE ALL') return approveAll();
  let m = /^CANCEL\s*#?(\d+)$/.exec(upper);
  if (m) return onPostButton('reject', Number(m[1]));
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
  if (m) return onPostButton('retry', Number(m[1]));

  // A swipe-reply to one of my messages about a customer: send it to them.
  if (msg?.context) {
    const leadRef = await one('SELECT lead_wa_id FROM gp_msg_map WHERE wamid=$1', [msg.context]);
    if (leadRef) return replyToLead(leadRef.lead_wa_id, t);
  }

  // A swipe-reply to one of my messages about a post.
  const tz = loadProfile().timezone;
  const ref = msg?.context ? await one('SELECT post_id FROM gp_msg_ref WHERE wamid=$1', [msg.context]) : null;
  const contextPost = ref ? await one('SELECT * FROM gp_posts WHERE id=$1', [ref.post_id]) : null;
  if (contextPost) {
    await setState('owner_awaiting_time', '');
    const quick = quickPostReply(t, tz);
    if (quick?.verb === 'at') {
      if (quick.at.getTime() < Date.now() - 60e3) return sayAbout(contextPost.id, `${ui.when(quick.at, tz)} has already passed. Reply "now" to post it right away.`);
      return movePost(contextPost.id, quick.at, false);
    }
    if (quick?.verb === 'now') return movePost(contextPost.id, new Date(), true);
    if (quick) return onPostButton(quick.verb, contextPost.id);
    return onPlainText(t, msg, contextPost);
  }

  // Waiting for a typed time ("Another time" in the time picker).
  const awaitingTime = await getState('owner_awaiting_time');
  if (awaitingTime) {
    const at = parseWhen(t.replace(/^(at|to)\s+/i, ''), tz);
    if (at) {
      await setState('owner_awaiting_time', '');
      if (at.getTime() < Date.now() - 60e3) return say(`${ui.when(at, tz)} has already passed. Try a later time, or reply "now".`);
      return movePost(Number(awaitingTime), at, false);
    }
    if (/^(now|post now|right now)$/i.test(t)) {
      await setState('owner_awaiting_time', '');
      return movePost(Number(awaitingTime), new Date(), true);
    }
    if (t.length <= 15) return say('I couldn\'t read that time. Try 4:15pm, 18:45 or tomorrow 11am.');
    await setState('owner_awaiting_time', '');
  }

  // A pending edit or budget change takes the free text.
  const editing = await one("SELECT * FROM gp_posts WHERE status='awaiting_edit' ORDER BY id DESC LIMIT 1");
  if (editing) {
    await sayAbout(editing.id, `✏️ Updating "${ui.topic(editing)}"…`);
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

  if (t.length < 3) return reply(ui.menu());
  // Anything else: work out what the owner means.
  return onPlainText(t, msg, null);
}

/**
 * A voice note becomes text, so it works exactly like a typed message (owner commands, customer
 * questions). Returns false when it can't be understood (no key, too quiet, error).
 */
async function hearVoiceNote(msg) {
  if (msg.media?.kind !== 'audio') return true;
  const c = cfg();
  if (loadProfile().voice_messages === false || !c.elevenApiKey) return false;
  try {
    const file = await wa.downloadMedia(msg.media.id);
    const heard = await require('../genai').transcribeAudio({ buffer: file.buffer, mime: file.mime || msg.media.mime });
    if (!heard.text) return false;
    msg.text = heard.text;
    msg.voiceNote = true;
    msg.media = null;
    return true;
  } catch (e) {
    await logEvent('voice_note_failed', { from: msg.from === c.ownerWa ? 'owner' : 'lead', error: e.message.slice(0, 300) });
    return false;
  }
}

async function handleOwner(msg) {
  await setState('owner_last_inbound', new Date().toISOString());
  if (msg.media?.kind === 'audio') {
    if (!(await hearVoiceNote(msg))) {
      return say(cfg().elevenApiKey && loadProfile().voice_messages !== false
        ? "🎙️ I couldn't make out that voice message. Please try again a little closer to the phone, or type it."
        : '🎙️ Voice messages need ELEVENLABS_API_KEY (and "voice_messages": true). Please type it for now.');
    }
    // Show what was understood before acting on it, so a misheard word is caught.
    await say(`🎙️ I heard: "${msg.text.slice(0, 500)}"`);
  }
  const flushed = await wa.flushOutbox();
  const action = msg.action;
  const m = /^(post|ad):([a-z]+):(\d+)(?::(\d+))?$/.exec(action || '');
  if (m) return m[1] === 'post' ? onPostButton(m[2], Number(m[3]), m[4] || null, msg) : onAdButton(m[2], Number(m[3]));
  const ml = /^lead:([a-z]+):(\d+)$/.exec(action || '');
  if (ml) return onLeadButton(ml[1], ml[2]);
  const mm = /^menu:([a-z]+)$/.exec(action || '');
  if (mm) return onMenuButton(mm[1], msg);
  if (action && !msg.text) return flushed ? null : reply(ui.menu());
  if (msg.media) return onOwnerMedia(msg);
  if (!msg.text || /^\[sent a /.test(msg.text)) return flushed ? null : say('I can read text, photos and videos. Send *Menu* to see what I can do.');
  if (flushed && ['OK', 'SHOW UPDATES', 'SHOW', 'YES'].includes(String(msg.text).trim().toUpperCase())) return null;
  return onOwnerText(msg.text, msg);
}

// ---------- leads (customers messaging the business number) ----------

/**
 * Optional: the AI's reply also as a voice note in the owner's cloned voice (profile.voice_replies).
 * The text reply is always sent first, so a failure here never leaves the customer without an answer.
 * The first voice reply to each customer is preceded by the disclosure that it is an AI voice.
 */
async function voiceReply(msg, lead, replyText, p) {
  if (!p.voice_replies) return;
  if ((p.voice_reply_when || 'voice') !== 'always' && !msg.voiceNote) return;
  const genai = require('../genai');
  if (!genai.available(p).voice) return;
  try {
    if (!lead.voice_disclosed && p.voice_reply_disclosure !== '') {
      await wa.send(msg.from, wa.text(p.voice_reply_disclosure || "🎙️ Our voice replies are made by an AI assistant."));
      await q('UPDATE gp_leads SET voice_disclosed=true WHERE wa_id=$1', [msg.from]);
    }
    const vo = await genai.voiceover({ text: replyText, voiceId: p.creative.voice_id, style: 'natural' });
    const note = await media.voiceNote(vo.url);
    await wa.send(msg.from, wa.audio(note.url));
  } catch (e) {
    await logEvent('voice_reply_failed', { wa_id: msg.from, error: e.message.slice(0, 300) });
  }
}

const leadName = (lead, waId) => (lead?.name ? `${lead.name} (+${waId})` : `+${waId}`);
const AI_PAUSE_HOURS = 12;

function leadButtons(waId, paused) {
  return [
    paused ? { id: `lead:resume:${waId}`, title: '🤖 Let AI reply' } : { id: `lead:pause:${waId}`, title: '✋ I\'ll take over' },
    { id: `lead:chat:${waId}`, title: '📜 Full chat' },
  ];
}

/** Messages about a customer are remembered, so a swipe-reply goes to them (and "SOLD 2500" links the sale). */
async function alertOwnerAboutLead(leadWaId, message) {
  await wa.sendToOwner(wa.aboutLead(message, leadWaId));
}

const LEAD_SCHEMA = obj({
  reply: { type: 'string', description: 'WhatsApp reply to the customer, short and friendly' },
  qualified: { type: 'boolean', description: 'true if the customer shows clear buying intent or asked for booking/price/order' },
  needs_human: { type: 'boolean', description: 'true if the owner must step in (complaint, custom request, question not answered by the profile)' },
  summary: { type: 'string', description: 'one line for the owner: who they are and what they want' },
});

async function handleLead(msg) {
  const p = loadProfile();
  // A customer's voice note is read like a text message (the owner sees it marked 🎤).
  if (msg.media?.kind === 'audio' && (await hearVoiceNote(msg))) msg.text = `🎤 ${msg.text}`;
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
  const contact = await one('SELECT name FROM gp_contacts WHERE wa_id=$1 AND NOT removed AND name IS NOT NULL', [msg.from]);
  const saved = await one(
    `INSERT INTO gp_leads(wa_id, name, source, campaign_id, ad_id, ctwa_clid) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT (wa_id) DO UPDATE SET last_seen=now(), name=COALESCE(EXCLUDED.name, gp_leads.name),
       source=CASE WHEN EXCLUDED.source='ad' THEN 'ad' ELSE gp_leads.source END,
       campaign_id=COALESCE(EXCLUDED.campaign_id, gp_leads.campaign_id), ad_id=COALESCE(EXCLUDED.ad_id, gp_leads.ad_id),
       ctwa_clid=COALESCE(EXCLUDED.ctwa_clid, gp_leads.ctwa_clid)
     RETURNING *, (xmax = 0) AS is_new`,
    [msg.from, contact?.name || msg.name, msg.referral ? 'ad' : 'organic', campaignId, msg.referral?.source_id || null, msg.referral?.ctwa_clid || null],
  );
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [msg.from, 'user', text]);
  const who = leadName(saved, msg.from);
  const fromAd = saved.campaign_id ? ` (from ad #${saved.campaign_id})` : '';
  const paused = saved.ai_paused_until && new Date(saved.ai_paused_until) > new Date();
  if (!p.lead_autoreply || paused) {
    // On the WhatsApp Business app the owner already sees this chat on their phone.
    if ((await wa.connection()).appOnboarding) return;
    // The owner is answering this chat: pass every message on, ready for a swipe-reply.
    await alertOwnerAboutLead(msg.from, wa.buttons({
      body: `💬 ${who}${fromAd}:\n"${text.slice(0, 700)}"\n\nSwipe-reply to this message to answer from your business number.${paused ? ' (AI is paused for this chat.)' : ''}\nWhen they buy, reply: SOLD <amount>`,
      buttons: p.lead_autoreply ? leadButtons(msg.from, true) : [{ id: `lead:chat:${msg.from}`, title: '📜 Full chat' }],
    }));
    return;
  }
  const history = (await q('SELECT role, text FROM gp_lead_messages WHERE wa_id=$1 ORDER BY created_at DESC, id DESC LIMIT 12', [msg.from])).reverse();
  const out = await askJSON({
    system: `You answer WhatsApp messages for "${p.name}". Voice: ${p.tone}. Reply in the customer's language.
Use ONLY the business profile for facts (prices, timings, offers, location). If you don't know, say the owner will reply shortly.
Goal: help the customer and move them toward a booking/order/visit. Ask at most one question per message. Keep replies under 60 words. Never promise discounts that are not in the profile.
Messages marked "Owner" were written by the business owner personally: stay consistent with them.
Customer messages starting with 🎤 were voice notes (transcribed). If a message is just "[sent a voice message]", it could not be heard: kindly ask them to type it.`,
    prompt: `Business profile:\n${businessContext(p)}\n\nConversation (oldest first):\n${history.map((h) => `${{ user: 'Customer', owner: 'Owner' }[h.role] || 'You'}: ${h.text}`).join('\n')}\n\nWrite the next reply.`,
    schema: LEAD_SCHEMA,
    maxTokens: 4000,
  });
  await wa.send(msg.from, wa.text(out.reply));
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [msg.from, 'assistant', out.reply]);
  await voiceReply(msg, saved, out.reply, p);
  const lead = await one('UPDATE gp_leads SET summary=$2, qualified = qualified OR $3 WHERE wa_id=$1 RETURNING *', [msg.from, out.summary, out.qualified]);
  const hot = (out.qualified || out.needs_human) && !lead.owner_notified;
  if (!saved.is_new && !hot) return;
  if (hot) await q('UPDATE gp_leads SET owner_notified=true WHERE wa_id=$1', [msg.from]);
  const head = hot ? `${out.needs_human ? '🙋 Needs you' : '🔥 Hot lead'}${fromAd}: ${who}` : `🆕 New enquiry${fromAd}: ${who}`;
  await alertOwnerAboutLead(msg.from, wa.buttons({
    body: `${head}\n${out.summary}\n\nThey wrote: "${text.slice(0, 300)}"\n🤖 AI replied: "${out.reply.slice(0, 300)}"\n\nSwipe-reply to this message to answer them yourself from your business number.\nWhen they buy, reply: SOLD <amount>`,
    buttons: leadButtons(msg.from, false),
  }));
}

/** The owner's swipe-reply to a message about a customer: send it to the customer from the business number. */
async function replyToLead(waId, t) {
  const lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [waId]);
  const who = leadName(lead, waId);
  try {
    await wa.send(waId, wa.text(t));
  } catch (e) {
    if (wa.isWindowError(e)) {
      return say(`⚠️ I couldn't send that to ${who}: WhatsApp only allows replies within 24 hours of the customer's last message. Call them, or wait until they write again.`);
    }
    throw e;
  }
  await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [waId, 'owner', t]);
  await q(`UPDATE gp_leads SET ai_paused_until = now() + interval '${AI_PAUSE_HOURS} hours' WHERE wa_id=$1`, [waId]);
  return reply(wa.aboutLead(wa.buttons({
    body: `✉️ Sent to ${who}.\nThe AI stays quiet in this chat for ${AI_PAUSE_HOURS} hours, and their replies come to you here.`,
    buttons: leadButtons(waId, true),
  }), waId));
}

async function chatView(waId) {
  const lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [waId]);
  if (!lead) return say('I couldn\'t find that chat.');
  const msgs = (await q('SELECT role, text, created_at FROM gp_lead_messages WHERE wa_id=$1 ORDER BY created_at DESC, id DESC LIMIT 10', [waId])).reverse();
  const tz = loadProfile().timezone;
  const lines = msgs.map((m) => `${{ user: '👤', owner: '🧑‍💼 You', assistant: '🤖 AI' }[m.role] || '•'} ${ui.clock(m.created_at, tz)}: ${m.text}`);
  const tail = '\n\nSwipe-reply to this message to answer them.';
  const body = `📜 Chat with ${leadName(lead, waId)}${lead.summary ? `\n${lead.summary}` : ''}\n\n`;
  const kept = [];
  let room = 1000 - body.length - tail.length;
  for (const l of lines.slice().reverse()) {
    const cut = l.length > 200 ? `${l.slice(0, 199)}…` : l;
    if (room - cut.length - 1 < 0) break;
    kept.unshift(cut);
    room -= cut.length + 1;
  }
  const paused = lead.ai_paused_until && new Date(lead.ai_paused_until) > new Date();
  return reply(wa.aboutLead(wa.buttons({ body: `${body}${kept.join('\n')}${tail}`, buttons: [leadButtons(waId, paused)[0]] }), waId));
}

async function chatsList() {
  const p = loadProfile();
  const leads = await q(
    `SELECT l.*, (SELECT text FROM gp_lead_messages m WHERE m.wa_id=l.wa_id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_text
     FROM gp_leads l ORDER BY last_seen DESC LIMIT 10`,
  );
  if (!leads.length) return say('💬 No customer chats yet. When customers message your business number, they show up here.');
  return reply(wa.list({
    header: '💬 Customer chats',
    body: 'Your most recent customer chats. Tap one to read it and reply.',
    button: 'Show chats',
    sections: [{
      title: 'Chats',
      rows: leads.map((l) => ({
        id: `lead:chat:${l.wa_id}`,
        title: l.name || `+${l.wa_id}`,
        description: `${ui.when(l.last_seen, p.timezone)}${l.qualified ? ' · 🔥' : ''} · ${l.last_text || l.summary || ''}`,
      })),
    }],
  }));
}

async function onLeadButton(verb, waId) {
  const lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [waId]);
  if (!lead) return say('I couldn\'t find that chat.');
  const who = leadName(lead, waId);
  if (verb === 'chat') return chatView(waId);
  if (verb === 'pause') {
    await q(`UPDATE gp_leads SET ai_paused_until = now() + interval '${AI_PAUSE_HOURS} hours' WHERE wa_id=$1`, [waId]);
    return reply(wa.aboutLead(wa.buttons({
      body: `✋ You're handling ${who}. The AI stays quiet for ${AI_PAUSE_HOURS} hours, and their messages come to you here. Swipe-reply to any of them to answer.`,
      buttons: leadButtons(waId, true),
    }), waId));
  }
  if (verb === 'resume') {
    await q('UPDATE gp_leads SET ai_paused_until = NULL WHERE wa_id=$1', [waId]);
    return reply(wa.aboutLead(wa.text(`🤖 The AI will answer ${who} again from their next message.`), waId));
  }
  return null;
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
  const parsed = typeof body === 'string' ? JSON.parse(body) : body;
  const messages = wa.parseWebhook(parsed);
  const results = [];
  const sync = wa.parseAppSync(parsed);
  for (const e of sync.echoes) {
    try {
      if (await onOwnerAppMessage(e)) results.push({ id: e.id, echo: true, ok: true });
    } catch (err) {
      await logEvent('inbox_error', { id: e.id, error: err.message });
    }
  }
  if (sync.contacts.length || sync.history.length || sync.historyErrors.length || sync.historyProgress.length) {
    results.push({ sync: await connect.handleAppSync(sync) });
  }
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

/**
 * The owner sent a message from the WhatsApp Business app (same number as GrowthPilot):
 * save it in the customer's chat and keep the AI quiet there.
 */
async function onOwnerAppMessage(e) {
  const c = cfg();
  if (!e.to || e.to === c.ownerWa) return false;
  const fresh = await q('INSERT INTO gp_processed_messages(id) VALUES($1) ON CONFLICT DO NOTHING RETURNING id', [`echo:${e.id}`]);
  if (!fresh.length) return false; // already seen, or a message GrowthPilot sent itself
  await withLock(`lead:${e.to}`, async () => {
    const contact = await one('SELECT name FROM gp_contacts WHERE wa_id=$1 AND NOT removed', [e.to]);
    await q(`INSERT INTO gp_leads(wa_id, name, source) VALUES($1,$2,'owner')
             ON CONFLICT (wa_id) DO UPDATE SET last_seen=now()`, [e.to, contact?.name || null]);
    await q('INSERT INTO gp_lead_messages(wa_id, role, text) VALUES($1,$2,$3)', [e.to, 'owner', e.text]);
    await q(`UPDATE gp_leads SET ai_paused_until = now() + interval '${AI_PAUSE_HOURS} hours' WHERE wa_id=$1`, [e.to]);
  });
  return true;
}

/** n8n GET webhook entry (Meta's one-time verification handshake). */
function verifyWebhook(query) {
  const c = cfg();
  if (query['hub.mode'] === 'subscribe' && c.waVerifyToken && query['hub.verify_token'] === c.waVerifyToken) {
    return { status: 200, body: String(query['hub.challenge'] || '') };
  }
  return { status: 403, body: 'Forbidden' };
}

module.exports = { handleWebhook, verifyWebhook, parseBudget, HELP, onSold, quickPostReply };

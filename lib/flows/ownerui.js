'use strict';
// Friendly WhatsApp screens for the owner: tap menu, post lists, time picker,
// "posted" notices and the morning briefing. Posts are named by day, time and
// topic, so nobody needs to remember post numbers.
const { loadProfile } = require('../config');
const { q, one, getState, setState, logEvent } = require('../db');
const wa = require('../whatsapp');
const { ymdInTz, addDaysYmd, zonedToUtc } = require('../time');

const clip = wa.clip;

function clock(date, tz) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

/** "Today 6:30 PM", "Tomorrow 10:30 AM", "Sat 19 Dec, 10:30 AM". */
function when(date, tz, now = new Date()) {
  const day = ymdInTz(new Date(date), tz);
  const today = ymdInTz(now, tz);
  if (day === today) return `Today ${clock(date, tz)}`;
  if (day === addDaysYmd(today, 1)) return `Tomorrow ${clock(date, tz)}`;
  if (day === addDaysYmd(today, -1)) return `Yesterday ${clock(date, tz)}`;
  const d = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(date));
  return `${d}, ${clock(date, tz)}`;
}

function topic(post, n = 40) {
  const t = String(post.idea || post.caption || '').split('\n')[0].replace(/[#*_]/g, '').trim();
  return clip(t || 'Post', n);
}

const KIND = { reel: 'Reel', carousel: 'Carousel', image: 'Post' };
const STATUS = {
  pending_approval: '⏳ waiting for you', awaiting_edit: '✏️ being edited', approved: '✅ scheduled',
  publishing: '📤 posting now', published: '🟢 live', failed: '⚠️ failed', rejected: 'skipped', expired: 'expired',
};

/** "Today 6:30 PM · AI voice agent for clinics" */
function label(post, tz = loadProfile().timezone) {
  return `${when(post.scheduled_at, tz)} · ${topic(post)}`;
}

// ---------- menu ----------

function menu() {
  return wa.list({
    header: 'GrowthPilot',
    body: 'What would you like to do? Tap *Menu* below.\n\nYou can also just type, e.g. "move today\'s post to 8pm" or "make a post about our AI voice agent". To change a post, swipe-reply to it.',
    button: 'Menu',
    sections: [
      {
        title: 'Posts',
        rows: [
          { id: 'menu:plan', title: '🧠 Make new posts', description: 'Plan the next posts from trends' },
          { id: 'menu:reel', title: '🎬 Make a reel', description: 'A short video post' },

          { id: 'menu:status', title: '📋 What\'s scheduled', description: 'Tap a post to approve, move or cancel it' },
        ],
      },
      {
        title: 'Results & ads',
        rows: [
          { id: 'menu:chats', title: '💬 Customer chats', description: 'Recent enquiries; tap one to read and reply' },
          { id: 'menu:report', title: '📊 Today\'s numbers', description: 'Posts, leads and sales today' },
          { id: 'menu:results', title: '💰 Leads & sales', description: 'Last 30 days and return on ad spend' },
          { id: 'menu:leads', title: '📣 Get more leads', description: 'Propose an ad (you approve the budget)' },
          { id: 'menu:boost', title: '🚀 Boost best post', description: 'Promote a post that is doing well' },
          { id: 'menu:pause', title: '⏸️ Pause all ads', description: 'Stop all ads now' },
          { id: 'menu:help', title: '❓ Help', description: 'All commands' },
        ],
      },
    ],
  });
}

// ---------- scheduled posts ----------

/** A tappable list of the posts waiting for approval and scheduled to go out. */
async function scheduleList() {
  const p = loadProfile();
  const posts = await q(
    `SELECT * FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved','failed')
       AND (status <> 'failed' OR scheduled_at > now() - interval '2 days')
     ORDER BY scheduled_at LIMIT 10`,
  );
  if (!posts.length) {
    return wa.buttons({ body: '📋 Nothing is scheduled right now.', buttons: [{ id: 'menu:plan', title: '🧠 Make new posts' }] });
  }
  const waiting = posts.filter((x) => ['pending_approval', 'awaiting_edit'].includes(x.status)).length;
  return wa.list({
    header: '📋 Your posts',
    body: `${posts.length} upcoming post${posts.length > 1 ? 's' : ''}${waiting ? `, ${waiting} waiting for your approval` : ''}. Tap one to see it, approve it, change its time or cancel it.`,
    button: 'Show posts',
    sections: [{
      title: 'Posts',
      rows: posts.map((x) => ({
        id: `post:open:${x.id}`,
        title: when(x.scheduled_at, p.timezone),
        description: `${STATUS[x.status] || x.status} · ${KIND[x.format] || 'Post'}: ${topic(x, 50)}`,
      })),
    }],
  });
}

/** Buttons for a post that is already approved (or failed). */
function scheduledCard(post, p = loadProfile()) {
  const head = post.status === 'failed'
    ? `⚠️ This post could not be published.\n${clip(post.error || '', 300)}`
    : `✅ Scheduled for ${when(post.scheduled_at, p.timezone)}`;
  const btns = post.status === 'failed'
    ? [{ id: `post:retry:${post.id}`, title: '🔁 Try again' }, { id: `post:reject:${post.id}`, title: '❌ Cancel' }]
    : [{ id: `post:time:${post.id}`, title: '🕒 Change time' }, { id: `post:now:${post.id}`, title: '🚀 Post now' }, { id: `post:reject:${post.id}`, title: '❌ Cancel' }];
  return wa.about(wa.buttons({
    imageUrl: post.format === 'reel' ? null : post.image_url,
    videoUrl: post.format === 'reel' ? post.media?.video_url : null,
    body: `${head}\n\n${clip(post.caption, 700)}`,
    footer: `Post #${post.id} · swipe-reply to change it`,
    buttons: btns,
  }), post.id);
}

/** Possible new times for a post: the usual posting times today and tomorrow, plus a few common hours. */
function timeOptions(p, now = new Date()) {
  const tz = p.timezone;
  const base = [...new Set([...(p.posting_times || ['10:30', '18:30']), '09:00', '12:00', '15:00', '20:00'])].sort();
  const today = ymdInTz(now, tz);
  const out = [];
  for (const day of [today, addDaysYmd(today, 1)]) {
    for (const t of base) {
      const at = zonedToUtc(day, t, tz);
      if (at.getTime() > now.getTime() + 10 * 60e3) out.push(at);
    }
  }
  return out.slice(0, 7);
}

function timePicker(post, p = loadProfile()) {
  const rows = timeOptions(p).map((at) => ({
    id: `post:at:${post.id}:${Math.round(at.getTime() / 60e3)}`,
    title: when(at, p.timezone),
  }));
  return wa.about(wa.list({
    body: `🕒 When should "${topic(post)}" go out? It's set for ${when(post.scheduled_at, p.timezone)} now.`,
    button: 'Pick a time',
    sections: [{
      title: 'Times',
      rows: [
        { id: `post:now:${post.id}`, title: '🚀 Post now', description: post.status === 'approved' ? 'Within 5 minutes' : 'Approves it and posts within 5 minutes' },
        ...rows,
        { id: `post:typetime:${post.id}`, title: '⌨️ Another time', description: 'Type it, e.g. 4:15pm or tomorrow 11am' },
      ],
    }],
  }), post.id);
}

function moreList(post) {
  return wa.about(wa.list({
    body: `More options for "${topic(post)}"`,
    button: 'Options',
    sections: [{
      title: 'Options',
      rows: [
        { id: `post:edit:${post.id}`, title: '✏️ Change the text', description: 'Tell me what to change' },
        { id: `post:time:${post.id}`, title: '🕒 Change time', description: 'Pick when it goes out' },
        { id: `post:now:${post.id}`, title: '🚀 Approve & post now', description: 'Goes out within 5 minutes' },
        { id: `post:reject:${post.id}`, title: '❌ Skip this post', description: 'It will not be posted' },
      ],
    }],
  }), post.id);
}

// ---------- notices ----------

function fbLink(id) {
  return id && !String(id).startsWith('dry_') ? `https://www.facebook.com/${id}` : null;
}

/** "✅ Live now" message after a post is published. */
function postedNotice(post, p = loadProfile(), { dryRun = false } = {}) {
  const links = [];
  const fb = fbLink(post.fb_post_id);
  if (fb) links.push(`Facebook: ${fb}`);
  if (post.ig_permalink) links.push(`Instagram: ${post.ig_permalink}`);
  else if (post.ig_media_id && !dryRun) links.push('Instagram: posted');
  const body = dryRun
    ? `🧪 Test mode: "${topic(post)}" would have been posted now (DRY_RUN is on, nothing went public).`
    : `✅ Live now: ${topic(post)}\n${links.join('\n')}`;
  return wa.about(wa.text(body), post.id);
}

// ---------- morning briefing ----------

const yday = (tz) => `(now() AT TIME ZONE '${tz.replace(/'/g, '')}')::date - 1`;

/** Once a day (at briefing_time, default 9:00, until noon): today's posts, yesterday's results, approve-all. */
async function maybeSendBriefing(now = new Date()) {
  const p = loadProfile();
  if (p.morning_briefing === false) return { briefing: 'off' };
  const tz = p.timezone;
  const today = ymdInTz(now, tz);
  const from = zonedToUtc(today, p.briefing_time || '09:00', tz);
  const until = zonedToUtc(today, '12:00', tz);
  if (now < from || now >= until) return { briefing: 'not now' };
  if ((await getState('briefing_sent')) === today) return { briefing: 'already sent' };
  await setState('briefing_sent', today);
  const msg = await briefingMessage(now);
  await wa.sendToOwner(msg);
  await logEvent('briefing_sent', { day: today });
  return { briefing: 'sent' };
}

async function briefingMessage(now = new Date()) {
  const p = loadProfile();
  const tz = p.timezone;
  const end = zonedToUtc(addDaysYmd(ymdInTz(now, tz), 1), '00:00', tz);
  const todays = await q(
    "SELECT * FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved') AND scheduled_at < $1 ORDER BY scheduled_at",
    [end],
  );
  const waiting = await q("SELECT id FROM gp_posts WHERE status='pending_approval' AND scheduled_at > now() - interval '1 hour'");
  const z = tz.replace(/'/g, '');
  const posted = await one(`SELECT count(*)::int n FROM gp_posts WHERE status='published' AND (published_at AT TIME ZONE '${z}')::date = ${yday(tz)}`);
  const leads = await one(`SELECT count(*)::int n FROM gp_leads WHERE (first_seen AT TIME ZONE '${z}')::date = ${yday(tz)}`);
  const sales = await one(`SELECT count(*)::int n, coalesce(sum(amount),0)::float amt FROM gp_sales WHERE (created_at AT TIME ZONE '${z}')::date = ${yday(tz)}`);
  const ads = require('./ads');
  const lines = [
    '☀️ *Good morning!*',
    '',
    '*Today*',
    ...(todays.length ? todays.map((x) => `• ${clock(x.scheduled_at, tz)} · ${topic(x)} (${STATUS[x.status]})`) : ['• No posts planned for today']),
    '',
    `*Yesterday:* ${posted.n} post${posted.n === 1 ? '' : 's'} published · ${leads.n} new lead${leads.n === 1 ? '' : 's'} · ${sales.n} sale${sales.n === 1 ? '' : 's'}${sales.n ? ` (${ads.money(sales.amt, p.ads?.currency || 'INR')})` : ''}`,
  ];
  if (waiting.length) lines.push('', `⏳ ${waiting.length} post${waiting.length > 1 ? 's are' : ' is'} waiting for your approval.`);
  const btns = [];
  if (waiting.length) btns.push({ id: 'post:approveall:0', title: `✅ Approve all (${waiting.length})` });
  btns.push({ id: 'menu:status', title: '📋 See posts' });
  if (!todays.length) btns.push({ id: 'menu:plan', title: '🧠 Make posts' });
  return wa.buttons({ body: lines.join('\n'), buttons: btns.slice(0, 3) });
}

module.exports = {
  when, clock, topic, label, menu, scheduleList, scheduledCard, timeOptions, timePicker, moreList, postedNotice,
  maybeSendBriefing, briefingMessage, STATUS, KIND,
};

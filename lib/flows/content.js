'use strict';
// Content planning: trends + business profile + past performance -> posts -> owner approval.
const { cfg, loadProfile } = require('../config');
const { q, one, logEvent } = require('../db');
const { askJSON, obj } = require('../claude');
const { getTrends } = require('../trends');
const { imageFor } = require('../images');
const wa = require('../whatsapp');
const { fmt, nextSlots } = require('../time');

function systemPrompt(p) {
  return `You are the social media manager for "${p.name}", a ${p.industry || 'local business'} in ${p.city || ''} ${p.country || ''}.
You write Facebook and Instagram posts that grow local awareness, trust and enquiries.

Rules:
- Voice: ${p.tone}. Languages: ${p.languages.join(', ')} (mix naturally if the audience does).
- Only state facts, prices, offers and claims that appear in the business profile. Never invent discounts, awards, reviews or guarantees.
- Use a trend only when it fits the business naturally. Never use these topics: ${p.banned_topics.join(', ')}.
- Hook in the first line, short lines, clear call to action (usually "Message us on WhatsApp").
- 3-8 relevant hashtags, mixing local and niche tags. Include the brand hashtags: ${(p.hashtags || []).join(' ') || '(none)'}.
- Vary formats day to day: offer, behind-the-scenes, customer value/tips, festival or occasion greeting, social proof from the profile, trend tie-in.
- Do not repeat ideas from the recent posts list.`;
}

const POSTS_SCHEMA = obj({
  posts: {
    type: 'array',
    items: obj({
      slot: { type: 'integer', description: 'index into the slots list' },
      idea: { type: 'string', description: 'one-line summary of the post idea' },
      caption: { type: 'string', description: 'post text without hashtags' },
      hashtags: { type: 'array', items: { type: 'string' } },
      image_index: { type: 'integer', description: 'index of the best matching photo_library image, or -1' },
      image_prompt: { type: 'string', description: 'description of an ideal image for this post' },
      trend_used: { type: 'string', description: 'trend or occasion used, or empty' },
      why: { type: 'string', description: 'one sentence for the owner: why this post should work' },
    }),
  },
});

function businessContext(p) {
  return JSON.stringify({
    name: p.name, industry: p.industry, description: p.description, city: p.city, country: p.country,
    audience: p.audience, offers: p.offers, usp: p.usp, faq: p.faq, website: p.website,
  }, null, 1);
}

async function generatePosts({ profile: p, slots, brief }) {
  const trends = brief ? [] : await getTrends(p);
  const recent = await q("SELECT idea, caption FROM gp_posts WHERE status <> 'rejected' ORDER BY created_at DESC LIMIT 15");
  const top = await q("SELECT idea, caption, score FROM gp_posts WHERE status='published' AND score > 0 ORDER BY score DESC LIMIT 5");
  const prompt = `Business profile:
${businessContext(p)}

Today: ${fmt(new Date(), p.timezone)} (${p.timezone}). Consider upcoming festivals, holidays, seasons and local events for ${p.city || p.country} in the next few days.

Slots to fill (one post each):
${slots.map((s, i) => `${i}: ${fmt(s, p.timezone)}`).join('\n')}

${brief ? `The owner asked for this specifically: "${brief}"\n` : ''}Trending searches right now in ${p.country || 'the country'} (use only if relevant):
${trends.length ? trends.map((t) => `- ${t.topic}${t.headline ? ` (${t.headline})` : ''}`).join('\n') : '(none available)'}

Best performing past posts (learn from these):
${top.length ? top.map((t) => `- [score ${t.score}] ${t.idea || t.caption.slice(0, 120)}`).join('\n') : '(no data yet)'}

Recent posts (do not repeat):
${recent.length ? recent.map((r) => `- ${r.idea || r.caption.slice(0, 120)}`).join('\n') : '(none)'}

Photo library:
${p.photo_library.length ? p.photo_library.map((ph, i) => `${i}: ${ph.description || ph.url}`).join('\n') : '(empty)'}

Write exactly ${slots.length} post(s).`;
  const out = await askJSON({ system: systemPrompt(p), prompt, schema: POSTS_SCHEMA });
  return { posts: out.posts.slice(0, slots.length), trends };
}

function approvalMessage(post, p) {
  return wa.buttons({
    imageUrl: post.image_url,
    body: `📝 *New post* for ${fmt(post.scheduled_at, p.timezone)}\n\n${post.caption}\n\n${post.hashtags}${post.why ? `\n\n💡 ${post.why}` : ''}`,
    footer: `Post #${post.id}`,
    buttons: [
      { id: `post:approve:${post.id}`, title: '✅ Approve' },
      { id: `post:edit:${post.id}`, title: '✏️ Edit' },
      { id: `post:reject:${post.id}`, title: '❌ Reject' },
    ],
  });
}

async function sendPostApproval(post, p = loadProfile()) {
  return wa.sendToOwner(approvalMessage(post, p));
}

/**
 * Plan the next posting slots (skipping slots that already have a post) and send
 * them to the owner for approval. `brief` = an idea the owner sent on WhatsApp.
 */
async function planContent({ brief = null, count = null } = {}) {
  const p = loadProfile();
  if (!p.photo_library.length && !cfg().imageApiUrl) {
    throw new Error('Add photos to photo_library in business.json (or set IMAGE_API_URL): Instagram posts need an image.');
  }
  const want = count || (brief ? 1 : p.posting_times.length);
  // Normal planning fills the next N slots; an owner idea takes the first free slot in the next few.
  const candidates = nextSlots(p.posting_times, p.timezone, brief ? want + 6 : want);
  const taken = await q(
    "SELECT scheduled_at FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved','publishing','published') AND scheduled_at > now() - interval '1 hour'",
  );
  const free = candidates.filter((s) => !taken.some((t) => Math.abs(new Date(t.scheduled_at) - s) < 45 * 60e3)).slice(0, want);
  if (!free.length) return { created: 0, note: 'All upcoming slots already have posts' };

  const { posts, trends } = await generatePosts({ profile: p, slots: free, brief });
  const created = [];
  const outgoing = [];
  const usedSlots = new Set();
  for (const gen of posts) {
    let slot = Number.isInteger(gen.slot) && free[gen.slot] && !usedSlots.has(gen.slot) ? gen.slot : free.findIndex((_, i) => !usedSlots.has(i));
    if (slot < 0) break;
    usedSlots.add(slot);
    const imageUrl = await imageFor(p, { prompt: gen.image_prompt, preferredIndex: gen.image_index });
    const hashtags = gen.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
    const status = p.auto_approve_posts ? 'approved' : 'pending_approval';
    const post = await one(
      `INSERT INTO gp_posts(status, caption, hashtags, image_url, idea, trend, why, scheduled_at, decided_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $1='approved' THEN now() END) RETURNING *`,
      [status, gen.caption, hashtags, imageUrl, gen.idea, gen.trend_used || null, gen.why, free[slot]],
    );
    created.push(post);
    if (status === 'pending_approval') {
      outgoing.push(approvalMessage(post, p));
    } else {
      outgoing.push(wa.text(`🗓️ Auto-scheduled post #${post.id} for ${fmt(post.scheduled_at, p.timezone)}:\n\n${post.caption}\n\nReply "CANCEL ${post.id}" to stop it.`));
    }
  }
  if (outgoing.length) await wa.sendToOwner(outgoing);
  await logEvent('content_planned', { ids: created.map((c) => c.id), brief, trends: trends.length });
  return { created: created.length, ids: created.map((c) => c.id) };
}

const REWRITE_SCHEMA = obj({
  caption: { type: 'string' },
  hashtags: { type: 'array', items: { type: 'string' } },
  why: { type: 'string', description: 'one sentence: what changed' },
});

async function rewritePost(post, instruction) {
  const p = loadProfile();
  const out = await askJSON({
    system: systemPrompt(p),
    prompt: `Business profile:\n${businessContext(p)}\n\nCurrent post:\n${post.caption}\n\n${post.hashtags}\n\nThe owner wants this change: "${instruction}"\nRewrite the post accordingly. Keep everything else that works.`,
    schema: REWRITE_SCHEMA,
  });
  const hashtags = out.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
  const updated = await one(
    "UPDATE gp_posts SET caption=$2, hashtags=$3, why=$4, status='pending_approval' WHERE id=$1 RETURNING *",
    [post.id, out.caption, hashtags, out.why],
  );
  if (new Date(updated.scheduled_at) < new Date()) {
    await q('UPDATE gp_posts SET scheduled_at=now() + interval \'10 minutes\' WHERE id=$1', [post.id]);
    updated.scheduled_at = new Date(Date.now() + 10 * 60e3);
  }
  await sendPostApproval(updated, p);
  return updated;
}

module.exports = { planContent, sendPostApproval, rewritePost, systemPrompt, businessContext };

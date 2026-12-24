'use strict';
// Content planning: trends + business profile + past performance -> posts -> owner approval.
const { cfg, loadProfile } = require('../config');
const { q, one, logEvent, withLock } = require('../db');
const { askJSON, obj } = require('../claude');
const { getTrends } = require('../trends');
const wa = require('../whatsapp');
const { fmt, nextSlots } = require('../time');
const creative = require('../creative');
const assets = require('../assets');
const planning = require('../planning');
const genai = require('../genai');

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
- Do not repeat ideas from the recent posts list.

Formats (each slot says which one to make):
- image: one designed slide. Use the "photo" template for a strong photo that needs no text.
  Designs that show the product without a photo (prefer these over plain text cards):
  - "call_screen": an incoming call on a phone. kicker = a realistic local first and last name of a typical customer (e.g. "Ravi Kumar"), never a label like "New lead", price = time to call only as stated in the profile, as m:ss under 0:10 (e.g. "0:04"), the same in every call scene, or empty if the profile does not say, body = what is said on the call, headline = the result.
  - "chat": a WhatsApp chat. body = 2-4 short messages separated by " | ", customer first, then alternating; kicker = small label.
  - "stat": one big number. price = the number ("4 sec", "3x"), kicker = what it measures, headline = why it matters, body = source.
  - "before_after": two columns. kicker = "before label | after label", body = "item; item; item | item; item; item", price = optional "before result | after result".
  Never use "cta" on its own; it is only the last slide of a carousel. Do not use the same template as the previous post.
- carousel: 3-8 slides that teach, list or tell a story. Slide 1 "cover" with a hook that makes people swipe, middle slides "list"/"tip"/"photo_caption", last slide "cta". Carousels get the most saves and shares.
- reel: 3-6 scenes of 2-4 seconds. Scene 1 is the hook (a bold claim, question or result in 3-6 words). Prefer real photos/videos of the business; real footage beats designs. Reels get the most reach.
  A reel scene can also be an animated design ("design": call_screen, chat, stat, before_after, or cta for the closing card, with kicker/body/price/cta as for slides and "text" as its headline): chat messages arrive one by one, the call timer ticks, numbers count up. Use them when the library has no fitting photo or video, never a plain colour scene with text. A good product reel: hook scene, call_screen or chat showing the product working, stat with the result, then the call to action.
  If a library video has someone speaking or a recorded call, set "sound": true to keep its audio.
Text on visuals must be short: headlines up to ~8 words, body up to ~18 words. Pick photos by their library index and match them to the text. Never reuse the same photo twice in one post unless the library is tiny.${premiumGuide(p)}`;
}

function premiumGuide(p) {
  const av = genai.available(p);
  if (!av.video && !av.image && !av.voice) return '\nReels: leave "motion" and "voiceover" empty.';
  const lines = ['', '', 'Premium production is on:'];
  if (av.image) lines.push('- Library photos are professionally retouched automatically.');
  if (av.video) {
    lines.push(`- Reels: give up to ${p.creative.ai_clips_per_reel} scenes with a photo a "motion" description and they become real AI video clips (4-6 s) with natural sound.`
      + ' Describe only movement of what is already in the photo: steam rising, a slow push-in or orbit, cheese pull, sauce drizzle, sizzle, a hand picking up a piece.'
      + ' Never ask for new dishes, people, faces or text. Use motion on the most appetising shots; the hook scene should move.');
  }
  if (av.voice) {
    const energetic = p.creative.voice_style === 'energetic';
    const wps = (energetic ? 2.6 : 2.3) * (Number(p.creative.voice_tempo) || 1);
    const minS = Math.max(10, Number(p.creative.reel_min_seconds) || 30);
    const maxS = Math.max(minS + 5, Number(p.creative.reel_max_seconds) || 70);
    lines.push(`- Reels get a voiceover: write "voiceover" in ${p.creative.voiceover_language}, ${energetic ? 'excited, fast and punchy: short sentences, exclamations, stress key words in CAPITALS' : 'calm, clear and steady, like the founder explaining to one person: short sentences, a natural pause between ideas, no shouting'}, about ${wps.toFixed(1)} words per second. A reel with a voiceover runs ${minS}-${maxS} seconds: write ${Math.round(minS * wps)}-${Math.round(maxS * wps)} words (aim for about ${Math.round(((minS + maxS) / 2) * wps)}): the hook, the problem, how the product solves it step by step, one or two proof points, then the call to action. Never shorter than ${Math.round(minS * wps)} words. Hook in the first sentence, end with the call to action. Prices, offers and facts only from the profile.`);
    lines.push('- Vary the designs: use each design (call_screen, chat, stat, before_after) at most twice per reel, never twice in a row. For the closing "cta" scene, kicker is the button text (e.g. "Comment DEMO").');
    lines.push(`- With a voiceover, plan one scene per idea of the script, about one scene every 4-6 seconds (${Math.round(minS / 5)}-${Math.min(14, Math.round(maxS / 5))} scenes); each lasts as long as its part of the voiceover. Mix the designs (call_screen, chat, stat, before_after) and library photos/videos so the picture keeps changing.`);
    lines.push('- Call to action at the end: ask viewers to comment one word (e.g. "Comment DEMO") in both the voiceover and the last scene; phone numbers and links go in the caption, not on the video (they cannot be tapped there).');
    if (/v3/.test(cfg().elevenModel)) lines.push(`- Voiceover delivery tags: start some sentences with a tag in square brackets such as ${energetic ? '[excited], [enthusiastic], [confident] or [fast-paced]' : '[calm], [warm], [confident] or [reassuring]'}. They are performed, not spoken.`);
    if (p.creative.captions !== false) {
      lines.push('- The reel is cut to the voiceover: give every scene after the first a "cue", the first 2-4 words of the voiceover spoken as that scene starts, copied exactly. Plan one scene per idea of the script.');
      lines.push('- Captions show the voiceover word by word: list 4-10 words to stress in "caption_keywords" (copied exactly as written in the voiceover), such as the hook word, numbers, languages, the product and the call-to-action word.');
    }
  } else {
    lines.push('- No voiceover: leave "voiceover" empty.');
  }
  return lines.join('\n');
}

const POSTS_SCHEMA = obj({
  posts: {
    type: 'array',
    items: obj({
      slot: { type: 'integer', description: 'index into the slots list' },
      idea: { type: 'string', description: 'one-line summary of the post idea' },
      caption: { type: 'string', description: 'post text without hashtags' },
      hashtags: { type: 'array', items: { type: 'string' } },
      ...creative.SPEC_PROPS,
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

function libraryText(lib) {
  return lib.length ? lib.map((a, i) => `${i}: [${a.kind}${a.source === 'whatsapp' ? ', from owner' : ''}] ${a.description || a.url}`).join('\n') : '(empty: use text designs, no photo templates)';
}

async function generatePosts({ profile: p, slots, formats, brief, lib }) {
  const trends = brief ? [] : await getTrends(p);
  const occasions = await planning.upcomingOccasions(p, 10);
  const recent = await q("SELECT idea, caption FROM gp_posts WHERE status <> 'rejected' ORDER BY created_at DESC LIMIT 15");
  const top = await q("SELECT idea, caption, score, format FROM gp_posts WHERE status='published' AND score > 0 ORDER BY score DESC LIMIT 5");
  const prompt = `Business profile:
${businessContext(p)}

Today: ${fmt(new Date(), p.timezone)} (${p.timezone}). Also consider the season and local events for ${p.city || p.country}.

Upcoming occasions (greet or tie in only where it fits; post greetings on or just before the day):
${occasions.length ? occasions.map((o) => `- ${o.date}: ${o.name}${o.own ? ' (business event)' : ''}`).join('\n') : '(none found)'}

Slots to fill (one post each, in the format given):
${slots.map((s, i) => `${i}: ${fmt(s, p.timezone)} - ${formats[i]}`).join('\n')}

${brief ? `The owner asked for this specifically: "${brief}"\n` : ''}Trending searches right now in ${p.country || 'the country'} (use only if relevant):
${trends.length ? trends.map((t) => `- ${t.topic}${t.headline ? ` (${t.headline})` : ''}`).join('\n') : '(none available)'}

Best performing past posts (learn from these):
${top.length ? top.map((t) => `- [${t.format}, score ${Number(t.score).toFixed(1)}] ${t.idea || t.caption.slice(0, 120)}`).join('\n') : '(no data yet)'}

Recent posts (do not repeat):
${recent.length ? recent.map((r) => `- ${r.idea || r.caption.slice(0, 120)}`).join('\n') : '(none)'}

Media library (index: description):
${libraryText(lib)}

Write exactly ${slots.length} post(s).`;
  const out = await askJSON({ system: systemPrompt(p), prompt, schema: POSTS_SCHEMA });
  return { posts: out.posts.slice(0, slots.length), trends };
}

/** Preview messages for the owner: slides / reel first, then the approve card. */
function mediaWithPremium(rendered) {
  const pr = rendered.premium;
  if (!pr || (!pr.clips && !pr.enhanced && !pr.voiceover && !pr.notes?.length)) return rendered.media;
  return { ...rendered.media, premium: pr };
}

function premiumLine(post) {
  const pr = post.media?.premium;
  if (!pr) return '';
  const bits = [];
  if (pr.clips) bits.push(`${pr.clips} AI video clip${pr.clips > 1 ? 's' : ''}`);
  if (pr.voiceover) bits.push('voiceover');
  if (pr.enhanced) bits.push(`${pr.enhanced} retouched photo${pr.enhanced > 1 ? 's' : ''}`);
  const cost = Number(post.ai_cost) > 0 ? ` · AI cost $${Number(post.ai_cost).toFixed(2)}` : '';
  const head = bits.length ? `\n\n✨ ${bits.join(' · ')}${cost}` : '';
  const notes = pr.notes?.length ? `\nℹ️ ${pr.notes.slice(0, 2).join('; ')}` : '';
  return head + notes;
}

function approvalMessages(post, p) {
  const m = post.media || {};
  const kind = { reel: '🎬 Reel', carousel: '🖼️ Carousel', image: '📝 Post' }[post.format] || '📝 Post';
  const qaNote = post.qa && !post.qa.ok && post.qa.issues?.length ? `\n\n⚠️ Check: ${post.qa.issues.slice(0, 2).join('; ')}` : '';
  const { when } = require('./ownerui');
  const card = (header) => wa.about(wa.buttons({
    ...header,
    body: `${kind} for ${when(post.scheduled_at, p.timezone)}\n\n${post.caption}\n\n${post.hashtags}${post.why ? `\n\n💡 ${post.why}` : ''}${premiumLine(post)}${qaNote}`,
    footer: `Post #${post.id} · swipe-reply to change it`,
    buttons: [
      { id: `post:approve:${post.id}`, title: '✅ Approve' },
      { id: `post:time:${post.id}`, title: '🕒 Change time' },
      { id: `post:more:${post.id}`, title: '⋯ More' },
    ],
  }), post.id);
  if (post.format === 'reel' && m.video_url) return [card({ videoUrl: m.video_url })];
  if (post.format === 'carousel' && m.items?.length > 1) {
    const slides = m.items.slice(1).map((it, i) => wa.about(wa.image(it.url, `Slide ${i + 2}/${m.items.length}`), post.id));
    return [...slides, card({ imageUrl: m.items[0].url })];
  }
  return [card({ imageUrl: post.image_url })];
}

async function sendPostApproval(post, p = loadProfile()) {
  return wa.sendToOwner(approvalMessages(post, p));
}

/**
 * Render a spec, check it (text fit + Claude looking at the result), and fix it once if needed.
 * Returns {spec, rendered, qa}.
 */
async function produce(specIn, { caption, profile, lib }) {
  const cache = {}; // paid AI clips / photos / voiceovers are reused by the QA retry
  let spec = creative.normalizeSpec(specIn);
  let rendered = await creative.renderSpec(spec, lib, profile, cache);
  let qa = { ok: !rendered.overflow, issues: rendered.overflow ? ['Some text did not fit'] : [], checked: false };
  try {
    const review = await creative.reviewCreative({ spec, rendered, caption, profile, libText: libraryText(lib), lib });
    qa = { ok: review.ok && !rendered.overflow, issues: [...qa.issues, ...review.issues], checked: true };
    if (!qa.ok) {
      const fixed = creative.normalizeSpec({ ...review.fixed, format: spec.format });
      const again = await creative.renderSpec(fixed, lib, profile, cache);
      again.ai_cost = Math.round(((rendered.ai_cost || 0) + (again.ai_cost || 0)) * 100) / 100;
      spec = fixed;
      rendered = again;
      qa = { ok: !again.overflow, issues: again.overflow ? ['Text still too long on a slide'] : [], fixed: true, earlier: qa.issues, checked: true };
    }
  } catch (e) {
    qa.issues.push(`QA skipped: ${e.message}`.slice(0, 200));
  }
  if (rendered.premium?.notes?.length) qa.premium_notes = rendered.premium.notes;
  return { spec, rendered, qa };
}

const tags = (list) => list.map((h) => (h.startsWith('#') ? h : `#${h}`)).slice(0, 30).join(' ');

/** Store one generated post (rendered + QA'd) and return it with its outgoing messages. */
async function savePost({ gen, at, profile: p, lib, source = 'plan' }) {
  const { spec, rendered, qa } = await produce(gen, { caption: gen.caption, profile: p, lib });
  await assets.markUsed(creative.usedAssets(spec, lib));
  const status = p.auto_approve_posts && qa.ok ? 'approved' : 'pending_approval';
  const post = await one(
    `INSERT INTO gp_posts(status, caption, hashtags, image_url, idea, trend, why, scheduled_at, decided_at, format, media, spec, qa, ai_generated, source, ai_cost)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $1='approved' THEN now() END, $9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [status, gen.caption, tags(gen.hashtags || []), rendered.image_url, gen.idea, gen.trend_used || null, gen.why, at,
      rendered.format, JSON.stringify(mediaWithPremium(rendered)), JSON.stringify(spec), JSON.stringify(qa), rendered.ai_generated, source,
      rendered.ai_cost || 0],
  );
  const outgoing = status === 'pending_approval'
    ? approvalMessages(post, p)
    : [require('./ownerui').scheduledCard(post, p)];
  return { post, outgoing };
}

/**
 * Plan the next posting slots (skipping slots that already have a post) and send
 * them to the owner for approval. `brief` = an idea the owner sent on WhatsApp.
 */
function planContent(opts = {}) {
  // One planner at a time, so two requests can't book the same slot.
  return withLock('plan', () => planContentNow(opts));
}

async function planContentNow({ brief = null, count = null, format = null } = {}) {
  const p = loadProfile();
  await assets.syncProfileLibrary(p);
  const lib = await assets.library();
  const times = await planning.postingTimes(p);
  const want = count || (brief ? 1 : times.length);
  // Normal planning fills the next N slots; an owner request takes the first free slot in the next few.
  const candidates = nextSlots(times, p.timezone, brief || format ? want + 6 : want);
  const taken = await q(
    "SELECT scheduled_at FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit','approved','publishing','published') AND scheduled_at > now() - interval '1 hour'",
  );
  const free = candidates.filter((s) => !taken.some((t) => Math.abs(new Date(t.scheduled_at) - s) < 45 * 60e3)).slice(0, want);
  if (!free.length) return { created: 0, note: 'All upcoming slots already have posts' };

  const formats = format ? free.map(() => format) : await planning.chooseFormats(p, free.length, lib.length);
  const { posts, trends } = await generatePosts({ profile: p, slots: free, formats, brief, lib });
  const created = [];
  const outgoing = [];
  const usedSlots = new Set();
  for (const gen of posts) {
    const slot = Number.isInteger(gen.slot) && free[gen.slot] && !usedSlots.has(gen.slot) ? gen.slot : free.findIndex((_, i) => !usedSlots.has(i));
    if (slot < 0) break;
    usedSlots.add(slot);
    const { post, outgoing: out } = await savePost({ gen: { ...gen, format: gen.format || formats[slot] }, at: free[slot], profile: p, lib, source: brief ? 'owner_idea' : 'plan' });
    created.push(post);
    outgoing.push(...out);
  }
  if (outgoing.length) await wa.sendToOwner(outgoing);
  await logEvent('content_planned', { ids: created.map((c) => c.id), formats: created.map((c) => c.format), brief, trends: trends.length });
  return { created: created.length, ids: created.map((c) => c.id), formats: created.map((c) => c.format) };
}

/**
 * Owner sent a photo/video on WhatsApp. It is stored in the library; with a caption
 * (e.g. "today's special, 20% off") it also becomes a post in the next free slot.
 */
async function ingestOwnerMedia({ url, kind, caption }) {
  const asset = await assets.addAsset({ url, kind, description: caption || '', source: 'whatsapp' });
  const p = loadProfile();
  const quality = asset.quality === 'poor' ? `\n⚠️ It looks ${asset.issues || 'low quality'}; I'll use it only if needed.` : '';
  if (!caption || caption.trim().length < 3) {
    await wa.sendToOwner(wa.text(`📥 Saved to your media library${asset.description ? `: ${asset.description}` : ''}.${quality}\n\nTip: send a photo *with a caption* (e.g. "Today's special, 20% off") and I'll make a post from it right away.`));
    return { asset, post: null };
  }
  const res = await planContent({
    brief: `Make this post around the ${kind} the owner just sent (media library entry "${asset.description}", url ${url}). Owner's note: "${caption}". Use that ${kind} as the main visual${kind === 'video' ? ' (format: reel)' : ''}.`,
    count: 1,
    format: kind === 'video' ? 'reel' : null,
  });
  return { asset, ...res };
}

const REWRITE_SCHEMA = obj({
  caption: { type: 'string' },
  hashtags: { type: 'array', items: { type: 'string' } },
  why: { type: 'string', description: 'one sentence: what changed' },
  ...creative.SPEC_PROPS,
});

/** Owner asked for a change ("shorter", "use the biryani photo", "make it a reel"): new text and visuals. */
async function rewritePost(post, instruction) {
  const p = loadProfile();
  const lib = await assets.library();
  const out = await askJSON({
    system: systemPrompt(p),
    prompt: `Business profile:\n${businessContext(p)}\n\nMedia library (index: description):\n${libraryText(lib)}\n\nCurrent post (${post.format}):\n${post.caption}\n\n${post.hashtags}\n\nCurrent visual spec:\n${JSON.stringify(post.spec || { format: post.format })}\n\nThe owner wants this change: "${instruction}"\nRewrite the post and its visuals accordingly. Keep everything else that works, including the format unless the owner asks for another one.`,
    schema: REWRITE_SCHEMA,
  });
  const { spec, rendered, qa } = await produce(out, { caption: out.caption, profile: p, lib });
  await assets.markUsed(creative.usedAssets(spec, lib));
  const updated = await one(
    `UPDATE gp_posts SET caption=$2, hashtags=$3, why=$4, status='pending_approval', format=$5, media=$6, spec=$7, qa=$8,
       image_url=$9, ai_generated=$10, ai_cost=coalesce(ai_cost,0)+$11, scheduled_at=greatest(scheduled_at, now() + interval '10 minutes') WHERE id=$1 RETURNING *`,
    [post.id, out.caption, tags(out.hashtags), out.why, rendered.format, JSON.stringify(mediaWithPremium(rendered)), JSON.stringify(spec),
      JSON.stringify(qa), rendered.image_url, rendered.ai_generated, rendered.ai_cost || 0],
  );
  await sendPostApproval(updated, p);
  return updated;
}

module.exports = { planContent, sendPostApproval, rewritePost, ingestOwnerMedia, approvalMessages, systemPrompt, businessContext, produce };

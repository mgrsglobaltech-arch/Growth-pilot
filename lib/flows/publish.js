'use strict';
// Publishing approved posts on time + collecting engagement metrics.
const { cfg, loadProfile } = require('../config');
const { q, logEvent } = require('../db');
const meta = require('../meta');
const wa = require('../whatsapp');

/** Publish every approved post whose time has come. Safe to run every few minutes. */
async function publishDue() {
  const c = cfg();
  const p = loadProfile();
  // Recover posts stuck in 'publishing' (e.g. the container restarted mid-publish).
  await q("UPDATE gp_posts SET status='failed', error='Interrupted while publishing; check the page before retrying' WHERE status='publishing' AND scheduled_at < now() - interval '30 minutes'");
  // Approval requests nobody answered for a day expire instead of posting late.
  await q("UPDATE gp_posts SET status='expired' WHERE status IN ('pending_approval','awaiting_edit') AND scheduled_at < now() - interval '24 hours'");

  const due = await q(
    `UPDATE gp_posts SET status='publishing' WHERE id IN (
       SELECT id FROM gp_posts WHERE status='approved' AND scheduled_at <= now()
       ORDER BY scheduled_at LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING *`,
  );
  const results = [];
  for (const post of due) {
    const errors = [];
    let fb = null;
    let ig = null;
    let permalink = null;
    if (c.dryRun) {
      fb = c.pageId ? `dry_fb_${post.id}` : null;
      ig = c.igUserId ? `dry_ig_${post.id}` : null;
    } else {
      if (c.pageId) {
        try { fb = await meta.publishFacebook(post); } catch (e) { errors.push(`Facebook: ${e.message}`); }
      }
      if (c.igUserId) {
        try { ({ id: ig, permalink } = await meta.publishInstagram(post)); } catch (e) { errors.push(`Instagram: ${e.message}`); }
      }
    }
    const ok = Boolean(fb || ig);
    await q(
      `UPDATE gp_posts SET status=$2, fb_post_id=$3, ig_media_id=$4, error=$5, published_at=CASE WHEN $6 THEN now() END, ig_permalink=$7 WHERE id=$1`,
      [post.id, ok ? 'published' : 'failed', fb, ig, errors.join(' | ') || null, ok, permalink],
    );
    results.push({ id: post.id, ok, fb, ig, errors });
    await logEvent(ok ? 'post_published' : 'post_failed', { id: post.id, fb, ig, errors, dryRun: c.dryRun });
    const ui = require('./ownerui');
    if (errors.length) {
      await wa.sendToOwner(wa.about(wa.buttons({
        body: `⚠️ "${ui.topic(post)}" ${ok ? 'was only partly published' : 'could not be published'}.\n${errors.join('\n')}`.slice(0, 1000),
        footer: `Post #${post.id}`,
        buttons: ok ? [{ id: 'menu:status', title: '📋 See posts' }] : [{ id: `post:retry:${post.id}`, title: '🔁 Try again' }, { id: `post:reject:${post.id}`, title: '❌ Cancel' }],
      }), post.id));
    }
    if (ok) {
      try {
        await wa.sendToOwner(ui.postedNotice({ ...post, fb_post_id: fb, ig_media_id: ig, ig_permalink: permalink }, p, { dryRun: c.dryRun }));
      } catch (e) {
        await logEvent('notice_failed', { id: post.id, error: e.message });
      }
    }
  }
  return { published: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results, dryRun: c.dryRun, profile: p.name };
}

/**
 * Post score, comparable across formats and account sizes:
 * engagement rate (% of people reached who reacted, weighted: share 3, comment/save 2, like 1)
 * + a small bonus for reach + business results (leads 5, sales 15 each) from ads on this post.
 */
const score = (m) => {
  const n = (k) => Number(m[k] || 0);
  const engagement = n('likes') + n('reactions') + 2 * n('comments') + 3 * n('shares') + 2 * n('saved');
  const reach = n('reach');
  const rate = (100 * engagement) / Math.max(reach, 100);
  return Math.round((rate + 2 * Math.log10(1 + reach) + 5 * n('leads') + 15 * n('sales')) * 10) / 10;
};

/** Pull likes/comments/shares/reach for posts from the last 14 days. */
async function refreshMetrics() {
  const c = cfg();
  if (c.dryRun) return { updated: 0, dryRun: true };
  const posts = await q(
    `SELECT * FROM gp_posts WHERE status='published' AND published_at > now() - interval '14 days'
     AND (metrics_at IS NULL OR metrics_at < now() - interval '6 hours') LIMIT 30`,
  );
  let updated = 0;
  for (const post of posts) {
    const m = {};
    if (post.ig_media_id) Object.assign(m, await meta.instagramMetrics(post.ig_media_id).catch(() => ({})));
    if (post.fb_post_id) {
      const f = await meta.facebookMetrics(post.fb_post_id).catch(() => ({}));
      m.reactions = f.reactions || 0;
      m.comments = Number(m.comments || 0) + Number(f.comments || 0);
      m.shares = Number(m.shares || 0) + Number(f.shares || 0);
    }
    const biz = await q(
      `SELECT count(DISTINCT l.wa_id)::int AS leads, count(DISTINCT s.id)::int AS sales
       FROM gp_campaigns cp LEFT JOIN gp_leads l ON l.campaign_id = cp.id LEFT JOIN gp_sales s ON s.campaign_id = cp.id
       WHERE cp.post_id = $1`, [post.id],
    );
    m.leads = biz[0]?.leads || 0;
    m.sales = biz[0]?.sales || 0;
    await q('UPDATE gp_posts SET metrics=$2, metrics_at=now(), score=$3 WHERE id=$1', [post.id, JSON.stringify(m), score(m)]);
    updated++;
  }
  return { updated };
}

module.exports = { publishDue, refreshMetrics, score };

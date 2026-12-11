'use strict';
// Ads: propose a Click-to-WhatsApp boost of the best post, launch it only after
// the owner approves the budget on WhatsApp, then guard spend every hour.
const { cfg, loadProfile } = require('../config');
const { q, one, logEvent } = require('../db');
const { askJSON, obj } = require('../claude');
const meta = require('../meta');
const wa = require('../whatsapp');
const { refreshMetrics } = require('./publish');
const { fmt } = require('../time');
const { businessContext } = require('./content');

const money = (n, cur) => `${cur === 'INR' ? '₹' : `${cur} `}${Math.round(Number(n)).toLocaleString('en-IN')}`;

async function monthSpend() {
  const c = cfg();
  if (!c.dryRun && c.adAccountId) {
    try { return await meta.accountSpend('this_month'); } catch { /* fall through to local estimate */ }
  }
  const r = await one("SELECT COALESCE(sum(spend),0)::numeric AS s FROM gp_campaigns WHERE created_at >= date_trunc('month', now())");
  return Number(r.s);
}

/** Enforce the owner's limits from business.json no matter what Claude suggests. */
function clampBudget({ daily, days }, ads, remaining) {
  let d = Math.min(Math.max(Number(daily) || 0, 1), ads.max_daily_budget);
  let n = Math.min(Math.max(Math.round(Number(days) || ads.min_days), ads.min_days), ads.max_days);
  if (d * n > remaining) n = Math.max(ads.min_days, Math.floor(remaining / d));
  if (d * n > remaining) d = Math.floor(remaining / n);
  return { daily: d, days: n };
}

function proposalMessage(camp, post, p) {
  const cur = p.ads.currency;
  return wa.buttons({
    imageUrl: post?.image_url,
    body: `📣 *Ad proposal #${camp.id}*\n\nBoost: "${(post?.idea || post?.caption || '').slice(0, 120)}"\nType: Click-to-WhatsApp (people message you directly)\nArea: ${p.location?.radius_km ? `${p.location.radius_km} km around ${p.city}` : p.city || p.country}\n\n💰 *${money(camp.daily_budget, cur)}/day × ${camp.days} days = ${money(camp.daily_budget * camp.days, cur)} max*\n\nAd text: ${camp.primary_text}\n\n📈 ${camp.expected}\n💡 ${camp.rationale}\n\nI pause it automatically if cost per lead goes above ${money(p.ads.max_cost_per_lead, cur)}.`,
    footer: `Proposal #${camp.id}`,
    buttons: [
      { id: `ad:approve:${camp.id}`, title: '✅ Approve budget' },
      { id: `ad:budget:${camp.id}`, title: '💰 Change budget' },
      { id: `ad:reject:${camp.id}`, title: '❌ Reject' },
    ],
  });
}

async function sendCampaignProposal(camp, p = loadProfile()) {
  const post = camp.post_id ? await one('SELECT * FROM gp_posts WHERE id=$1', [camp.post_id]) : null;
  return wa.sendToOwner(proposalMessage(camp, post, p));
}

const PROPOSAL_SCHEMA = obj({
  daily_budget: { type: 'number' },
  days: { type: 'integer' },
  primary_text: { type: 'string', description: 'ad text, max 300 characters, ends with a reason to message on WhatsApp' },
  expected: { type: 'string', description: 'honest, cautious expectation in one sentence' },
  rationale: { type: 'string', description: 'one sentence: why this post and budget' },
});

/** Pick the best recent post and send a budget proposal to the owner. */
async function proposeCampaign({ postId = null } = {}) {
  const p = loadProfile();
  const ads = p.ads;
  if (!ads.enabled) return { proposed: false, reason: 'Ads are disabled in business.json (ads.enabled)' };

  const open = await one("SELECT * FROM gp_campaigns WHERE status IN ('proposed','awaiting_budget') ORDER BY id DESC LIMIT 1");
  if (open) {
    await sendCampaignProposal(open, p);
    return { proposed: false, reason: 'A proposal is already waiting for approval; re-sent it', id: open.id };
  }

  await refreshMetrics().catch(() => {});
  const post = postId
    ? await one("SELECT * FROM gp_posts WHERE id=$1 AND status='published'", [postId])
    : await one(
      `SELECT * FROM gp_posts p WHERE status='published' AND image_url IS NOT NULL AND published_at > now() - interval '21 days'
       AND NOT EXISTS (SELECT 1 FROM gp_campaigns c WHERE c.post_id=p.id AND c.status IN ('active','completed','launching','paused'))
       ORDER BY score DESC, published_at DESC LIMIT 1`,
    );
  if (!post) {
    await wa.sendToOwner(wa.text('📣 No published post is available to promote yet. I will propose an ad once a few posts are live.'));
    return { proposed: false, reason: 'No eligible published post' };
  }

  const spent = await monthSpend();
  const remaining = ads.monthly_cap - spent;
  if (remaining < ads.min_days) {
    await wa.sendToOwner(wa.text(`📣 Monthly ad cap reached (${money(spent, ads.currency)} of ${money(ads.monthly_cap, ads.currency)}). No new campaigns this month.`));
    return { proposed: false, reason: 'Monthly cap reached' };
  }

  const pastCamps = await q('SELECT daily_budget, days, spend, leads, status FROM gp_campaigns ORDER BY id DESC LIMIT 5');
  const gen = await askJSON({
    system: `You are a careful performance marketer for a small business. You propose small Click-to-WhatsApp ad tests on Meta. Be honest and conservative: never promise results. Currency: ${ads.currency}.`,
    prompt: `Business profile:\n${businessContext(p)}\n\nPost to promote (engagement score ${post.score}, metrics ${JSON.stringify(post.metrics || {})}):\n${post.caption}\n\nLimits: max ${ads.max_daily_budget}/day, ${ads.min_days}-${ads.max_days} days, remaining this month ${remaining}, target cost per WhatsApp conversation <= ${ads.max_cost_per_lead}.\nPast campaigns: ${JSON.stringify(pastCamps)}\n\nPropose a daily budget, duration and ad text.`,
    schema: PROPOSAL_SCHEMA,
  });
  const { daily, days } = clampBudget({ daily: gen.daily_budget, days: gen.days }, ads, remaining);
  if (daily < 1 || days < 1) return { proposed: false, reason: 'Budget too small after limits' };

  const camp = await one(
    `INSERT INTO gp_campaigns(status, post_id, name, daily_budget, days, primary_text, rationale, expected)
     VALUES('proposed',$1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [post.id, `GP #${post.id} ${(post.idea || 'boost').slice(0, 40)}`, daily, days, gen.primary_text.slice(0, 500), gen.rationale, gen.expected],
  );
  await sendCampaignProposal(camp, p);
  await logEvent('campaign_proposed', { id: camp.id, daily, days });
  return { proposed: true, id: camp.id, daily, days };
}

/** Called when the owner taps "Approve budget". */
async function launchCampaign(id) {
  const c = cfg();
  const p = loadProfile();
  const camp = await one("UPDATE gp_campaigns SET status='launching', decided_at=now() WHERE id=$1 AND status='proposed' RETURNING *", [id]);
  if (!camp) return { launched: false, reason: 'Not awaiting approval' };
  const post = await one('SELECT * FROM gp_posts WHERE id=$1', [camp.post_id]);
  const startsAt = new Date(Date.now() + 10 * 60e3);
  const endsAt = new Date(startsAt.getTime() + camp.days * 86400e3);
  try {
    let ids;
    if (c.dryRun) {
      ids = { campaignId: `dry_c_${id}`, adsetId: `dry_as_${id}`, adId: `dry_ad_${id}` };
    } else {
      ids = await meta.launchCtwaCampaign({
        name: camp.name, dailyBudget: camp.daily_budget, startsAt, endsAt, primaryText: camp.primary_text, imageUrl: post.image_url, profile: p,
      });
    }
    await q(
      "UPDATE gp_campaigns SET status='active', meta_campaign_id=$2, meta_adset_id=$3, meta_ad_id=$4, starts_at=$5, ends_at=$6 WHERE id=$1",
      [id, ids.campaignId, ids.adsetId, ids.adId, startsAt, endsAt],
    );
    await wa.sendToOwner(wa.text(`🚀 Ad #${id} is live${c.dryRun ? ' (DRY RUN: nothing was spent)' : ''}.\n${money(camp.daily_budget, p.ads.currency)}/day until ${fmt(endsAt, p.timezone)}.\nI check it every hour and will pause it if leads get too expensive. Reply "PAUSE" anytime to stop all ads.`));
    await logEvent('campaign_launched', { id, ids, dryRun: c.dryRun });
    return { launched: true, id, ids };
  } catch (e) {
    await q("UPDATE gp_campaigns SET status='failed', error=$2 WHERE id=$1", [id, e.message]);
    await wa.sendToOwner(wa.text(`⚠️ Ad #${id} could not be launched: ${e.message}\nNothing was spent.`));
    await logEvent('campaign_failed', { id, error: e.message, meta: e.data });
    return { launched: false, error: e.message };
  }
}

async function pauseCampaign(camp, reason, notify = true) {
  const c = cfg();
  if (!c.dryRun && camp.meta_campaign_id) await meta.setStatus(camp.meta_campaign_id, 'PAUSED');
  await q("UPDATE gp_campaigns SET status='paused', pause_reason=$2 WHERE id=$1", [camp.id, reason]);
  await logEvent('campaign_paused', { id: camp.id, reason });
  if (notify) await wa.sendToOwner(wa.text(`⏸️ Paused ad #${camp.id}: ${reason}\nReply "BOOST" for a new proposal.`));
}

async function pauseAll(reason = 'Paused by owner') {
  const active = await q("SELECT * FROM gp_campaigns WHERE status='active'");
  for (const camp of active) await pauseCampaign(camp, reason, false);
  return active.length;
}

/** Hourly: sync spend/leads, pause campaigns that break the owner's rules. */
async function guardAds() {
  const c = cfg();
  const p = loadProfile();
  const ads = p.ads;
  const active = await q("SELECT * FROM gp_campaigns WHERE status='active'");
  const actions = [];
  for (const camp of active) {
    if (!c.dryRun) {
      try {
        const ins = await meta.campaignInsights(camp.meta_campaign_id);
        await q('UPDATE gp_campaigns SET spend=$2, leads=$3 WHERE id=$1', [camp.id, ins.spend, ins.leads]);
        Object.assign(camp, ins);
      } catch (e) {
        actions.push({ id: camp.id, error: e.message });
        continue;
      }
    }
    const spend = Number(camp.spend);
    const leads = Number(camp.leads);
    const cpl = leads ? spend / leads : null;
    if (camp.ends_at && new Date(camp.ends_at) < new Date()) {
      await q("UPDATE gp_campaigns SET status='completed' WHERE id=$1", [camp.id]);
      await wa.sendToOwner(wa.text(`🏁 Ad #${camp.id} finished: spent ${money(spend, ads.currency)}, ${leads} WhatsApp conversations${cpl ? ` (${money(cpl, ads.currency)} each)` : ''}.`));
      actions.push({ id: camp.id, action: 'completed' });
    } else if (!leads && spend >= 3 * ads.max_cost_per_lead) {
      await pauseCampaign(camp, `spent ${money(spend, ads.currency)} with no conversations yet`);
      actions.push({ id: camp.id, action: 'paused_no_leads' });
    } else if (cpl && spend >= 3 * ads.max_cost_per_lead && cpl > 1.5 * ads.max_cost_per_lead) {
      await pauseCampaign(camp, `cost per conversation is ${money(cpl, ads.currency)} (your limit is ${money(ads.max_cost_per_lead, ads.currency)})`);
      actions.push({ id: camp.id, action: 'paused_expensive' });
    }
  }
  const spent = await monthSpend();
  if (spent >= ads.monthly_cap) {
    const n = await pauseAll(`Monthly cap of ${money(ads.monthly_cap, ads.currency)} reached`);
    if (n) {
      await wa.sendToOwner(wa.text(`🛑 Monthly ad cap reached (${money(spent, ads.currency)}). Paused ${n} ad(s).`));
      actions.push({ action: 'monthly_cap', paused: n });
    }
  }
  return { checked: active.length, actions, monthSpend: spent };
}

module.exports = { proposeCampaign, sendCampaignProposal, launchCampaign, guardAds, pauseAll, clampBudget, money };

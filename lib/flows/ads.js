'use strict';
// Ads made simple for the owner. Three kinds, each approved on WhatsApp:
//   BOOST - promote a post that is already doing well
//   LEADS - get enquiries (WhatsApp chats by default, or an Instant Form)
//   SALES - get purchases (website + Pixel, or WhatsApp chats under the Sales objective)
// GrowthPilot proposes budget + ad text (3 variants), launches only after "Approve",
// then every hour: syncs results, pauses losing ads, watches Meta's ad review,
// enforces cost and monthly limits, pulls form leads and proposes more budget for winners.
const { cfg, loadProfile } = require('../config');
const { q, one, logEvent } = require('../db');
const { askJSON, obj } = require('../claude');
const adsapi = require('../adsapi');
const wa = require('../whatsapp');
const { refreshMetrics } = require('./publish');
const { fmt } = require('../time');
const { businessContext } = require('./content');

const SYMBOL = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED ', SGD: 'S$', AUD: 'A$', CAD: 'C$' };
const money = (n, cur) => `${SYMBOL[cur] || `${cur} `}${Math.round(Number(n)).toLocaleString('en-IN')}`;

const TYPES = {
  boost: { label: 'Boost post', goal: 'more people see and engage with this post', result: 'engagements' },
  leads: { label: 'Get leads', goal: 'people message you on WhatsApp', result: 'WhatsApp chats' },
  sales: { label: 'Get sales', goal: 'people buy', result: 'purchases' },
};

/** What a campaign is counted on, in the owner's words. */
function resultName(camp, c = cfg(), p = loadProfile()) {
  if (camp.type === 'boost') return 'engagements';
  if (camp.type === 'leads') return p.ads.lead_mode === 'form' || camp.meta_form_id ? 'form leads' : 'WhatsApp chats';
  return c.pixelId && p.website ? 'purchases' : 'WhatsApp chats';
}
const resultKind = (name) => ({ 'WhatsApp chats': 'chats', 'form leads': 'form leads', purchases: 'purchases', engagements: 'engagements' }[name]);

/** Cost limit for one result of this campaign. */
function costLimit(camp, ads, name) {
  if (camp.type === 'boost') return null; // boosts are judged by budget only
  return name === 'purchases' ? ads.max_cost_per_sale : ads.max_cost_per_lead;
}

async function monthSpend() {
  const c = cfg();
  if (!c.dryRun && c.adAccountId) {
    try { return await adsapi.accountSpend('this_month'); } catch { /* fall back to local estimate */ }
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

function areaText(p) {
  const special = (p.ads.special_ad_categories || []).filter((x) => x && x !== 'NONE').length;
  const r = p.location?.radius_km ? Math.max(p.location.radius_km, special ? 25 : 0) : null;
  return r ? `${r} km around ${p.city || 'you'}` : p.city || p.country;
}

function proposalMessage(camp, post, p) {
  const cur = p.ads.currency;
  const t = TYPES[camp.type] || TYPES.leads;
  const rname = resultName(camp, cfg(), p);
  const limit = costLimit(camp, p.ads, rname);
  const variants = (camp.variants || []).map((v, i) => `${String.fromCharCode(65 + i)}) ${v.primary_text.slice(0, 160)}${v.primary_text.length > 160 ? '…' : ''}`).join('\n');
  const body = `📣 *${t.label}* – proposal #${camp.id}

Post: "${(post?.idea || post?.caption || '').slice(0, 100)}"
Goal: ${t.goal} (${rname})
Area: ${areaText(p)}

💰 *${money(camp.daily_budget, cur)}/day × ${camp.days} days = ${money(camp.daily_budget * camp.days, cur)} max*
${camp.type === 'boost' ? '' : `\nAd texts (Meta shows all, I keep the best):\n${variants}\n`}
📈 ${camp.expected}
💡 ${camp.rationale}
${limit ? `\n🛡️ Auto-pause if a ${rname.replace(/s$/, '')} costs more than ${money(limit, cur)}.` : ''}`;
  return wa.buttons({
    imageUrl: post?.image_url,
    body,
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
  variants: {
    type: 'array',
    description: '3 different ad texts (different hooks: offer, benefit, social proof/urgency)',
    items: obj({
      primary_text: { type: 'string', description: 'max 300 characters, ends with the action (message us / order now)' },
      headline: { type: 'string', description: 'max 40 characters' },
    }),
  },
  expected: { type: 'string', description: 'honest, cautious expectation in one sentence, e.g. a range of results' },
  rationale: { type: 'string', description: 'one sentence: why this post, type and budget' },
});

async function pickPost(postId, type) {
  if (postId) return one("SELECT * FROM gp_posts WHERE id=$1 AND status='published'", [postId]);
  return one(
    `SELECT * FROM gp_posts p WHERE status='published' AND image_url IS NOT NULL AND published_at > now() - interval '21 days'
       ${type === 'boost' ? 'AND (fb_post_id IS NOT NULL OR ig_media_id IS NOT NULL)' : ''}
       AND NOT EXISTS (SELECT 1 FROM gp_campaigns c WHERE c.post_id=p.id AND c.type=$1 AND c.status IN ('active','completed','launching','paused'))
     ORDER BY score DESC, published_at DESC LIMIT 1`,
    [type],
  );
}

/** Pick the best recent post and send a budget proposal of the given type. */
async function proposeCampaign({ postId = null, type = null } = {}) {
  const p = loadProfile();
  const ads = p.ads;
  const kind = TYPES[type] ? type : (TYPES[ads.default_type] ? ads.default_type : 'leads');
  if (!ads.enabled) return { proposed: false, reason: 'Ads are disabled in business.json (ads.enabled)' };

  const open = await one("SELECT * FROM gp_campaigns WHERE status IN ('proposed','awaiting_budget') ORDER BY id DESC LIMIT 1");
  if (open) {
    await sendCampaignProposal(open, p);
    return { proposed: false, reason: 'A proposal is already waiting for approval; re-sent it', id: open.id };
  }

  await refreshMetrics().catch(() => {});
  const post = await pickPost(postId, kind);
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

  const draft = { type: kind };
  const rname = resultName(draft, cfg(), p);
  const limit = costLimit(draft, ads, rname);
  const past = await q('SELECT type, daily_budget, days, spend, leads, results, status FROM gp_campaigns ORDER BY id DESC LIMIT 6');
  const sales = await salesSummary(90).catch(() => null);
  const gen = await askJSON({
    system: `You are a careful performance marketer for a small local business on Meta (Facebook + Instagram). Be honest and conservative: never promise results. Currency: ${ads.currency}.
Only use offers, prices and facts from the business profile.`,
    prompt: `Business profile:\n${businessContext(p)}

Campaign type: ${TYPES[kind].label} – ${TYPES[kind].goal}; counted on ${rname}.
Post to promote (score ${post.score}, metrics ${JSON.stringify(post.metrics || {})}, format ${post.format}):
${post.caption}

Limits: max ${ads.max_daily_budget}/day, ${ads.min_days}-${ads.max_days} days, remaining this month ${remaining}${limit ? `, target cost per ${rname.replace(/s$/, '')} <= ${limit}` : ''}.
Past campaigns: ${JSON.stringify(past)}
Sales results so far: ${JSON.stringify(sales?.totals || {})}

Propose a daily budget, duration and ${kind === 'boost' ? 'one short ad text (the post text itself is shown; variants are not used for boosts)' : '3 ad text variants'}.`,
    schema: PROPOSAL_SCHEMA,
  });
  const { daily, days } = clampBudget({ daily: gen.daily_budget, days: gen.days }, ads, remaining);
  if (daily < 1 || days < 1) return { proposed: false, reason: 'Budget too small after limits' };
  const variants = (gen.variants || []).slice(0, kind === 'boost' ? 1 : 3)
    .map((v) => ({ primary_text: v.primary_text.slice(0, 500), headline: (v.headline || '').slice(0, 40) }));

  const camp = await one(
    `INSERT INTO gp_campaigns(status, type, post_id, name, daily_budget, days, primary_text, variants, rationale, expected)
     VALUES('proposed',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [kind, post.id, `GP ${kind} #${post.id} ${(post.idea || '').slice(0, 40)}`.trim(), daily, days, variants[0]?.primary_text || '', JSON.stringify(variants), gen.rationale, gen.expected],
  );
  await sendCampaignProposal(camp, p);
  await logEvent('campaign_proposed', { id: camp.id, type: kind, daily, days });
  return { proposed: true, id: camp.id, type: kind, daily, days };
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
      ids = { campaignId: `dry_c_${id}`, adsetId: `dry_as_${id}`, adIds: (camp.variants || [{}]).map((_, i) => `dry_ad_${id}_${i}`), formId: null };
    } else {
      const account = await adsapi.accountInfo();
      if (!account.active) throw new Error(`Ad account is ${account.status_text}`);
      if (p.ads.currency && account.currency !== p.ads.currency.toUpperCase()) {
        throw new Error(`business.json uses ${p.ads.currency} but the ad account bills in ${account.currency}; fix "ads.currency" first`);
      }
      ids = await adsapi.launch({
        type: camp.type, name: camp.name, dailyBudget: camp.daily_budget, currency: account.currency, startsAt, endsAt,
        variants: camp.variants?.length ? camp.variants : [{ primary_text: camp.primary_text, headline: '' }], post, profile: p,
      });
    }
    await q(
      `UPDATE gp_campaigns SET status='active', meta_campaign_id=$2, meta_adset_id=$3, meta_ad_id=$4, meta_ad_ids=$5, meta_form_id=$6,
         starts_at=$7, ends_at=$8, review_status='pending' WHERE id=$1`,
      [id, ids.campaignId, ids.adsetId, ids.adIds[0] || null, JSON.stringify(ids.adIds), ids.formId || null, startsAt, endsAt],
    );
    await wa.sendToOwner(wa.text(`🚀 ${TYPES[camp.type]?.label || 'Ad'} #${id} is live${c.dryRun ? ' (DRY RUN: nothing was spent)' : ''}.
${money(camp.daily_budget, p.ads.currency)}/day until ${fmt(endsAt, p.timezone)}.
Meta reviews new ads (usually within a few hours); I'll tell you if anything is rejected.
I check results every hour. Reply "PAUSE" anytime to stop all ads.`));
    await logEvent('campaign_launched', { id, type: camp.type, ids, dryRun: c.dryRun });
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
  if (!c.dryRun && camp.meta_campaign_id) await adsapi.setStatus(camp.meta_campaign_id, 'PAUSED');
  await q("UPDATE gp_campaigns SET status='paused', pause_reason=$2 WHERE id=$1", [camp.id, reason]);
  await logEvent('campaign_paused', { id: camp.id, reason });
  if (notify) await wa.sendToOwner(wa.text(`⏸️ Paused ad #${camp.id}: ${reason}\nReply "LEADS", "SALES" or "BOOST" for a new proposal.`));
}

async function pauseAll(reason = 'Paused by owner') {
  const active = await q("SELECT * FROM gp_campaigns WHERE status='active'");
  for (const camp of active) await pauseCampaign(camp, reason, false);
  return active.length;
}

// ---------- Sales tracking ----------

/** Record a sale the owner reported ("SOLD 2500"), linked to the lead (and its ad) when known. */
async function recordSale({ amount, leadWaId = null, note = null }) {
  const lead = leadWaId ? await one('SELECT * FROM gp_leads WHERE wa_id=$1', [leadWaId]) : null;
  const sale = await one(
    'INSERT INTO gp_sales(lead_wa_id, campaign_id, amount, note) VALUES($1,$2,$3,$4) RETURNING *',
    [lead?.wa_id || null, lead?.campaign_id || null, amount, note],
  );
  if (lead) await q('UPDATE gp_leads SET sold_amount = sold_amount + $2 WHERE wa_id=$1', [lead.wa_id, amount]);
  await logEvent('sale_recorded', { id: sale.id, amount, lead: lead?.wa_id, campaign: lead?.campaign_id });
  return { sale, lead };
}

/** Pure: cost per lead / per sale / ROAS from totals. */
function unitEconomics({ spend, leads, sales, revenue }) {
  return {
    cpl: leads ? spend / leads : null,
    cps: sales ? spend / sales : null,
    roas: spend ? revenue / spend : null,
    conversion: leads ? sales / leads : null,
  };
}

async function salesSummary(days = 30) {
  const rows = await q(
    `SELECT c.id, c.type, c.status, c.spend::float AS spend, greatest(c.results, c.leads)::int AS results,
       (SELECT count(*) FROM gp_leads l WHERE l.campaign_id=c.id)::int AS leads,
       (SELECT count(*) FROM gp_sales s WHERE s.campaign_id=c.id)::int AS sales,
       (SELECT coalesce(sum(amount),0) FROM gp_sales s WHERE s.campaign_id=c.id)::float AS revenue
     FROM gp_campaigns c WHERE c.meta_campaign_id IS NOT NULL AND c.created_at > now() - ($1 || ' days')::interval ORDER BY c.id DESC`,
    [String(days)],
  );
  const organic = await one(
    `SELECT (SELECT count(*) FROM gp_leads WHERE campaign_id IS NULL AND first_seen > now() - ($1 || ' days')::interval)::int AS leads,
            (SELECT count(*) FROM gp_sales WHERE campaign_id IS NULL AND created_at > now() - ($1 || ' days')::interval)::int AS sales,
            (SELECT coalesce(sum(amount),0) FROM gp_sales WHERE campaign_id IS NULL AND created_at > now() - ($1 || ' days')::interval)::float AS revenue`,
    [String(days)],
  );
  const sum = (k) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  const totals = { spend: sum('spend'), leads: Math.max(sum('leads'), 0), results: sum('results'), sales: sum('sales'), revenue: sum('revenue') };
  return { campaigns: rows.map((r) => ({ ...r, ...unitEconomics(r) })), totals: { ...totals, ...unitEconomics(totals) }, organic };
}

function salesText(s, cur) {
  const t = s.totals;
  const lines = [`💰 *Sales – last 30 days*`, '',
    `Ads: spent ${money(t.spend, cur)} → ${t.leads} leads → ${t.sales} sales = ${money(t.revenue, cur)}`];
  if (t.spend > 0 && t.cpl != null) lines.push(`Cost per lead: ${money(t.cpl, cur)}`);
  if (t.spend > 0 && t.cps != null) lines.push(`Cost per sale: ${money(t.cps, cur)}`);
  if (!t.spend && s.campaigns.length) lines.push('(Spend appears once Meta reports it, usually within a few hours.)');
  if (t.roas != null && t.revenue) lines.push(`Return on ad spend: ${t.roas.toFixed(1)}x (every ${money(1, cur)} spent brought ${money(t.roas, cur)})`);
  lines.push(`Organic (no ad): ${s.organic.leads} leads, ${s.organic.sales} sales = ${money(s.organic.revenue, cur)}`);
  for (const c of s.campaigns.slice(0, 5)) {
    lines.push(`• #${c.id} ${c.type} (${c.status}): ${money(c.spend, cur)}, ${c.leads} leads, ${c.sales} sales${c.roas && c.revenue ? `, ${c.roas.toFixed(1)}x` : ''}`);
  }
  lines.push('', 'Tip: when a customer buys, reply to my lead alert with "SOLD 2500" (or send "SOLD 2500 98xxxxxx").');
  return lines.join('\n');
}

// ---------- Hourly guard ----------

/** Pure: should we propose more budget? */
function shouldScale({ camp, ads, totals, rname, now = Date.now() }) {
  if (camp.type === 'boost' || camp.scale_proposed_budget) return false;
  if (camp.last_scale_at && now - new Date(camp.last_scale_at).getTime() < 3 * 864e5) return false;
  if (Number(camp.daily_budget) >= ads.max_daily_budget) return false;
  if (totals.spend < 2 * Number(camp.daily_budget)) return false; // at least ~2 days of data
  const limit = rname === 'purchases' ? ads.max_cost_per_sale : ads.max_cost_per_lead;
  const roasOk = totals.sales >= 2 && totals.revenue / Math.max(totals.spend, 1) >= ads.target_roas;
  const cplOk = totals.results >= 5 && totals.spend / totals.results <= 0.6 * limit;
  return roasOk || cplOk;
}

async function syncFormLeads(camp, p) {
  if (!camp.meta_form_id || cfg().dryRun) return 0;
  const leads = await adsapi.formLeads(camp.meta_form_id, camp.form_leads_synced_at);
  const fresh = [];
  for (const l of leads) {
    const phone = (l.phone || '').replace(/\D/g, '');
    const id = phone || `form:${l.id}`;
    const ins = await one(
      `INSERT INTO gp_leads(wa_id, name, summary, source, campaign_id, phone, qualified) VALUES($1,$2,$3,'form',$4,$5,true)
       ON CONFLICT (tenant_id, wa_id) DO NOTHING RETURNING *`,
      [id, l.name, Object.entries(l.fields).map(([k, v]) => `${k}: ${v}`).join('; ').slice(0, 500), camp.id, phone || null],
    );
    if (ins) fresh.push(ins);
  }
  await q('UPDATE gp_campaigns SET form_leads_synced_at=now() WHERE id=$1', [camp.id]);
  if (fresh.length) {
    const list = fresh.slice(0, 10).map((l) => `• ${l.name || 'Someone'}${l.phone ? ` – wa.me/${l.phone}` : ''}`).join('\n');
    await wa.sendToOwner(wa.text(`📝 ${fresh.length} new form lead(s) from ad #${camp.id}:\n${list}\n\nCall or message them soon: fast replies win the sale.`));
  }
  return fresh.length;
}

/** Hourly: sync results, review, pause losers, enforce limits, propose scaling. */
async function guardAds() {
  const c = cfg();
  const p = loadProfile();
  const ads = p.ads;
  const cur = ads.currency;
  const active = await q("SELECT * FROM gp_campaigns WHERE status='active'");
  const actions = [];
  for (const camp of active) {
    const rname = resultName(camp, c, p);
    const limit = costLimit(camp, ads, rname);
    const adIds = camp.meta_ad_ids || (camp.meta_ad_id ? [camp.meta_ad_id] : []);
    let totals = { spend: Number(camp.spend), results: Math.max(Number(camp.results), Number(camp.leads)), revenue: 0 };

    if (!c.dryRun) {
      try {
        // 1. Meta's ad review
        const review = await adsapi.adReview(adIds);
        const rejected = review.filter((r) => r.rejected);
        const status = rejected.length === review.length && review.length ? 'rejected' : rejected.length ? 'partly_rejected' : review.some((r) => r.status === 'ACTIVE') ? 'approved' : 'pending';
        if (status !== camp.review_status) {
          await q('UPDATE gp_campaigns SET review_status=$2 WHERE id=$1', [camp.id, status]);
          if (rejected.length) {
            await wa.sendToOwner(wa.text(`🚫 Meta rejected ${rejected.length} of ${review.length} ad(s) in campaign #${camp.id}.\nReason: ${rejected[0].reason || 'not given'}\n${status === 'rejected' ? 'Nothing is running. Reply "LEADS", "SALES" or "BOOST" to try with a different post/text.' : 'The other ads keep running.'}`));
            actions.push({ id: camp.id, action: 'review', status });
          }
          if (status === 'rejected') {
            await pauseCampaign(camp, 'all ads were rejected by Meta', false);
            continue;
          }
        }
        // 2. Results per ad, pause losing variants
        const stats = await adsapi.adStats(camp.meta_campaign_id, resultKind(rname));
        const paused = new Set(camp.paused_ads || []);
        stats.forEach((s) => { s.paused = paused.has(s.ad_id) || rejected.some((r) => r.id === s.ad_id); });
        totals = {
          spend: stats.reduce((a, s) => a + s.spend, 0),
          results: stats.reduce((a, s) => a + s.results, 0),
          revenue: stats.reduce((a, s) => a + s.revenue, 0),
        };
        if (limit) {
          for (const adId of adsapi.pickLosers(stats, limit)) {
            await adsapi.setStatus(adId, 'PAUSED');
            await q("UPDATE gp_campaigns SET paused_ads = paused_ads || $2::jsonb WHERE id=$1", [camp.id, JSON.stringify([adId])]);
            actions.push({ id: camp.id, action: 'paused_ad', ad: adId });
            await logEvent('ad_variant_paused', { campaign: camp.id, ad: adId });
          }
        }
        await q('UPDATE gp_campaigns SET spend=$2, results=$3, leads=$3 WHERE id=$1', [camp.id, totals.spend, totals.results]);
      } catch (e) {
        actions.push({ id: camp.id, error: e.message });
        continue;
      }
    }
    // 3. Form leads
    try { await syncFormLeads(camp, p); } catch (e) { actions.push({ id: camp.id, error: `form leads: ${e.message}` }); }

    // 4. Rules
    const sales = await one('SELECT count(*)::int AS n, coalesce(sum(amount),0)::float AS revenue FROM gp_sales WHERE campaign_id=$1', [camp.id]);
    const revenue = Math.max(totals.revenue, sales.revenue);
    const cpr = totals.results ? totals.spend / totals.results : null;
    if (camp.ends_at && new Date(camp.ends_at) < new Date()) {
      await q("UPDATE gp_campaigns SET status='completed' WHERE id=$1", [camp.id]);
      await wa.sendToOwner(wa.text(`🏁 Ad #${camp.id} finished: spent ${money(totals.spend, cur)}, ${totals.results} ${rname}${cpr ? ` (${money(cpr, cur)} each)` : ''}${sales.n ? `, ${sales.n} sales = ${money(revenue, cur)}` : ''}.`));
      actions.push({ id: camp.id, action: 'completed' });
    } else if (limit && !totals.results && totals.spend >= 3 * limit) {
      await pauseCampaign(camp, `spent ${money(totals.spend, cur)} with no ${rname} yet`);
      actions.push({ id: camp.id, action: 'paused_no_results' });
    } else if (limit && cpr && totals.spend >= 3 * limit && cpr > 1.5 * limit && !(sales.n && revenue / totals.spend >= ads.target_roas)) {
      await pauseCampaign(camp, `each ${rname.replace(/s$/, '')} costs ${money(cpr, cur)} (your limit is ${money(limit, cur)})`);
      actions.push({ id: camp.id, action: 'paused_expensive' });
    } else if (shouldScale({ camp, ads, totals: { ...totals, sales: sales.n, revenue }, rname })) {
      const next = Math.min(ads.max_daily_budget, Math.ceil(Number(camp.daily_budget) * (1 + ads.scale_step)));
      await q('UPDATE gp_campaigns SET scale_proposed_budget=$2 WHERE id=$1', [camp.id, next]);
      await wa.sendToOwner(wa.buttons({
        body: `📈 Ad #${camp.id} is working: ${totals.results} ${rname}${cpr ? ` at ${money(cpr, cur)} each` : ''}${sales.n ? `, ${sales.n} sales = ${money(revenue, cur)} (${(revenue / Math.max(totals.spend, 1)).toFixed(1)}x)` : ''}.\n\nIncrease budget from ${money(camp.daily_budget, cur)} to *${money(next, cur)}/day*? Same end date, same limits.`,
        footer: `Campaign #${camp.id}`,
        buttons: [{ id: `ad:scale:${camp.id}`, title: `✅ Yes, ${money(next, cur)}` }, { id: `ad:noscale:${camp.id}`, title: 'Keep as is' }],
      }));
      actions.push({ id: camp.id, action: 'scale_proposed', to: next });
    }
  }
  // Form leads also arrive for a while after a campaign ends.
  for (const camp of await q("SELECT * FROM gp_campaigns WHERE status IN ('completed','paused') AND meta_form_id IS NOT NULL AND ends_at > now() - interval '7 days'")) {
    await syncFormLeads(camp, p).catch(() => {});
  }
  const spent = await monthSpend();
  if (spent >= ads.monthly_cap) {
    const n = await pauseAll(`Monthly cap of ${money(ads.monthly_cap, cur)} reached`);
    if (n) {
      await wa.sendToOwner(wa.text(`🛑 Monthly ad cap reached (${money(spent, cur)}). Paused ${n} ad(s).`));
      actions.push({ action: 'monthly_cap', paused: n });
    }
  }
  return { checked: active.length, actions, monthSpend: spent };
}

/** Owner approved a budget increase. */
async function applyScale(id) {
  const c = cfg();
  const p = loadProfile();
  const camp = await one("SELECT * FROM gp_campaigns WHERE id=$1 AND status='active' AND scale_proposed_budget IS NOT NULL", [id]);
  if (!camp) return { scaled: false };
  const next = Number(camp.scale_proposed_budget);
  const remainingDays = Math.max(0, (new Date(camp.ends_at) - Date.now()) / 864e5);
  const room = p.ads.monthly_cap - (await monthSpend());
  if ((next - Number(camp.daily_budget)) * remainingDays > room) {
    await q('UPDATE gp_campaigns SET scale_proposed_budget=NULL, last_scale_at=now() WHERE id=$1', [id]);
    await wa.sendToOwner(wa.text(`⚠️ Not enough room in this month's cap for ${money(next, p.ads.currency)}/day. Budget unchanged.`));
    return { scaled: false, reason: 'cap' };
  }
  if (!c.dryRun) {
    const account = await adsapi.accountInfo();
    await adsapi.setDailyBudget(camp.meta_adset_id, next, account.currency);
  }
  await q('UPDATE gp_campaigns SET daily_budget=$2, scale_proposed_budget=NULL, last_scale_at=now() WHERE id=$1', [id, next]);
  await wa.sendToOwner(wa.text(`✅ Ad #${id} budget is now ${money(next, p.ads.currency)}/day.`));
  await logEvent('campaign_scaled', { id, to: next });
  return { scaled: true, to: next };
}

async function declineScale(id) {
  await q('UPDATE gp_campaigns SET scale_proposed_budget=NULL, last_scale_at=now() WHERE id=$1', [id]);
}

// ---------- CHECK ADS ----------

/** Check the Meta setup and let Meta validate a test campaign of each type (nothing goes live, nothing is spent). */
async function checkAds() {
  const c = cfg();
  const p = loadProfile();
  if (!c.metaToken || !c.adAccountId || !c.pageId) {
    const text = '🔧 *Ads check*\n\nMETA_ACCESS_TOKEN, META_AD_ACCOUNT_ID and FB_PAGE_ID must be set in .env first.';
    await wa.sendToOwner(wa.text(text));
    return { ok: false, text };
  }
  const lines = ['🔧 *Ads check*', ''];
  const checks = await adsapi.setupChecks(p);
  for (const ch of checks) lines.push(`${ch.ok ? '✅' : '❌'} ${ch.label}${ch.detail ? `: ${ch.detail}` : ''}`);

  const post = await one("SELECT * FROM gp_posts WHERE status='published' AND image_url IS NOT NULL ORDER BY published_at DESC LIMIT 1")
    || await one('SELECT * FROM gp_posts WHERE image_url IS NOT NULL ORDER BY id DESC LIMIT 1');
  let account = null;
  try { account = await adsapi.accountInfo(); } catch { account = null; }
  const results = [];
  if (!post || !account) {
    lines.push('', '⚠️ Test campaigns skipped: need a post with an image and a working ad account.');
  } else {
    lines.push('', 'Test campaigns (validated by Meta, then deleted):');
    const types = ['leads', 'sales', ...(post.fb_post_id && !/^dry_/.test(post.fb_post_id) ? ['boost'] : [])];
    const now = Date.now();
    for (const type of types) {
      try {
        await adsapi.launch({
          type, name: `GP check ${type} ${new Date().toISOString().slice(0, 16)}`, dailyBudget: Math.max(ads1(p), 1), currency: account.currency,
          startsAt: new Date(now + 864e5), endsAt: new Date(now + 4 * 864e5),
          variants: [{ primary_text: 'Test ad – not published', headline: 'Test' }], post, profile: p, check: true,
        });
        lines.push(`✅ ${TYPES[type].label}`);
        results.push({ type, ok: true });
      } catch (e) {
        lines.push(`❌ ${TYPES[type].label}: ${e.message}`);
        results.push({ type, ok: false, error: e.message });
      }
    }
    if (!types.includes('boost')) lines.push('ℹ️ Boost: checked once a post is published to Facebook.');
  }
  const ok = checks.every((x) => x.ok) && results.every((r) => r.ok);
  lines.push('', ok ? 'All good. Ads can be launched.' : 'Fix the ❌ items, then send "CHECK ADS" again.');
  const text = lines.join('\n');
  await wa.sendToOwner(wa.text(text));
  await logEvent('ads_checked', { ok, checks, results });
  return { ok, checks, results, text };
}
const ads1 = (p) => Math.min(p.ads.max_daily_budget, Math.max(100, p.ads.max_cost_per_lead));

module.exports = {
  proposeCampaign, sendCampaignProposal, launchCampaign, guardAds, pauseAll, clampBudget, money, applyScale, declineScale,
  recordSale, salesSummary, salesText, unitEconomics, shouldScale, checkAds, TYPES, resultName,
};

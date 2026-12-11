'use strict';
// Daily WhatsApp report for the owner.
const { cfg, loadProfile } = require('../config');
const { q, one } = require('../db');
const wa = require('../whatsapp');
const { refreshMetrics } = require('./publish');
const { money } = require('./ads');

async function report() {
  const p = loadProfile();
  await refreshMetrics().catch(() => {});
  const today = "date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1";
  const posted = await q(`SELECT id, idea, metrics, format FROM gp_posts WHERE status='published' AND published_at >= ${today}`, [p.timezone]);
  const pending = (await one("SELECT count(*)::int n FROM gp_posts WHERE status IN ('pending_approval','awaiting_edit')")).n;
  const next24 = (await one("SELECT count(*)::int n FROM gp_posts WHERE status='approved' AND scheduled_at < now() + interval '24 hours'")).n;
  const leads = await one(`SELECT count(*)::int n, count(*) FILTER (WHERE qualified)::int hot FROM gp_leads WHERE first_seen >= ${today}`, [p.timezone]);
  const sales = await one(`SELECT count(*)::int n, coalesce(sum(amount),0)::float amt FROM gp_sales WHERE created_at >= ${today}`, [p.timezone]);
  const camps = await q("SELECT id, type, status, spend, leads FROM gp_campaigns WHERE status IN ('active','paused','completed') AND (ends_at IS NULL OR ends_at > now() - interval '2 days') ORDER BY id");
  const best = await one("SELECT id, idea, score FROM gp_posts WHERE status='published' AND published_at > now() - interval '7 days' ORDER BY score DESC LIMIT 1");
  const cur = p.ads.currency;
  const lines = [
    `📊 *Daily report: ${p.name}*${cfg().dryRun ? ' (DRY RUN)' : ''}`,
    '',
    `📝 Posted today: ${posted.length}${posted.length ? ` (${posted.map((x) => `#${x.id} ${x.format}`).join(', ')})` : ''}`,
    `⏳ Waiting for your approval: ${pending}`,
    `🗓️ Scheduled next 24h: ${next24}`,
    `💬 New leads today: ${leads.n}${leads.hot ? ` (🔥 ${leads.hot} hot)` : ''}`,
    `💰 Sales recorded today: ${sales.n}${sales.n ? ` = ${money(sales.amt, p.ads.currency)}` : ' (reply SOLD 2500 to a lead alert)'}`,
  ];
  if (best && Number(best.score) > 0) lines.push(`🏆 Best post this week: #${best.id} "${(best.idea || '').slice(0, 60)}" (score ${best.score})`);
  if (camps.length) {
    lines.push('', '📣 Ads:');
    for (const c of camps) {
      const cpl = c.leads ? ` · ${money(c.spend / c.leads, cur)}/lead` : '';
      lines.push(`• #${c.id} ${c.type} ${c.status}: ${money(c.spend, cur)} spent · ${c.leads} results${cpl}`);
    }
  }
  if (camps.length) lines.push('Reply RESULTS for cost per sale and return on ad spend.');
  const ai = await one("SELECT coalesce(sum(usd),0)::float usd FROM gp_ai_spend WHERE created_at >= date_trunc('month', now())");
  if (ai.usd > 0) {
    const cap = Number(p.creative.ai_monthly_cap_usd) || 0;
    lines.push('', `✨ AI content this month: $${ai.usd.toFixed(2)} of $${cap} cap (reply AI for details)`);
  }
  if (pending) lines.push('', 'Reply STATUS to see what needs approval.');
  await wa.sendToOwner(wa.text(lines.join('\n')));
  return { sent: true };
}

module.exports = { report };

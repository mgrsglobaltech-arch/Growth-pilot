'use strict';
// Meta Marketing API: builds the three simple campaign types GrowthPilot offers.
//
//   BOOST  - promote a post you already published (Engagement objective, ad uses the post itself)
//   LEADS  - get enquiries: Click-to-WhatsApp chats (default) or an Instant Form
//   SALES  - get purchases: website + Pixel if you have one, otherwise WhatsApp chats under the Sales objective
//
// Everything is created PAUSED and switched on only after every step succeeded;
// on any error the campaign is deleted. `check: true` creates a paused campaign + ad set,
// validates the creative and ad with Meta (validate_only) and deletes it again.
const { fetch } = require('./http');
const { cfg } = require('./config');
const { graph, pageToken, MetaError } = require('./meta');

// Currencies Meta bills without minor units (budget "100" means 100, not 1.00).
const ZERO_DECIMAL = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
const minorUnits = (amount, currency) => Math.round(Number(amount) * (ZERO_DECIMAL.has(String(currency).toUpperCase()) ? 1 : 100));

const act = () => `act_${cfg().adAccountId}`;

const ACCOUNT_STATUS = { 1: 'active', 2: 'disabled', 3: 'unsettled (payment due)', 7: 'pending risk review', 8: 'pending settlement', 9: 'in grace period', 100: 'pending closure', 101: 'closed' };

async function accountInfo() {
  const r = await graph('GET', act(), { fields: 'name,currency,account_status,disable_reason,timezone_name,spend_cap,amount_spent' });
  return { ...r, status_text: ACCOUNT_STATUS[r.account_status] || `status ${r.account_status}`, active: Number(r.account_status) === 1 };
}

/** Pure: the targeting block, following special-ad-category and Advantage+ audience rules. */
function buildTargeting(profile) {
  const ads = profile.ads;
  const special = (ads.special_ad_categories || []).filter((x) => x && x !== 'NONE');
  const t = {};
  const loc = profile.location || {};
  if (loc.lat && loc.lng) {
    // Housing / employment / credit ads must use a radius of at least ~15 miles (25 km).
    const radius = Math.max(Number(loc.radius_km) || 10, special.length ? 25 : 1);
    t.geo_locations = { custom_locations: [{ latitude: loc.lat, longitude: loc.lng, radius, distance_unit: 'kilometer' }] };
  } else {
    t.geo_locations = { countries: [profile.country_code || (String(profile.country || 'IN').length === 2 ? profile.country : 'IN')] };
  }
  if (special.length) {
    // Age, gender and detailed targeting are not allowed for special ad categories.
    t.targeting_automation = { advantage_audience: 0 };
    return t;
  }
  if (ads.advantage_audience) {
    // With Advantage+ audience, age_min is a suggestion (max 25) and age_max must be 65.
    t.age_min = Math.min(Number(ads.age_min) || 18, 25);
    t.age_max = 65;
    t.targeting_automation = { advantage_audience: 1 };
  } else {
    t.age_min = Number(ads.age_min) || 18;
    t.age_max = Number(ads.age_max) || 65;
    t.targeting_automation = { advantage_audience: 0 };
  }
  return t;
}

/**
 * Pure: campaign + ad set settings for a campaign type.
 * Returns {objective, optimization_goal, destination_type, promoted_object, cta, link}.
 */
function plan({ type, leadMode = 'whatsapp', pixelId = '', website = '', pageId, waNumber = '' }) {
  const waPromoted = { page_id: pageId, ...(waNumber ? { whatsapp_phone_number: waNumber } : {}) };
  const wa = { cta: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } }, link: 'https://api.whatsapp.com/send' };
  if (type === 'boost') {
    return { objective: 'OUTCOME_ENGAGEMENT', optimization_goal: 'POST_ENGAGEMENT', destination_type: 'ON_POST', promoted_object: null, cta: null, link: null, result: 'engagements' };
  }
  if (type === 'sales') {
    if (pixelId && website) {
      return {
        objective: 'OUTCOME_SALES', optimization_goal: 'OFFSITE_CONVERSIONS', destination_type: 'WEBSITE',
        promoted_object: { pixel_id: pixelId, custom_event_type: 'PURCHASE' },
        cta: { type: 'SHOP_NOW', value: { link: website } }, link: website, result: 'purchases',
      };
    }
    return { objective: 'OUTCOME_SALES', optimization_goal: 'CONVERSATIONS', destination_type: 'WHATSAPP', promoted_object: waPromoted, ...wa, result: 'chats' };
  }
  if (leadMode === 'form') {
    return {
      objective: 'OUTCOME_LEADS', optimization_goal: 'LEAD_GENERATION', destination_type: 'ON_AD',
      promoted_object: { page_id: pageId }, cta: { type: 'SIGN_UP' }, link: website || 'http://fb.me/', result: 'form leads',
    };
  }
  return { objective: 'OUTCOME_ENGAGEMENT', optimization_goal: 'CONVERSATIONS', destination_type: 'WHATSAPP', promoted_object: waPromoted, ...wa, result: 'chats' };
}

async function uploadAdImage(imageUrl) {
  const img = await fetch(imageUrl, { timeoutMs: 30000 });
  if (!img.ok) throw new MetaError(`Could not download ad image (${img.status})`);
  const bytes = Buffer.from(await img.arrayBuffer()).toString('base64');
  const r = await graph('POST', `${act()}/adimages`, { bytes });
  const first = Object.values(r.images || {})[0];
  if (!first?.hash) throw new MetaError('Ad image upload returned no hash');
  return first.hash;
}

/** Instant Form for LEADS (form mode). Needs a privacy policy URL; Meta requires one for lead ads. */
async function createLeadForm({ name, profile }) {
  const c = cfg();
  const privacy = profile.privacy_policy_url || profile.ads.privacy_policy_url;
  if (!privacy) throw new MetaError('Instant Form ads need "privacy_policy_url" in business.json');
  const r = await graph('POST', `${c.pageId}/leadgen_forms`, {
    name: `${name} form`.slice(0, 100),
    questions: [{ type: 'FULL_NAME' }, { type: 'PHONE' }, ...(profile.ads.form_question ? [{ type: 'CUSTOM', key: 'need', label: profile.ads.form_question }] : [])],
    privacy_policy: { url: privacy, link_text: 'Privacy policy' },
    follow_up_action_url: profile.website || privacy,
    block_display_for_non_targeted_viewer: true,
  }, await pageToken());
  return r.id;
}

/** Pure: creative bodies (one per text variant, or one for boost). */
function buildCreatives({ type, p, post, variants, imageHash, formId, name }) {
  const c = cfg();
  if (type === 'boost') {
    if (post.fb_post_id) return [{ name: `${name} - boost`, object_story_id: post.fb_post_id }];
    if (post.ig_media_id) {
      return [{ name: `${name} - boost`, object_id: c.pageId, instagram_user_id: c.igUserId, source_instagram_media_id: post.ig_media_id }];
    }
    throw new MetaError('This post has not been published yet, so it cannot be boosted');
  }
  return variants.map((v, i) => {
    const link = { image_hash: imageHash, message: v.primary_text, link: p.link };
    if (v.headline) link.name = v.headline;
    if (p.cta) link.call_to_action = formId ? { type: 'SIGN_UP', value: { lead_gen_form_id: formId } } : p.cta;
    return {
      name: `${name} - creative ${String.fromCharCode(65 + i)}`,
      object_story_spec: { page_id: c.pageId, ...(c.igUserId ? { instagram_user_id: c.igUserId } : {}), link_data: link },
    };
  });
}

/**
 * Create a campaign. Returns {campaignId, adsetId, adIds, formId}.
 * opts: {type, name, dailyBudget, currency, startsAt, endsAt, variants:[{primary_text, headline}], post, profile, check}
 */
async function launch({ type, name, dailyBudget, currency, startsAt, endsAt, variants, post, profile, check = false }) {
  const c = cfg();
  const p = plan({
    type, leadMode: profile.ads.lead_mode, pixelId: c.pixelId, website: profile.website, pageId: c.pageId, waNumber: c.waBusinessNumber,
  });
  const special = (profile.ads.special_ad_categories || []).filter((x) => x && x !== 'NONE');
  const created = { adIds: [] };
  const validate = check ? { execution_options: ['validate_only'] } : {};
  try {
    const campaign = await graph('POST', `${act()}/campaigns`, {
      name, objective: p.objective, status: 'PAUSED', special_ad_categories: special, is_adset_budget_sharing_enabled: false,
    });
    created.campaignId = campaign.id;

    const adset = await graph('POST', `${act()}/adsets`, {
      name: `${name} - ad set`,
      campaign_id: created.campaignId,
      daily_budget: minorUnits(dailyBudget, currency),
      billing_event: 'IMPRESSIONS',
      optimization_goal: p.optimization_goal,
      destination_type: p.destination_type,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      ...(p.promoted_object ? { promoted_object: p.promoted_object } : {}),
      targeting: buildTargeting(profile),
      start_time: new Date(startsAt).toISOString(),
      end_time: new Date(endsAt).toISOString(),
      status: 'PAUSED',
    });
    created.adsetId = adset.id;

    if (type === 'leads' && profile.ads.lead_mode === 'form' && !check) created.formId = await createLeadForm({ name, profile });
    const imageHash = type === 'boost' ? null : await uploadAdImage(post.image_url);
    // In a check, an Instant Form is not created (forms cannot be deleted), so form ads are not validated.
    const skipAds = check && p.optimization_goal === 'LEAD_GENERATION';
    const creatives = skipAds ? [] : buildCreatives({ type, p, post, variants, imageHash, formId: created.formId || null, name });

    for (const [i, body] of creatives.entries()) {
      const adName = `${name} - ad ${String.fromCharCode(65 + i)}`;
      if (check) {
        await graph('POST', `${act()}/adcreatives`, { ...body, ...validate });
        await graph('POST', `${act()}/ads`, { name: adName, adset_id: created.adsetId, creative: body, status: 'PAUSED', ...validate });
        continue;
      }
      const cr = await graph('POST', `${act()}/adcreatives`, body);
      const ad = await graph('POST', `${act()}/ads`, { name: adName, adset_id: created.adsetId, creative: { creative_id: cr.id }, status: 'PAUSED' });
      created.adIds.push(ad.id);
    }
    if (check) {
      await graph('POST', created.campaignId, { status: 'DELETED' }).catch(() => {});
      return { ...created, checked: true, plan: p };
    }
    for (const id of [...created.adIds, created.adsetId, created.campaignId]) await graph('POST', id, { status: 'ACTIVE' });
    return { ...created, plan: p };
  } catch (e) {
    if (created.campaignId) await graph('POST', created.campaignId, { status: 'DELETED' }).catch(() => {});
    throw e;
  }
}

async function setStatus(objectId, status) {
  return graph('POST', objectId, { status });
}

async function setDailyBudget(adsetId, amount, currency) {
  return graph('POST', adsetId, { daily_budget: minorUnits(amount, currency) });
}

/** Review state of ads: [{id, status, rejected, reason}]. */
async function adReview(adIds) {
  if (!adIds?.length) return [];
  const r = await graph('GET', '', { ids: adIds.join(','), fields: 'effective_status,ad_review_feedback,issues_info' });
  return adIds.map((id) => {
    const a = r[id] || {};
    const fb = a.ad_review_feedback?.global || {};
    const reason = Object.values(fb).join(' ') || (a.issues_info || []).map((x) => x.error_summary || x.error_message).join(' ');
    return { id, status: a.effective_status || 'UNKNOWN', rejected: a.effective_status === 'DISAPPROVED', reason: reason.slice(0, 300) };
  });
}

const RESULT_ACTIONS = {
  chats: ['onsite_conversion.messaging_conversation_started_7d'],
  'form leads': ['lead', 'onsite_conversion.lead_grouped', 'leadgen_grouped'],
  purchases: ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase'],
  engagements: ['post_engagement'],
};

/** Per-ad spend / results / revenue for a campaign. */
async function adStats(campaignId, resultKind) {
  const r = await graph('GET', `${campaignId}/insights`, {
    level: 'ad', fields: 'ad_id,spend,actions,action_values,impressions,clicks', date_preset: 'maximum', limit: 50,
  });
  const keys = new Set(RESULT_ACTIONS[resultKind] || RESULT_ACTIONS.chats);
  return (r.data || []).map((row) => {
    const pick = (list) => {
      const found = (list || []).filter((a) => keys.has(a.action_type));
      // Several action types can count the same thing; use the largest instead of adding them up.
      return found.length ? Math.max(...found.map((a) => Number(a.value || 0))) : 0;
    };
    return {
      ad_id: row.ad_id, spend: Number(row.spend || 0), results: pick(row.actions), revenue: pick(row.action_values),
      impressions: Number(row.impressions || 0), clicks: Number(row.clicks || 0),
    };
  });
}

/**
 * Pure: which ads to pause. With 2+ running ads and enough spend, pause any ad whose cost per
 * result is more than 1.8x the best ad's (or that has no results after spending 1.5x the limit),
 * but always keep the best one running.
 */
function pickLosers(stats, maxCost) {
  const live = stats.filter((s) => !s.paused);
  if (live.length < 2) return [];
  const cpr = (s) => (s.results > 0 ? s.spend / s.results : Infinity);
  const best = [...live].sort((a, b) => cpr(a) - cpr(b) || b.results - a.results)[0];
  return live.filter((s) => s !== best && (
    (s.results === 0 && s.spend >= 1.5 * maxCost)
    || (s.results > 0 && cpr(best) < Infinity && cpr(s) > 1.8 * cpr(best) && s.spend >= maxCost)
  )).map((s) => s.ad_id);
}

/** New Instant Form leads since `since`: [{id, created, name, phone, fields}]. */
async function formLeads(formId, since) {
  const params = { fields: 'created_time,field_data', limit: 100 };
  if (since) params.filtering = [{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(new Date(since).getTime() / 1000) }];
  const r = await graph('GET', `${formId}/leads`, params, await pageToken());
  return (r.data || []).map((l) => {
    const f = Object.fromEntries((l.field_data || []).map((x) => [x.name, (x.values || []).join(', ')]));
    return { id: l.id, created: l.created_time, name: f.full_name || f.first_name || null, phone: f.phone_number || f.phone || null, fields: f };
  });
}

async function accountSpend(datePreset) {
  const r = await graph('GET', `${act()}/insights`, { fields: 'spend', date_preset: datePreset });
  return Number(r.data?.[0]?.spend || 0);
}

/** Setup checks for CHECK ADS: token, ad account, page, Instagram, WhatsApp link, pixel. */
async function setupChecks(profile) {
  const c = cfg();
  const out = [];
  const add = (ok, label, detail = '') => out.push({ ok, label, detail });
  try {
    const perms = await graph('GET', 'me/permissions', {});
    const granted = new Set((perms.data || []).filter((x) => x.status === 'granted').map((x) => x.permission));
    const need = ['ads_management', 'pages_manage_posts', 'pages_read_engagement', 'instagram_content_publish', 'whatsapp_business_messaging', 'leads_retrieval', 'pages_manage_ads'];
    const missing = need.filter((x) => !granted.has(x));
    add(!missing.length || granted.size === 0, 'Token permissions', missing.length && granted.size ? `missing: ${missing.join(', ')}` : 'ok');
  } catch (e) { add(false, 'Token permissions', e.message); }
  try {
    const a = await accountInfo();
    const cur = String(profile.ads.currency || '').toUpperCase();
    add(a.active, 'Ad account', `${a.name || c.adAccountId}: ${a.status_text}`);
    add(!cur || cur === a.currency, 'Currency', cur && cur !== a.currency ? `business.json says ${cur} but the ad account bills in ${a.currency}` : a.currency);
  } catch (e) { add(false, 'Ad account', e.message); }
  try {
    const pg = await graph('GET', c.pageId, { fields: 'name,instagram_business_account,leadgen_tos_accepted' }, await pageToken());
    add(true, 'Facebook Page', pg.name);
    const ig = pg.instagram_business_account?.id;
    add(Boolean(ig) && (!c.igUserId || ig === c.igUserId), 'Instagram linked to Page', ig ? (c.igUserId && ig !== c.igUserId ? `Page is linked to ${ig}, .env has ${c.igUserId}` : ig) : 'no Instagram account linked');
    if (profile.ads.lead_mode === 'form') {
      add(pg.leadgen_tos_accepted !== false, 'Lead ads terms', pg.leadgen_tos_accepted === false ? 'accept at facebook.com/ads/leadgen/tos' : 'ok');
      add(Boolean(profile.privacy_policy_url || profile.ads.privacy_policy_url), 'Privacy policy URL', 'needed for Instant Forms');
    }
  } catch (e) { add(false, 'Facebook Page', e.message); }
  if (c.pixelId) {
    try {
      const px = await graph('GET', c.pixelId, { fields: 'name,last_fired_time' });
      add(Boolean(px.last_fired_time), 'Pixel', px.last_fired_time ? `${px.name}, last event ${px.last_fired_time}` : `${px.name}: no events received yet`);
    } catch (e) { add(false, 'Pixel', e.message); }
  } else {
    add(true, 'Pixel', 'not set: SALES ads will use WhatsApp chats');
  }
  return out;
}

module.exports = {
  minorUnits, buildTargeting, plan, buildCreatives, launch, setStatus, setDailyBudget, adReview, adStats, pickLosers,
  formLeads, accountInfo, accountSpend, setupChecks, uploadAdImage, ZERO_DECIMAL,
};

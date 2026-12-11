'use strict';
// Meta Graph API: Facebook Page + Instagram publishing, insights, and
// Click-to-WhatsApp ad campaigns (Marketing API).
const { cfg } = require('./config');

class MetaError extends Error {}

async function graph(method, path, params = {}, token) {
  const c = cfg();
  const url = new URL(`${c.graphBase}/${c.graphVersion}/${path}`);
  const opts = { method, headers: { Authorization: `Bearer ${token || c.metaToken}` }, signal: AbortSignal.timeout(60000) };
  if (method === 'GET') {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  } else {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(params);
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok || data.error) {
    const err = new MetaError(`Meta API ${method} /${path} failed: ${data.error?.error_user_msg || data.error?.message || `HTTP ${res.status}`}`);
    err.code = data.error?.code;
    err.subcode = data.error?.error_subcode;
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pageTokenCache = null;
async function pageToken() {
  const c = cfg();
  if (c.pageToken) return c.pageToken;
  if (!pageTokenCache) {
    const r = await graph('GET', c.pageId, { fields: 'access_token' });
    pageTokenCache = r.access_token;
  }
  return pageTokenCache;
}

function fullCaption(post) {
  return [post.caption, post.hashtags].filter(Boolean).join('\n\n');
}

// ---------- Publishing ----------

async function publishFacebookPhoto(post) {
  const c = cfg();
  const r = await graph('POST', `${c.pageId}/photos`, { url: post.image_url, caption: fullCaption(post), published: true }, await pageToken());
  return r.post_id || r.id;
}

async function publishInstagramImage(post) {
  const c = cfg();
  const container = await graph('POST', `${c.igUserId}/media`, { image_url: post.image_url, caption: fullCaption(post) });
  for (let i = 0; i < 10; i++) {
    const s = await graph('GET', container.id, { fields: 'status_code' });
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new MetaError(`Instagram could not process the image (${s.status_code})`);
    await sleep(3000);
  }
  const r = await graph('POST', `${c.igUserId}/media_publish`, { creation_id: container.id });
  return r.id;
}

// ---------- Insights ----------

async function instagramMetrics(mediaId) {
  const r = await graph('GET', `${mediaId}/insights`, { metric: 'reach,likes,comments,shares,saved' });
  const out = {};
  for (const m of r.data || []) out[m.name] = m.values?.[0]?.value ?? m.total_value?.value ?? 0;
  return out;
}

async function facebookMetrics(postId) {
  const r = await graph('GET', postId, { fields: 'shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)' }, await pageToken());
  return {
    reactions: r.reactions?.summary?.total_count || 0,
    comments: r.comments?.summary?.total_count || 0,
    shares: r.shares?.count || 0,
  };
}

// ---------- Ads (Click-to-WhatsApp) ----------

async function uploadAdImage(imageUrl) {
  const c = cfg();
  const img = await fetch(imageUrl, { signal: AbortSignal.timeout(30000) });
  if (!img.ok) throw new MetaError(`Could not download ad image (${img.status})`);
  const bytes = Buffer.from(await img.arrayBuffer()).toString('base64');
  const r = await graph('POST', `act_${c.adAccountId}/adimages`, { bytes });
  const first = Object.values(r.images || {})[0];
  if (!first?.hash) throw new MetaError('Ad image upload returned no hash');
  return first.hash;
}

/**
 * Creates a Click-to-WhatsApp campaign, ad set, creative and ad (all PAUSED),
 * then switches them ACTIVE. On failure it deletes what it created.
 */
async function launchCtwaCampaign({ name, dailyBudget, startsAt, endsAt, primaryText, imageUrl, profile }) {
  const c = cfg();
  const act = `act_${c.adAccountId}`;
  const ads = profile.ads;
  const created = {};
  try {
    const campaign = await graph('POST', `${act}/campaigns`, {
      name,
      objective: 'OUTCOME_ENGAGEMENT',
      status: 'PAUSED',
      special_ad_categories: ads.special_ad_categories || [],
      is_adset_budget_sharing_enabled: false,
    });
    created.campaignId = campaign.id;

    const targeting = { age_min: ads.age_min, age_max: ads.age_max, targeting_automation: { advantage_audience: 0 } };
    if (profile.location?.lat && profile.location?.lng) {
      targeting.geo_locations = {
        custom_locations: [{ latitude: profile.location.lat, longitude: profile.location.lng, radius: profile.location.radius_km || 10, distance_unit: 'kilometer' }],
      };
    } else {
      targeting.geo_locations = { countries: [profile.country || 'IN'] };
    }
    const promoted = { page_id: c.pageId };
    if (c.waBusinessNumber) promoted.whatsapp_phone_number = c.waBusinessNumber;

    const adset = await graph('POST', `${act}/adsets`, {
      name: `${name} - ad set`,
      campaign_id: created.campaignId,
      daily_budget: Math.round(Number(dailyBudget) * 100), // minor units (paise / cents)
      billing_event: 'IMPRESSIONS',
      optimization_goal: 'CONVERSATIONS',
      destination_type: 'WHATSAPP',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      promoted_object: promoted,
      targeting,
      start_time: new Date(startsAt).toISOString(),
      end_time: new Date(endsAt).toISOString(),
      status: 'PAUSED',
    });
    created.adsetId = adset.id;

    const imageHash = await uploadAdImage(imageUrl);
    const creative = await graph('POST', `${act}/adcreatives`, {
      name: `${name} - creative`,
      object_story_spec: {
        page_id: c.pageId,
        link_data: {
          image_hash: imageHash,
          message: primaryText,
          link: 'https://api.whatsapp.com/send',
          call_to_action: { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } },
        },
      },
    });
    const ad = await graph('POST', `${act}/ads`, { name: `${name} - ad`, adset_id: created.adsetId, creative: { creative_id: creative.id }, status: 'PAUSED' });
    created.adId = ad.id;

    for (const id of [created.adId, created.adsetId, created.campaignId]) await graph('POST', id, { status: 'ACTIVE' });
    return created;
  } catch (e) {
    if (created.campaignId) await graph('POST', created.campaignId, { status: 'DELETED' }).catch(() => {});
    throw e;
  }
}

async function setStatus(objectId, status) {
  return graph('POST', objectId, { status });
}

const LEAD_ACTIONS = new Set(['onsite_conversion.messaging_conversation_started_7d', 'lead', 'onsite_conversion.lead_grouped']);

async function campaignInsights(campaignId) {
  const r = await graph('GET', `${campaignId}/insights`, { fields: 'spend,actions', date_preset: 'maximum' });
  const row = r.data?.[0] || {};
  const leads = (row.actions || []).filter((a) => LEAD_ACTIONS.has(a.action_type)).reduce((s, a) => s + Number(a.value || 0), 0);
  return { spend: Number(row.spend || 0), leads };
}

async function accountSpend(datePreset) {
  const c = cfg();
  const r = await graph('GET', `act_${c.adAccountId}/insights`, { fields: 'spend', date_preset: datePreset });
  return Number(r.data?.[0]?.spend || 0);
}

module.exports = {
  graph, MetaError, publishFacebookPhoto, publishInstagramImage, instagramMetrics, facebookMetrics,
  launchCtwaCampaign, setStatus, campaignInsights, accountSpend, fullCaption,
};

'use strict';
// Meta Graph API: Facebook Page + Instagram publishing, insights, and
// Click-to-WhatsApp ad campaigns (Marketing API).
const { fetch } = require('./http');
const { cfg } = require('./config');

class MetaError extends Error {}

async function graph(method, path, params = {}, token) {
  const c = cfg();
  const url = new URL(`${c.graphBase}/${c.graphVersion}/${path}`);
  const opts = { method, headers: { Authorization: `Bearer ${token || c.metaToken}` }, timeoutMs: 60000 };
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

const pageTokenCache = new Map(); // per tenant and Page
async function pageToken() {
  const c = cfg();
  if (c.pageToken) return c.pageToken;
  const key = `${c.tenantId}:${c.pageId}`;
  if (!pageTokenCache.has(key)) {
    const r = await graph('GET', c.pageId, { fields: 'access_token' });
    pageTokenCache.set(key, r.access_token);
  }
  return pageTokenCache.get(key);
}

function fullCaption(post) {
  return [post.caption, post.hashtags].filter(Boolean).join('\n\n');
}

// ---------- Publishing ----------

/** Wait for an Instagram container to finish processing (images: seconds, reels: minutes). */
async function waitContainer(id, { tries = 10, delayMs = 3000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const s = await graph('GET', id, { fields: 'status_code,status' });
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new MetaError(`Instagram could not process the media (${s.status_code}${s.status ? `: ${s.status}` : ''})`);
    await sleep(delayMs);
  }
  throw new MetaError('Instagram is still processing the media; will retry');
}

const items = (post) => (post.media?.items?.length ? post.media.items.map((i) => i.url) : [post.image_url]);

async function publishFacebook(post) {
  const c = cfg();
  const token = await pageToken();
  if (post.format === 'reel' && post.media?.video_url) {
    const r = await graph('POST', `${c.pageId}/videos`, { file_url: post.media.video_url, description: fullCaption(post), published: true }, token);
    // A page video's story id is page_video for boosting.
    const v = await graph('GET', r.id, { fields: 'post_id' }, token).catch(() => ({}));
    return v.post_id ? (String(v.post_id).includes('_') ? v.post_id : `${c.pageId}_${v.post_id}`) : `${c.pageId}_${r.id}`;
  }
  const urls = items(post);
  if (post.format === 'carousel' && urls.length > 1) {
    const ids = [];
    for (const url of urls.slice(0, 10)) ids.push((await graph('POST', `${c.pageId}/photos`, { url, published: false }, token)).id);
    const r = await graph('POST', `${c.pageId}/feed`, { message: fullCaption(post), attached_media: ids.map((id) => ({ media_fbid: id })) }, token);
    return r.id;
  }
  const r = await graph('POST', `${c.pageId}/photos`, { url: urls[0], caption: fullCaption(post), published: true }, token);
  return r.post_id || r.id;
}

async function publishInstagram(post) {
  const c = cfg();
  const ai = post.ai_generated ? { is_ai_generated: true } : {};
  let containerId;
  if (post.format === 'reel' && post.media?.video_url) {
    const cont = await graph('POST', `${c.igUserId}/media`, {
      media_type: 'REELS', video_url: post.media.video_url, caption: fullCaption(post), share_to_feed: true,
      ...(post.media.cover_url ? { cover_url: post.media.cover_url } : {}), ...ai,
    });
    containerId = cont.id;
    await waitContainer(containerId, { tries: 40, delayMs: 8000 });
  } else if (post.format === 'carousel' && items(post).length > 1) {
    const children = [];
    for (const url of items(post).slice(0, 10)) {
      children.push((await graph('POST', `${c.igUserId}/media`, { image_url: url, is_carousel_item: true })).id);
    }
    for (const id of children) await waitContainer(id);
    const cont = await graph('POST', `${c.igUserId}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: fullCaption(post), ...ai });
    containerId = cont.id;
    await waitContainer(containerId);
  } else {
    const cont = await graph('POST', `${c.igUserId}/media`, { image_url: items(post)[0], caption: fullCaption(post), ...ai });
    containerId = cont.id;
    await waitContainer(containerId);
  }
  const r = await graph('POST', `${c.igUserId}/media_publish`, { creation_id: containerId });
  const info = await graph('GET', r.id, { fields: 'permalink' }).catch(() => ({}));
  return { id: r.id, permalink: info.permalink || null };
}

// Kept for older callers.
const publishFacebookPhoto = publishFacebook;
const publishInstagramImage = async (post) => (await publishInstagram(post)).id;

/** Hours (0-23) when the account's followers are online, if Instagram reports it. */
async function instagramOnlineFollowers() {
  const c = cfg();
  const r = await graph('GET', `${c.igUserId}/insights`, { metric: 'online_followers', period: 'lifetime' });
  return r.data?.[0]?.values?.[0]?.value || null;
}

// ---------- Insights ----------

async function instagramMetrics(mediaId) {
  // "views" is reported for newer media; fall back to the basic set when it is not available.
  const r = await graph('GET', `${mediaId}/insights`, { metric: 'reach,likes,comments,shares,saved,views' })
    .catch(() => graph('GET', `${mediaId}/insights`, { metric: 'reach,likes,comments,shares,saved' }));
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

module.exports = {
  graph, MetaError, pageToken, sleep, publishFacebook, publishInstagram, publishFacebookPhoto, publishInstagramImage,
  instagramMetrics, facebookMetrics, instagramOnlineFollowers, fullCaption,
};

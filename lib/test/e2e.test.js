'use strict';
// End-to-end test of the engine against the mock APIs and a real Postgres.
// Needs: TEST_DATABASE_URL (a throwaway database; tables are dropped).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMock } = require('../../mock/server');

if (!process.env.TEST_DATABASE_URL) {
  test('e2e (skipped: set TEST_DATABASE_URL to a throwaway Postgres database)', { skip: true }, () => {});
  return;
}

const OWNER = '919000000001';
const LEAD = '919000000099';
const SECRET = 'test_app_secret';

let mock;
let base;
let gp;
let db;

function webhook(msgs, { secret = SECRET } = {}) {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { contacts: msgs.map((m) => ({ wa_id: m.from, profile: { name: m.name || 'Test' } })), messages: msgs } }] }],
  };
  const rawBody = JSON.stringify(body);
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return gp.handleWhatsApp({ body, rawBody, signature });
}
let seq = 0;
const txt = (from, body) => ({ id: `wamid.in${++seq}`, from, type: 'text', text: { body } });
const img = (from, caption) => ({ id: `wamid.in${++seq}`, from, type: 'image', image: { id: `wamedia${seq}`, mime_type: 'image/jpeg', ...(caption ? { caption } : {}) } });
const tap = (from, id) => ({ id: `wamid.in${++seq}`, from, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'x' } } });

const calls = () => mock.calls.splice(0);
const waSends = (cs) => cs.filter((c) => c.path.endsWith('/messages') && c.body.messaging_product);
const claudeCalls = (cs, prop) => cs.filter((c) => c.path.startsWith('/v1/messages') && (!prop || Object.keys(c.body.output_config?.format?.schema?.properties || {}).includes(prop)));
let profilePath;
let profile;
const saveProfile = () => fs.writeFileSync(profilePath, JSON.stringify(profile));

test.before(async () => {
  mock = createMock();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${mock.server.address().port}`;
  mock.state.ownerWa = OWNER;
  mock.state.igId = 'ig1';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-'));
  profile = JSON.parse(fs.readFileSync(path.join(__dirname, '../../config/business.example.json'), 'utf8'));
  profile.photo_library = [{ url: `${base}/img/1.jpg`, description: 'biryani' }, { url: `${base}/img/2.jpg`, description: 'restaurant interior' }];
  profile.ads.enabled = true;
  profile.ads.max_daily_budget = 1000;
  profile.ads.max_cost_per_lead = 100;
  profilePath = path.join(dir, 'business.json');
  saveProfile();

  Object.assign(process.env, {
    GP_ENV_FILE: path.join(dir, 'none.env'),
    BUSINESS_PROFILE_PATH: path.join(dir, 'business.json'),
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    DRY_RUN: 'false',
    ANTHROPIC_API_KEY: 'test-key',
    ANTHROPIC_BASE_URL: base,
    META_GRAPH_BASE_URL: base,
    META_ACCESS_TOKEN: 'mock_token',
    META_APP_SECRET: SECRET,
    FB_PAGE_ID: 'page1',
    IG_USER_ID: 'ig1',
    META_AD_ACCOUNT_ID: 'act_555',
    WA_PHONE_NUMBER_ID: 'phone1',
    WA_VERIFY_TOKEN: 'verify-me',
    OWNER_WHATSAPP: `+${OWNER}`,
    WA_WAKEUP_TEMPLATE: 'gp_updates_waiting',
    TRENDS_RSS_URL: `${base}/trends/rss`,
    MEDIA_SERVICE_URL: base,
    HOLIDAY_ICS_URL: `${base}/holidays.ics`,
  });
  gp = require('..');
  db = gp._internal.db;
  await db.q('DROP TABLE IF EXISTS gp_campaigns, gp_posts, gp_outbox, gp_state, gp_leads, gp_lead_messages, gp_processed_messages, gp_events, gp_assets, gp_sales, gp_msg_map, gp_ai_spend CASCADE');
  await db.close();
});

test.after(async () => {
  await db.close();
  mock.server.close();
});

test('health check reports configuration', async () => {
  const h = await gp.healthCheck();
  assert.equal(h.ok, true);
  assert.equal(h.business, 'Spice Route Kitchen');
  assert.equal(h.configured.whatsapp, true);
  assert.equal(h.configured.mediaService, true);
});

test('webhook verification handshake', () => {
  assert.deepEqual(gp.verifyWhatsApp({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '42' }), { status: 200, body: '42' });
  assert.equal(gp.verifyWhatsApp({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '42' }).status, 403);
});

test('planning creates posts; owner window closed -> queued + wake-up template', async () => {
  calls();
  const r = await gp.planContent();
  assert.equal(r.created, 2);
  assert.deepEqual(r.formats, ['carousel', 'image'], 'format mix: carousel first (few photos -> at most 1 reel)');
  const cs = calls();
  const describe = claudeCalls(cs, 'quality');
  assert.equal(describe.length, 2, 'each library photo described once with vision');
  assert.equal(describe[0].body.messages[0].content.find((b) => b.type === 'image').source.type, 'base64');
  const claude = claudeCalls(cs, 'posts')[0];
  assert.ok(claude, 'Claude was called');
  assert.equal(claude.body.model, 'claude-opus-5-5');
  const prompt = JSON.stringify(claude.body.messages);
  assert.match(prompt, /Hyderabad rain/, 'trends are in the prompt');
  assert.match(prompt, /plate of chicken biryani/, 'library descriptions are in the prompt');
  assert.match(prompt, /- carousel/, 'slot formats are in the prompt');
  assert.equal(claudeCalls(cs, 'fixed').length, 2, 'every post was QA-reviewed');
  const render = cs.filter((c) => c.path === '/render/images');
  assert.equal(render.length, 2);
  assert.equal(render[0].body.slides.length, 4, 'carousel rendered as 4 slides');
  assert.equal(render[0].body.slides[1].data.index, 1, 'list slides are numbered');
  assert.equal(render[0].body.brand.name, 'Spice Route Kitchen');
  const sends = waSends(cs);
  assert.equal(sends.length, 1, 'only the wake-up template is sent');
  assert.equal(sends[0].body.type, 'template');
  assert.equal(sends[0].body.template.components[0].parameters[0].text, '2', 'counts posts, not preview images');
  const posts = await db.q('SELECT * FROM gp_posts ORDER BY id');
  assert.deepEqual(posts.map((p) => p.status), ['pending_approval', 'pending_approval']);
  assert.ok(posts.every((p) => p.image_url && p.hashtags.includes('#foodie') && p.qa.ok));
  assert.equal(posts[0].media.items.length, 4);
  const assets = await db.q('SELECT * FROM gp_assets ORDER BY id');
  assert.equal(assets.length, 2);
  assert.ok(assets.every((a) => a.uses >= 1), 'used photos are counted for rotation');
});

test('re-planning does not double-book slots', async () => {
  const r = await gp.planContent();
  assert.equal(r.created, 0);
});

test('bad signature is rejected, nothing processed', async () => {
  calls();
  const r = await webhook([txt(OWNER, 'PLAN')], { secret: 'wrong' });
  assert.equal(r.ok, false);
  assert.equal(waSends(calls()).length, 0);
});

test('owner replies OK -> queued approvals are delivered with buttons', async () => {
  calls();
  await webhook([txt(OWNER, 'OK')]);
  const sends = waSends(calls());
  assert.deepEqual(sends.map((x) => x.body.type), ['image', 'image', 'image', 'interactive', 'interactive'], 'carousel slides, then the approval card');
  const card = sends[3].body.interactive;
  assert.equal(card.header.type, 'image');
  assert.match(card.body.text, /Carousel/);
  assert.deepEqual(card.action.buttons.map((b) => b.reply.id), ['post:approve:1', 'post:time:1', 'post:more:1']);
  assert.match(card.footer.text, /swipe-reply/);
});

test('duplicate webhook delivery is ignored', async () => {
  const m = txt(OWNER, 'STATUS');
  await webhook([m]);
  calls();
  const r = await webhook([m]);
  assert.equal(r.results[0].skipped, 'duplicate');
  assert.equal(waSends(calls()).length, 0);
});

test('approve post 1, edit then approve post 2', async () => {
  await webhook([tap(OWNER, 'post:approve:1')]);
  assert.equal((await db.one('SELECT status FROM gp_posts WHERE id=1')).status, 'approved');

  await webhook([tap(OWNER, 'post:edit:2')]);
  assert.equal((await db.one('SELECT status FROM gp_posts WHERE id=2')).status, 'awaiting_edit');
  calls();
  await webhook([txt(OWNER, 'make it shorter please')]);
  const p2 = await db.one('SELECT * FROM gp_posts WHERE id=2');
  assert.equal(p2.status, 'pending_approval');
  assert.equal(p2.caption, 'Shorter mock caption. WhatsApp us!');
  const sends = waSends(calls());
  assert.ok(sends.some((s) => s.body.type === 'interactive' && /Shorter mock caption/.test(s.body.interactive.body.text)), 'new version sent for approval');
  await webhook([tap(OWNER, 'post:approve:2')]);
  assert.equal((await db.one('SELECT status FROM gp_posts WHERE id=2')).status, 'approved');
});

test('approving twice is harmless', async () => {
  calls();
  await webhook([tap(OWNER, 'post:approve:1')]);
  assert.match(waSends(calls())[0].body.text.body, /already approved/);
});

test('MOVE and NOW change when a post goes out', async () => {
  calls();
  await webhook([txt(OWNER, 'MOVE 1 tomorrow 3pm')]);
  let msg = waSends(calls())[0].body.text.body;
  assert.match(msg, /now goes out Tomorrow 3:00 PM/);
  const moved = await db.one('SELECT status, scheduled_at FROM gp_posts WHERE id=1');
  assert.equal(moved.status, 'approved');
  assert.ok(new Date(moved.scheduled_at) > new Date());
  await webhook([txt(OWNER, 'MOVE 1 sometime')]);
  assert.match(waSends(calls())[0].body.text.body, /couldn't read/);
  await webhook([txt(OWNER, 'NOW 1')]);
  msg = waSends(calls())[0].body.text.body;
  assert.match(msg, /posted within 5 minutes/);
  assert.ok(new Date((await db.one('SELECT scheduled_at FROM gp_posts WHERE id=1')).scheduled_at) <= new Date());
  await webhook([txt(OWNER, 'NOW 999')]);
  assert.match(waSends(calls())[0].body.text.body, /couldn't find that post/);
});

test('publisher posts due posts to Facebook and Instagram', async () => {
  await db.q("UPDATE gp_posts SET scheduled_at = now() - interval '1 minute' WHERE id IN (1,2)");
  calls();
  const r = await gp.publishDue();
  assert.equal(r.published, 2);
  const cs = calls();
  const fbPhotos = cs.filter((c) => c.path.endsWith('/page1/photos'));
  assert.equal(fbPhotos.filter((c) => c.body.published === false).length, 4, 'carousel: 4 unpublished photos');
  const feed = cs.find((c) => c.path.endsWith('/page1/feed'));
  assert.equal(feed.body.attached_media.length, 4, 'carousel: one multi-photo Facebook post');
  assert.equal(fbPhotos.filter((c) => c.body.published === true).length, 1, 'single image post');
  const igItems = cs.filter((c) => c.path.endsWith('/ig1/media') && c.body.is_carousel_item);
  assert.equal(igItems.length, 4, 'Instagram carousel children');
  const igCarousel = cs.find((c) => c.path.endsWith('/ig1/media') && c.body.media_type === 'CAROUSEL');
  assert.equal(igCarousel.body.children.split(',').length, 4);
  assert.equal(igCarousel.body.is_ai_generated, undefined, 'no AI label for real photos');
  assert.equal(cs.filter((c) => c.path.endsWith('/ig1/media_publish')).length, 2);
  const photo = fbPhotos[0];
  assert.equal(photo.auth, 'Bearer mock_page_token', 'page token used for page posts');
  const rows = await db.q('SELECT status, fb_post_id, ig_media_id, ig_permalink FROM gp_posts WHERE id IN (1,2)');
  assert.ok(rows.every((x) => x.status === 'published' && x.fb_post_id && x.ig_media_id && x.ig_permalink));
  const notices = waSends(cs).filter((x) => x.body.to === OWNER && /Live now/.test(x.body.text?.body || ''));
  assert.equal(notices.length, 2, 'owner told each post is live');
  assert.match(notices[0].body.text.body, /Facebook: https:\/\/www\.facebook\.com\//);
  assert.match(notices[0].body.text.body, /Instagram: /);
  assert.equal((await gp.publishDue()).published, 0, 'nothing published twice');
});

test('lead gets an AI reply and owner is alerted about a hot lead', async () => {
  calls();
  await webhook([{ ...txt(LEAD, 'Hi what is the price of family biryani?'), name: 'Ravi' }]);
  const sends = waSends(calls());
  const toLead = sends.find((s) => s.body.to === LEAD);
  assert.ok(toLead, 'replied to the lead');
  assert.match(toLead.body.text.body, /599/);
  const toOwner = sends.find((s) => s.body.to === OWNER);
  assert.match(toOwner.body.interactive.body.text, /Hot lead/);
  assert.match(toOwner.body.interactive.body.text, /AI replied/);
  assert.deepEqual(toOwner.body.interactive.action.buttons.map((b) => b.reply.id), [`lead:pause:${LEAD}`, `lead:chat:${LEAD}`]);
  const lead = await db.one('SELECT * FROM gp_leads WHERE wa_id=$1', [LEAD]);
  assert.equal(lead.qualified, true);
  calls();
  await webhook([txt(LEAD, 'ok and do you deliver? I want to order')]);
  assert.equal(waSends(calls()).filter((s) => s.body.to === OWNER).length, 0, 'owner alerted only once per lead');
});

test('LEADS proposes an ad with 3 text variants and budget clamped to owner limits', async () => {
  calls();
  await webhook([txt(OWNER, 'LEADS')]);
  const camp = await db.one('SELECT * FROM gp_campaigns ORDER BY id DESC LIMIT 1');
  assert.equal(camp.status, 'proposed');
  assert.equal(camp.type, 'leads');
  assert.equal(camp.variants.length, 3);
  assert.equal(Number(camp.daily_budget), 1000, 'Claude asked for 5000/day, capped at 1000');
  assert.equal(camp.days, 7, 'Claude asked for 30 days, capped at max_days');
  const msg = waSends(calls()).find((s) => s.body.type === 'interactive');
  assert.match(msg.body.interactive.body.text, /Get leads/);
  assert.match(msg.body.interactive.body.text, /B\) Family biryani/);
  assert.deepEqual(msg.body.interactive.action.buttons.map((b) => b.reply.id), [`ad:approve:${camp.id}`, `ad:budget:${camp.id}`, `ad:reject:${camp.id}`]);
});

test('owner changes budget by message, then approves -> campaign launched on Meta', async () => {
  const camp = await db.one('SELECT * FROM gp_campaigns ORDER BY id DESC LIMIT 1');
  await webhook([tap(OWNER, `ad:budget:${camp.id}`)]);
  calls();
  await webhook([txt(OWNER, '300 for 5 days')]);
  let c2 = await db.one('SELECT * FROM gp_campaigns WHERE id=$1', [camp.id]);
  assert.equal(Number(c2.daily_budget), 300);
  assert.equal(c2.days, 5);
  assert.ok(waSends(calls()).some((s) => s.body.type === 'interactive' && /300\/day × 5 days/.test(s.body.interactive.body.text)));

  calls();
  await webhook([tap(OWNER, `ad:approve:${camp.id}`)]);
  c2 = await db.one('SELECT * FROM gp_campaigns WHERE id=$1', [camp.id]);
  assert.equal(c2.status, 'active');
  const cs = calls();
  const adset = cs.find((c) => c.path.endsWith('/act_555/adsets'));
  assert.equal(adset.body.daily_budget, 30000, 'budget sent in paise');
  assert.equal(adset.body.destination_type, 'WHATSAPP');
  assert.equal(adset.body.targeting.geo_locations.custom_locations[0].radius, 8);
  assert.equal(adset.body.optimization_goal, 'CONVERSATIONS');
  assert.equal(adset.body.targeting.targeting_automation.advantage_audience, 0);
  assert.ok(cs.some((c) => c.path === '/v27.0/act_555' && c.method === 'GET'), 'account currency/status checked (API v27.0)');
  const creatives = cs.filter((c) => c.path.endsWith('/act_555/adcreatives'));
  assert.equal(creatives.length, 3, 'one creative per text variant');
  assert.equal(creatives[0].body.object_story_spec.link_data.call_to_action.type, 'WHATSAPP_MESSAGE');
  assert.equal(creatives[0].body.object_story_spec.instagram_user_id, 'ig1', 'ads also run on Instagram');
  assert.equal(creatives[1].body.object_story_spec.link_data.name, 'Family pack ₹599');
  assert.equal(cs.filter((c) => c.method === 'POST' && c.body.status === 'ACTIVE').length, 5, '3 ads, ad set, campaign activated');
  assert.equal(c2.meta_ad_ids.length, 3);
});

test('lead from a Click-to-WhatsApp ad is attributed; SOLD reply records the sale', async () => {
  const camp = await db.one("SELECT * FROM gp_campaigns WHERE status='active' ORDER BY id DESC LIMIT 1");
  const AD_LEAD = '919000000077';
  calls();
  await webhook([{ ...txt(AD_LEAD, 'I want to order the family biryani'), name: 'Priya', referral: { source_type: 'ad', source_id: camp.meta_ad_ids[1], ctwa_clid: 'clid123', headline: 'Family pack' } }]);
  const lead = await db.one('SELECT * FROM gp_leads WHERE wa_id=$1', [AD_LEAD]);
  assert.equal(lead.source, 'ad');
  assert.equal(lead.campaign_id, camp.id);
  assert.equal(lead.ctwa_clid, 'clid123');
  const alert = waSends(calls()).find((x) => x.body.to === OWNER);
  assert.match(alert.body.interactive.body.text, new RegExp(`from ad #${camp.id}`));
  const map = await db.one('SELECT * FROM gp_msg_map WHERE lead_wa_id=$1', [AD_LEAD]);
  assert.ok(map, 'alert message id remembered');

  calls();
  await webhook([{ ...txt(OWNER, 'SOLD 2,500'), context: { id: map.wamid } }]);
  const sale = await db.one('SELECT * FROM gp_sales ORDER BY id DESC LIMIT 1');
  assert.equal(Number(sale.amount), 2500);
  assert.equal(sale.lead_wa_id, AD_LEAD);
  assert.equal(sale.campaign_id, camp.id);
  assert.match(waSends(calls())[0].body.text.body, /Sale recorded: ₹2,500.*from ad/s);

  await webhook([txt(OWNER, 'SOLD 800 9000000099')]);
  const s2 = await db.one('SELECT * FROM gp_sales ORDER BY id DESC LIMIT 1');
  assert.equal(s2.lead_wa_id, LEAD, 'matched by phone number');
  assert.equal(s2.campaign_id, null, 'organic lead');

  await db.q('UPDATE gp_campaigns SET spend=500 WHERE id=$1', [camp.id]);
  calls();
  await webhook([txt(OWNER, 'RESULTS')]);
  const res = waSends(calls())[0].body.text.body;
  assert.match(res, /spent ₹500 → 1 leads → 1 sales = ₹2,500/);
  assert.match(res, /Return on ad spend: 5\.0x/);
  assert.match(res, /Organic \(no ad\): .*1 sales = ₹800/);
});

test('guardian pauses losing ad variants, then scales a winner after approval', async () => {
  const camp = await db.one("SELECT * FROM gp_campaigns WHERE status='active' ORDER BY id DESC LIMIT 1");
  const [a, b, c] = camp.meta_ad_ids;
  const chats = (n) => [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(n) }];
  mock.state.adInsights = [
    { ad_id: a, spend: '400', actions: chats(10) },
    { ad_id: b, spend: '250', actions: chats(2) },
    { ad_id: c, spend: '200', actions: [] },
  ];
  calls();
  const r = await gp.guardAds();
  const paused = r.actions.filter((x) => x.action === 'paused_ad').map((x) => x.ad).sort();
  assert.deepEqual(paused, [b, c].sort(), 'B costs 125/chat vs 40 for A; C has none after 200');
  let c2 = await db.one('SELECT * FROM gp_campaigns WHERE id=$1', [camp.id]);
  assert.equal(Number(c2.spend), 850);
  assert.equal(c2.results, 12);
  assert.equal(c2.status, 'active', 'campaign keeps running: 71/chat is under the 1.5x limit');
  assert.deepEqual(c2.paused_ads.sort(), [b, c].sort());

  // Next hour: only A is live and doing great -> propose +20% budget
  mock.state.adInsights = [{ ad_id: a, spend: '600', actions: chats(20) }, { ad_id: b, spend: '250', actions: chats(2) }, { ad_id: c, spend: '200', actions: [] }];
  calls();
  const r2 = await gp.guardAds();
  assert.equal(r2.actions.filter((x) => x.action === 'paused_ad').length, 0, 'paused ads are not paused again');
  const scale = r2.actions.find((x) => x.action === 'scale_proposed');
  assert.equal(scale.to, 360, '300/day + 20%');
  const card = waSends(calls()).find((x) => x.body.type === 'interactive');
  assert.deepEqual(card.body.interactive.action.buttons.map((x) => x.reply.id), [`ad:scale:${camp.id}`, `ad:noscale:${camp.id}`]);
  calls();
  await webhook([tap(OWNER, `ad:scale:${camp.id}`)]);
  const upd = calls().find((x) => x.path.endsWith(`/${camp.meta_adset_id}`) && x.body.daily_budget);
  assert.equal(upd.body.daily_budget, 36000);
  c2 = await db.one('SELECT * FROM gp_campaigns WHERE id=$1', [camp.id]);
  assert.equal(Number(c2.daily_budget), 360);
  assert.equal(c2.scale_proposed_budget, null);
});

test('Meta ad rejection is reported to the owner', async () => {
  mock.state.rejectAds = true;
  calls();
  const r = await gp.guardAds();
  assert.ok(r.actions.some((x) => x.action === 'review' && x.status === 'partly_rejected'));
  assert.ok(waSends(calls()).some((s) => /Meta rejected 1 of 3.*claims we cannot verify/s.test(s.body.text?.body || '')));
  calls();
  await gp.guardAds();
  assert.equal(waSends(calls()).filter((s) => /Meta rejected/.test(s.body.text?.body || '')).length, 0, 'reported once');
  mock.state.rejectAds = false;
});

test('guardian pauses an ad that spends without conversations', async () => {
  await db.q("UPDATE gp_campaigns SET status='completed' WHERE status='active'");
  await db.q("INSERT INTO gp_campaigns(status, type, post_id, name, daily_budget, days, meta_campaign_id, meta_adset_id, meta_ad_ids, ends_at) VALUES('active','leads',1,'t',300,5,'campaign_x','adset_x','[\"ad_x1\"]', now() + interval '3 days')");
  mock.state.adInsights = [{ ad_id: 'ad_x1', spend: '350', actions: [] }];
  calls();
  const r = await gp.guardAds();
  assert.equal(r.actions.find((x) => x.id).action, 'paused_no_results');
  const cs = calls();
  assert.ok(cs.some((c) => c.method === 'POST' && c.body.status === 'PAUSED'));
  assert.ok(waSends(cs).some((s) => /Paused ad/.test(s.body.text?.body || '')));
});

test('owner window expiry falls back to queue + template', async () => {
  mock.state.ownerWindowClosed = true;
  await db.q("UPDATE gp_state SET value='\"2000-01-01T00:00:00Z\"' WHERE key IN ('owner_last_inbound','last_wakeup')");
  calls();
  await gp.dailyReport();
  const sends = waSends(calls());
  assert.equal(sends.length, 1);
  assert.equal(sends[0].body.type, 'template');
  mock.state.ownerWindowClosed = false;
  calls();
  await webhook([txt(OWNER, 'OK')]);
  const delivered = waSends(calls());
  assert.ok(delivered.some((s) => /Daily report/.test(s.body.text?.body || '')), 'queued report delivered');
  assert.ok(delivered.some((s) => /New leads today: 2/.test(s.body.text?.body || '')));
  assert.ok(delivered.some((s) => /Sales recorded today: 2 = ₹3,300/.test(s.body.text?.body || '')));
});

test('free-text idea becomes a post for approval', async () => {
  calls();
  await webhook([txt(OWNER, 'Post about our new mango lassi, only this weekend')]);
  const last = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
  assert.equal(last.status, 'pending_approval');
  const claude = claudeCalls(calls(), 'posts')[0];
  assert.match(JSON.stringify(claude.body.messages), /mango lassi/);
});

test('owner photo with caption -> stored, described, and turned into a post', async () => {
  calls();
  await webhook([img(OWNER, "Today's special: paneer tikka, 20% off")]);
  const cs = calls();
  assert.ok(cs.some((c) => /^\/v27\.0\/wamedia\d+$/.test(c.path)), 'media url fetched from WhatsApp');
  assert.ok(cs.some((c) => c.path.startsWith('/wa-download/') && c.auth === 'Bearer mock_token'), 'media downloaded with token');
  assert.ok(cs.some((c) => c.path === '/store' && c.body.bytes > 0), 'stored on the media service');
  const asset = await db.one("SELECT * FROM gp_assets WHERE source='whatsapp' ORDER BY id DESC LIMIT 1");
  assert.match(asset.description, /paneer tikka.*biryani/s, 'owner caption + vision description');
  const post = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
  assert.equal(post.source, 'owner_idea');
  assert.match(JSON.stringify(claudeCalls(cs, 'posts')[0].body.messages), /paneer tikka/);

  calls();
  await webhook([img(OWNER)]);
  assert.match(waSends(calls()).pop().body.text.body, /Saved to your media library/);
});

test('REEL command makes a reel with a video preview; publishing uses REELS + video', async () => {
  calls();
  await webhook([txt(OWNER, 'REEL')]);
  const cs = calls();
  const job = cs.find((c) => c.path === '/render/reel');
  assert.equal(job.body.scenes.length, 3);
  assert.ok(job.body.scenes[0].photo_url, 'scene uses a library photo');
  assert.equal(job.body.scenes[2].photo_url, undefined, 'brand-colour scene');
  const post = await db.one("SELECT * FROM gp_posts WHERE format='reel' ORDER BY id DESC LIMIT 1");
  assert.ok(post.media.video_url && post.media.cover_url);
  const card = waSends(cs).find((x) => x.body.type === 'interactive' && /Reel/.test(x.body.interactive.body.text));
  assert.equal(card.body.interactive.header.type, 'video');

  await webhook([tap(OWNER, `post:approve:${post.id}`)]);
  await db.q("UPDATE gp_posts SET scheduled_at=now() - interval '1 minute', status='rejected' WHERE status IN ('pending_approval','approved') AND id<>$1", [post.id]);
  await db.q("UPDATE gp_posts SET scheduled_at=now() - interval '1 minute' WHERE id=$1", [post.id]);
  calls();
  await gp.publishDue();
  const pub = calls();
  const reel = pub.find((c) => c.path.endsWith('/ig1/media') && c.body.media_type === 'REELS');
  assert.equal(reel.body.video_url, post.media.video_url);
  assert.equal(reel.body.cover_url, post.media.cover_url);
  const fbv = pub.find((c) => c.path.endsWith('/page1/videos'));
  assert.equal(fbv.body.file_url, post.media.video_url);
  const done = await db.one('SELECT * FROM gp_posts WHERE id=$1', [post.id]);
  assert.equal(done.status, 'published');
  assert.match(done.fb_post_id, /^page1_/);
});

test('QA failure triggers one corrected re-render', async () => {
  mock.state.qaOk = false;
  calls();
  await gp.planContent({ count: 1, format: 'image', brief: 'Sunday brunch menu' });
  mock.state.qaOk = true;
  const cs = calls();
  assert.equal(cs.filter((c) => c.path === '/render/images').length, 2, 'rendered, reviewed, fixed, rendered again');
  const post = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
  assert.equal(post.qa.fixed, true);
  assert.deepEqual(post.qa.earlier, ['Headline is cut off']);
});

// ---------- premium tier: AI video (Veo), photo retouch (Gemini), voiceover (ElevenLabs) ----------

const PREMIUM_ENV = {
  GEMINI_API_KEY: 'g-test', GEMINI_BASE_URL: '', ELEVENLABS_API_KEY: 'e-test', ELEVENLABS_BASE_URL: '',
  ELEVENLABS_VOICE_ID: 'voice1', VEO_POLL_MS: '5',
};
const premiumOn = () => Object.assign(process.env, PREMIUM_ENV, { GEMINI_BASE_URL: base, ELEVENLABS_BASE_URL: base });
const premiumOff = () => Object.keys(PREMIUM_ENV).forEach((k) => delete process.env[k]);
const veoStarts = (cs) => cs.filter((c) => c.path.endsWith(':predictLongRunning'));
const imageEdits = (cs) => cs.filter((c) => c.path.endsWith(':generateContent'));
const ttsCalls = (cs) => cs.filter((c) => c.path.startsWith('/v1/text-to-speech/'));

test('premium REEL: photo animated by Veo, retouched, voiced, mixed and costed', async () => {
  premiumOn();
  try {
    calls();
    await webhook([txt(OWNER, 'REEL')]);
    const cs = calls();

    const [veo] = veoStarts(cs);
    assert.ok(veo, 'Veo was asked for a clip');
    assert.equal(veoStarts(cs).length, 1, 'only scenes with motion are animated');
    assert.equal(veo.auth, 'g-test');
    const inst = veo.body.instances[0];
    assert.ok(inst.image.bytesBase64Encoded.length > 100, 'the photo is sent as the first frame');
    assert.equal(inst.image.mimeType, 'image/jpeg');
    assert.match(inst.prompt, /steam rising/);
    assert.equal(veo.body.parameters.aspectRatio, '9:16');
    assert.equal(veo.body.parameters.durationSeconds, 4, '2.5 s scene -> shortest allowed Veo clip');
    assert.ok(cs.some((c) => c.path.startsWith('/files-cdn/') && c.auth === 'g-test'), 'clip downloaded through the redirect');

    const edits = imageEdits(cs);
    assert.equal(edits.length, 2, 'both photo scenes retouched once');
    assert.equal(edits[0].body.generationConfig.imageConfig.aspectRatio, '9:16');
    assert.match(edits[0].body.contents[0].parts[0].text, /EXACTLY/);

    const [tts] = ttsCalls(cs);
    assert.equal(tts.path, '/v1/text-to-speech/voice1');
    assert.equal(tts.auth, 'e-test');
    assert.match(tts.body.text, /biryani/);

    const job = cs.find((c) => c.path === '/render/reel').body;
    assert.match(job.scenes[0].video_url, /upload_video/, 'scene 1 is the AI clip');
    assert.equal(job.scenes[0].keep_audio, true);
    assert.match(job.scenes[1].photo_url, /upload_image/, 'scene 2 uses the retouched photo');
    assert.match(job.voiceover_url, /upload_audio/);

    const post = await db.one("SELECT * FROM gp_posts WHERE format='reel' ORDER BY id DESC LIMIT 1");
    assert.equal(post.ai_generated, true);
    assert.equal(post.media.premium.clips, 1);
    assert.equal(post.media.premium.voiceover, true);
    const spend = await db.q('SELECT kind, usd::float FROM gp_ai_spend WHERE ok ORDER BY id');
    const total = spend.reduce((a, r) => a + r.usd, 0);
    assert.deepEqual([...new Set(spend.map((r) => r.kind))].sort(), ['image', 'video', 'voice']);
    assert.ok(Math.abs(Number(post.ai_cost) - total) < 0.011, `post cost ${post.ai_cost} = logged spend ${total}`);
    const card = waSends(cs).find((x) => x.body.type === 'interactive' && /Reel/.test(x.body.interactive.body.text));
    assert.match(card.body.interactive.body.text, /1 AI video clip · voiceover · 2 retouched photos · AI cost \$\d+\.\d\d/);

    calls();
    await webhook([txt(OWNER, 'AI')]);
    const ai = waSends(calls()).at(-1).body.text.body;
    assert.match(ai, /AI video clips: 1/);
    assert.match(ai, /of \$80 monthly cap/);
  } finally {
    premiumOff();
  }
});

test('premium QA retry reuses the paid clip, photos and voiceover', async () => {
  premiumOn();
  mock.state.qaOk = false;
  const { before } = await db.one('SELECT coalesce(max(id),0)::int before FROM gp_ai_spend');
  try {
    calls();
    await gp.planContent({ count: 1, format: 'reel', brief: 'Friday family pack' });
    const cs = calls();
    assert.equal(cs.filter((c) => c.path === '/render/reel').length, 2, 'rendered, reviewed, fixed, rendered again');
    assert.equal(veoStarts(cs).length, 1, 'no second Veo clip for the retry');
    assert.equal(ttsCalls(cs).length, 1, 'no second voiceover');
    assert.ok(imageEdits(cs).length <= 2, 'each photo retouched at most once (not again for the retry)');
    const stored = await db.one("SELECT count(*)::int n FROM gp_assets WHERE enhanced ? '9:16'");
    assert.ok(stored.n >= 2, 'retouched versions are saved on the assets for later posts');
    const review = claudeCalls(cs, 'fixed')[0];
    assert.match(JSON.stringify(review.body.messages), /Original photo/, 'QA compares the AI video with the real photo');
    const post = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
    assert.equal(post.qa.fixed, true);
    const { usd } = await db.one('SELECT coalesce(sum(usd),0)::float usd FROM gp_ai_spend WHERE id > $1', [before]);
    assert.ok(Math.abs(Number(post.ai_cost) - usd) < 0.011, `cost counted once: post ${post.ai_cost} vs logged ${usd}`);
  } finally {
    mock.state.qaOk = true;
    premiumOff();
  }
});

test('premium falls back to standard visuals at the monthly AI cap or on provider errors', async () => {
  premiumOn();
  const cap = profile.creative.ai_monthly_cap_usd;
  try {
    const { usd } = await db.one('SELECT coalesce(sum(usd),0)::float usd FROM gp_ai_spend');
    profile.creative.ai_monthly_cap_usd = Math.round((usd + 0.5) * 100) / 100;
    saveProfile();
    calls();
    await gp.planContent({ count: 1, format: 'reel', brief: 'Budget check' });
    let cs = calls();
    assert.equal(veoStarts(cs).length, 0, 'a clip would pass the cap, so none is made');
    let job = cs.find((c) => c.path === '/render/reel').body;
    assert.equal(job.scenes[0].video_url, undefined);
    let post = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
    assert.match(post.media.premium.notes.join(' '), /AI budget reached/);
    assert.ok(['pending_approval', 'approved'].includes(post.status), 'the post is still made');

    profile.creative.ai_monthly_cap_usd = cap;
    saveProfile();
    mock.state.veoFail = 'quota exceeded';
    await gp.planContent({ count: 1, format: 'reel', brief: 'Outage check' });
    cs = calls();
    job = cs.find((c) => c.path === '/render/reel').body;
    assert.equal(job.scenes[0].video_url, undefined, 'Veo outage -> photo scene');
    post = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
    assert.match(post.media.premium.notes.join(' '), /quota exceeded/);
    const failed = await db.one("SELECT * FROM gp_ai_spend WHERE kind='video' ORDER BY id DESC LIMIT 1");
    assert.equal(failed.ok, false);
    assert.equal(Number(failed.usd), 0, 'failed generations are not counted against the cap');
  } finally {
    delete mock.state.veoFail;
    profile.creative.ai_monthly_cap_usd = cap;
    saveProfile();
    premiumOff();
  }
});

test('BOOST promotes the published post itself', async () => {
  await db.q("UPDATE gp_campaigns SET status='completed' WHERE status IN ('active','proposed','paused')");
  calls();
  await webhook([txt(OWNER, 'BOOST')]);
  const camp = await db.one('SELECT * FROM gp_campaigns ORDER BY id DESC LIMIT 1');
  assert.equal(camp.type, 'boost');
  assert.equal(camp.variants.length, 1);
  calls();
  await webhook([tap(OWNER, `ad:approve:${camp.id}`)]);
  const cs = calls();
  const post = await db.one('SELECT * FROM gp_posts WHERE id=$1', [camp.post_id]);
  assert.equal(cs.find((c) => c.path.endsWith('/campaigns')).body.objective, 'OUTCOME_ENGAGEMENT');
  const adset = cs.find((c) => c.path.endsWith('/adsets'));
  assert.equal(adset.body.optimization_goal, 'POST_ENGAGEMENT');
  assert.equal(adset.body.destination_type, 'ON_POST');
  const cr = cs.find((c) => c.path.endsWith('/adcreatives'));
  assert.equal(cr.body.object_story_id, post.fb_post_id, 'existing post, likes and comments kept');
  assert.ok(!cs.some((c) => c.path.endsWith('/adimages')), 'no new image uploaded');
});

test('LEADS with Instant Form: form created, leads pulled and sent to the owner', async () => {
  await db.q("UPDATE gp_campaigns SET status='completed' WHERE status IN ('active','proposed','paused')");
  profile.ads.lead_mode = 'form';
  profile.privacy_policy_url = 'https://example.com/privacy';
  saveProfile();
  await webhook([txt(OWNER, 'LEADS')]);
  const camp = await db.one('SELECT * FROM gp_campaigns ORDER BY id DESC LIMIT 1');
  calls();
  await webhook([tap(OWNER, `ad:approve:${camp.id}`)]);
  const cs = calls();
  const form = cs.find((c) => c.path.endsWith('/page1/leadgen_forms'));
  assert.equal(form.body.privacy_policy.url, 'https://example.com/privacy');
  assert.equal(form.auth, 'Bearer mock_page_token');
  assert.equal(cs.find((c) => c.path.endsWith('/campaigns')).body.objective, 'OUTCOME_LEADS');
  assert.equal(cs.find((c) => c.path.endsWith('/adsets')).body.optimization_goal, 'LEAD_GENERATION');
  const cr = cs.find((c) => c.path.endsWith('/adcreatives'));
  assert.equal(cr.body.object_story_spec.link_data.call_to_action.value.lead_gen_form_id, (await db.one('SELECT meta_form_id FROM gp_campaigns WHERE id=$1', [camp.id])).meta_form_id);

  mock.state.adInsights = [];
  mock.state.formLeads = [{ id: 'l1', created_time: '2026-12-11T10:00:00+0000', field_data: [{ name: 'full_name', values: ['Anil Kumar'] }, { name: 'phone_number', values: ['+91 90000 00055'] }] }];
  calls();
  await gp.guardAds();
  const lead = await db.one("SELECT * FROM gp_leads WHERE source='form'");
  assert.equal(lead.name, 'Anil Kumar');
  assert.equal(lead.campaign_id, camp.id);
  assert.ok(waSends(calls()).some((s) => /1 new form lead.*Anil Kumar.*wa\.me\/919000000055/s.test(s.body.text?.body || '')));
  calls();
  await gp.guardAds();
  assert.equal(waSends(calls()).filter((s) => /form lead/.test(s.body.text?.body || '')).length, 0, 'no duplicates');
  profile.ads.lead_mode = 'whatsapp';
  saveProfile();
});

test('CHECK ADS validates setup and test campaigns without launching anything', async () => {
  calls();
  await webhook([txt(OWNER, 'CHECK ADS')]);
  const cs = calls();
  const validated = cs.filter((c) => (c.body.execution_options || []).includes('validate_only'));
  assert.ok(validated.length >= 4, 'creatives and ads validated by Meta');
  assert.equal(cs.filter((c) => c.body.status === 'ACTIVE').length, 0, 'nothing activated');
  assert.equal(cs.filter((c) => c.body.status === 'DELETED').length, 3, 'test campaigns deleted (leads, sales, boost)');
  const report = waSends(cs).pop().body.text.body;
  assert.match(report, /✅ Token permissions/);
  assert.match(report, /✅ Instagram linked/);
  assert.match(report, /✅ Get leads/);
  assert.match(report, /✅ Get sales/);
  assert.match(report, /✅ Boost post/);
});

test('error alerts are throttled', async () => {
  calls();
  assert.notEqual((await gp.alertOwner('Publisher failed: x')).result, 'throttled');
  assert.equal((await gp.alertOwner('Publisher failed: x')).result, 'throttled');
  assert.notEqual((await gp.alertOwner('Other failure')).result, 'throttled');
});


// ---------- friendly WhatsApp for the owner (menu, lists, swipe-replies, plain language) ----------

const one = (...a) => db.one(...a);
const ctxTxt = (from, body, contextId) => ({ ...txt(from, body), context: { id: contextId } });
const lastOwnerSend = (cs) => waSends(cs).filter((x) => x.body.to === OWNER).pop();
async function addPost(idea, hoursFromNow, status = 'pending_approval') {
  return db.one(
    `INSERT INTO gp_posts(status, caption, hashtags, idea, scheduled_at, format, image_url)
     VALUES($1, $2, '', $3, now() + ($4 || ' hours')::interval, 'image', 'http://img/x.jpg') RETURNING *`,
    [status, `${idea}. WhatsApp us!`, idea, String(hoursFromNow)],
  );
}

test('Hi opens a tap menu; STATUS is a tappable list of posts named by time and topic', async () => {
  mock.state.ownerWindowClosed = false;
  await db.q("UPDATE gp_posts SET status='rejected' WHERE status IN ('pending_approval','awaiting_edit','approved')");
  const a = await addPost('AI voice agent for clinics', 3);
  calls();
  await webhook([txt(OWNER, 'Hi')]);
  let out = lastOwnerSend(calls()).body.interactive;
  assert.equal(out.type, 'list');
  const ids = out.action.sections.flatMap((x) => x.rows.map((r) => r.id));
  assert.ok(ids.includes('menu:plan') && ids.includes('menu:status') && ids.includes('menu:pause'));
  assert.ok(out.action.sections.every((x) => x.rows.every((r) => r.title.length <= 24)), 'row titles fit WhatsApp limits');

  await webhook([tap(OWNER, 'menu:status')]);
  out = waSends(calls()).find((x) => x.body.to === OWNER && x.body.interactive?.type === 'list').body.interactive;
  assert.equal(out.type, 'list');
  const row = out.action.sections[0].rows[0];
  assert.equal(row.id, `post:open:${a.id}`);
  assert.match(row.title, /^(Today|Tomorrow) /);
  assert.match(row.description, /AI voice agent for clinics/);

  await webhook([tap(OWNER, `post:open:${a.id}`)]);
  const card = lastOwnerSend(calls()).body.interactive;
  assert.deepEqual(card.action.buttons.map((b) => b.reply.id), [`post:approve:${a.id}`, `post:time:${a.id}`, `post:more:${a.id}`]);
});

test('Change time button: pick a time from the list, or type one', async () => {
  const a = await one("SELECT * FROM gp_posts WHERE idea='AI voice agent for clinics'");
  calls();
  await webhook([tap(OWNER, `post:time:${a.id}`)]);
  const picker = lastOwnerSend(calls()).body.interactive;
  const rows = picker.action.sections[0].rows;
  assert.equal(rows[0].id, `post:now:${a.id}`);
  assert.equal(rows[rows.length - 1].id, `post:typetime:${a.id}`);
  const pick = rows.find((r) => r.id.startsWith(`post:at:${a.id}:`));
  await webhook([tap(OWNER, pick.id)]);
  const moved = await one('SELECT * FROM gp_posts WHERE id=$1', [a.id]);
  assert.equal(new Date(moved.scheduled_at).getTime(), Number(pick.id.split(':')[3]) * 60e3);
  assert.equal(moved.status, 'pending_approval', 'moving does not approve');
  assert.match(lastOwnerSend(calls()).body.interactive.body.text, /still needs your approval/);

  await webhook([tap(OWNER, `post:typetime:${a.id}`)]);
  await webhook([txt(OWNER, 'tomorrow 9:15pm')]);
  const typed = await one('SELECT scheduled_at FROM gp_posts WHERE id=$1', [a.id]);
  assert.match(require('../time').fmt(typed.scheduled_at, 'Asia/Kolkata'), /9:15/);
});

test('swipe-reply to a post message: a time moves it, "now" approves and posts it', async () => {
  const a = await one("SELECT * FROM gp_posts WHERE idea='AI voice agent for clinics'");
  const ref = await one('SELECT wamid FROM gp_msg_ref WHERE post_id=$1 ORDER BY created_at DESC LIMIT 1', [a.id]);
  assert.ok(ref, 'messages about a post are remembered');
  calls();
  await webhook([ctxTxt(OWNER, 'tomorrow 8pm', ref.wamid)]);
  assert.match(require('../time').fmt((await one('SELECT scheduled_at FROM gp_posts WHERE id=$1', [a.id])).scheduled_at, 'Asia/Kolkata'), /8:00/);
  await webhook([ctxTxt(OWNER, 'post it now', ref.wamid)]);
  const p = await one('SELECT * FROM gp_posts WHERE id=$1', [a.id]);
  assert.equal(p.status, 'approved');
  assert.ok(new Date(p.scheduled_at) <= new Date());
  assert.equal(claudeCalls(calls(), 'intent').length, 0, 'simple replies need no AI call');
  await db.q("UPDATE gp_posts SET status='rejected' WHERE id=$1", [a.id]);
});

test('plain language: move by description, ask which post when unclear, confirm before cancelling', async () => {
  const a = await addPost('Clinic appointment bot', 5);
  const b = await addPost('IT staffing for startups', 7);
  mock.state.intent = { intent: 'move_post', post_ids: [a.id], when: 'tomorrow 9pm' };
  calls();
  await webhook([txt(OWNER, 'move the clinic post to tomorrow 9pm')]);
  assert.match(require('../time').fmt((await one('SELECT scheduled_at FROM gp_posts WHERE id=$1', [a.id])).scheduled_at, 'Asia/Kolkata'), /9:00/);
  assert.equal(claudeCalls(calls(), 'intent').length, 1);

  mock.state.intent = { intent: 'move_post', post_ids: [a.id, b.id], when: 'tomorrow 11am' };
  await webhook([txt(OWNER, 'move my post to tomorrow 11am')]);
  const ask = lastOwnerSend(calls()).body.interactive;
  assert.equal(ask.type, 'list');
  assert.match(ask.body.text, /Which post/);
  const rowIds = ask.action.sections[0].rows.map((r) => r.id);
  assert.equal(rowIds.length, 2);
  assert.ok(rowIds.every((id) => /^post:at:\d+:\d+$/.test(id)), 'the chosen time travels with the choice');
  await webhook([tap(OWNER, rowIds.find((id) => id.startsWith(`post:at:${b.id}:`)))]);
  assert.match(require('../time').fmt((await one('SELECT scheduled_at FROM gp_posts WHERE id=$1', [b.id])).scheduled_at, 'Asia/Kolkata'), /11:00/);

  mock.state.intent = { intent: 'cancel_post', post_ids: [b.id] };
  calls();
  await webhook([txt(OWNER, 'cancel the staffing post')]);
  const confirm = lastOwnerSend(calls()).body.interactive;
  assert.equal((await one('SELECT status FROM gp_posts WHERE id=$1', [b.id])).status, 'pending_approval', 'not cancelled without a tap');
  assert.equal(confirm.action.buttons[0].reply.id, `post:reject:${b.id}`);
  await webhook([tap(OWNER, `post:reject:${b.id}`)]);
  assert.equal((await one('SELECT status FROM gp_posts WHERE id=$1', [b.id])).status, 'rejected');
  delete mock.state.intent;
});

test('unclear message asks before making a post; Approve all approves everything waiting', async () => {
  mock.state.intent = { intent: 'unclear' };
  calls();
  await webhook([txt(OWNER, 'hmm what about that thing')]);
  const ask = lastOwnerSend(calls()).body.interactive;
  assert.deepEqual(ask.action.buttons.map((x) => x.reply.id), ['menu:idea', 'menu:open']);
  delete mock.state.intent;

  await db.q("UPDATE gp_posts SET status='rejected' WHERE status IN ('pending_approval','awaiting_edit','approved')");
  await addPost('Post one', 2);
  await addPost('Post two', 4);
  await webhook([tap(OWNER, 'post:approveall:0')]);
  assert.match(lastOwnerSend(calls()).body.text.body, /Approved 2 posts/);
  assert.equal((await one("SELECT count(*)::int n FROM gp_posts WHERE status='pending_approval'")).n, 0);
});

test('morning briefing is sent once between 9:00 and noon', async () => {
  const ui = require('../flows/ownerui');
  const { zonedToUtc, ymdInTz } = require('../time');
  const day = ymdInTz(new Date(), 'Asia/Kolkata');
  await db.q("DELETE FROM gp_state WHERE key='briefing_sent'");
  assert.equal((await ui.maybeSendBriefing(zonedToUtc(day, '08:30', 'Asia/Kolkata'))).briefing, 'not now');
  await addPost('Waiting post', 1);
  calls();
  assert.equal((await ui.maybeSendBriefing(zonedToUtc(day, '09:05', 'Asia/Kolkata'))).briefing, 'sent');
  const msg = lastOwnerSend(calls()).body.interactive;
  assert.match(msg.body.text, /Good morning/);
  assert.match(msg.body.text, /Yesterday:/);
  assert.equal(msg.action.buttons[0].reply.id, 'post:approveall:0');
  assert.equal((await ui.maybeSendBriefing(zonedToUtc(day, '10:00', 'Asia/Kolkata'))).briefing, 'already sent');
});

test('owner replies to a customer from the business number; AI pauses, chats list', async () => {
  const CUST = '919000000066';
  mock.state.leadHot = false;
  const say = (body) => ({ ...txt(CUST, body), name: 'Kiran' });
  calls();
  await webhook([say('Hello, are you open on Sunday?')]);
  let sends = waSends(calls());
  assert.ok(sends.find((s) => s.body.to === CUST), 'AI answered the customer');
  const alert = sends.find((s) => s.body.to === OWNER);
  assert.match(alert.body.interactive.body.text, /New enquiry: Kiran \(\+919000000066\)/);
  assert.match(alert.body.interactive.body.text, /open on Sunday/);
  const ref = await one('SELECT * FROM gp_msg_map WHERE lead_wa_id=$1', [CUST]);
  assert.ok(ref, 'alert remembered for swipe-replies');

  // A second ordinary message: no new alert.
  calls();
  await webhook([say('thanks')]);
  assert.equal(waSends(calls()).filter((s) => s.body.to === OWNER).length, 0);

  // Owner swipe-replies: the text goes to the customer and the AI steps back.
  calls();
  await webhook([ctxTxt(OWNER, 'Yes, 11am to 11pm. Come by!', ref.wamid)]);
  sends = waSends(calls());
  const relayed = sends.find((s) => s.body.to === CUST);
  assert.equal(relayed.body.text.body, 'Yes, 11am to 11pm. Come by!');
  assert.match(sends.find((s) => s.body.to === OWNER).body.interactive.body.text, /Sent to Kiran/);
  let lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [CUST]);
  assert.ok(new Date(lead.ai_paused_until) > new Date(), 'AI paused');
  assert.equal((await one("SELECT count(*)::int n FROM gp_lead_messages WHERE wa_id=$1 AND role='owner'", [CUST])).n, 1);
  assert.equal(claudeCalls(sends, 'intent').length, 0);

  // While paused, the customer's messages are passed to the owner instead of the AI answering.
  calls();
  await webhook([say('Great, see you')]);
  let cs = calls();
  sends = waSends(cs);
  assert.equal(sends.filter((s) => s.body.to === CUST).length, 0, 'AI stays quiet');
  assert.equal(claudeCalls(cs, 'reply').length, 0);
  const fwd = sends.find((s) => s.body.to === OWNER).body.interactive;
  assert.match(fwd.body.text, /Kiran.*\n"Great, see you"/);
  assert.equal(fwd.action.buttons[0].reply.id, `lead:resume:${CUST}`);

  // Let AI reply again.
  await webhook([tap(OWNER, `lead:resume:${CUST}`)]);
  lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [CUST]);
  assert.equal(lead.ai_paused_until, null);
  calls();
  await webhook([say('one more question')]);
  assert.ok(waSends(calls()).some((s) => s.body.to === CUST), 'AI answers again');

  // Take over by button.
  await webhook([tap(OWNER, `lead:pause:${CUST}`)]);
  lead = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [CUST]);
  assert.ok(new Date(lead.ai_paused_until) > new Date());

  // Customer chats list and the chat view.
  calls();
  await webhook([tap(OWNER, 'menu:chats')]);
  const list = lastOwnerSend(calls()).body.interactive;
  assert.equal(list.type, 'list');
  const row = list.action.sections[0].rows[0];
  assert.equal(row.id, `lead:chat:${CUST}`);
  assert.equal(row.title, 'Kiran');
  calls();
  await webhook([tap(OWNER, row.id)]);
  const view = lastOwnerSend(calls()).body.interactive;
  assert.match(view.body.text, /Chat with Kiran/);
  assert.match(view.body.text, /🧑‍💼 You .*11am to 11pm/);
  assert.match(view.body.text, /👤 .*one more question/);

  // More than 24h since the customer wrote: the owner is told, nothing is stored.
  const viewRef = await one('SELECT wamid FROM gp_msg_map WHERE lead_wa_id=$1 ORDER BY created_at DESC LIMIT 1', [CUST]);
  mock.state.closedWindows = [CUST];
  calls();
  await webhook([ctxTxt(OWNER, 'Are you still interested?', viewRef.wamid)]);
  assert.match(lastOwnerSend(calls()).body.text.body, /within 24 hours/);
  assert.equal((await one("SELECT count(*)::int n FROM gp_lead_messages WHERE wa_id=$1 AND role='owner'", [CUST])).n, 1);
  mock.state.closedWindows = [];
  delete mock.state.leadHot;
});

test('Connect WhatsApp: one-time link, Embedded Signup finish, then contacts, history and app replies', async () => {
  const wa = require('../whatsapp');
  const hook = (value, field) => {
    const body = { object: 'whatsapp_business_account', entry: [{ id: 'waba1', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'pn777' }, ...value } }] }] };
    const rawBody = JSON.stringify(body);
    return gp.handleWhatsApp({ body, rawBody, signature: `sha256=${crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex')}` });
  };

  // Not set up yet: the owner is told what to add.
  calls();
  await webhook([txt(OWNER, 'CONNECT')]);
  assert.match(lastOwnerSend(calls()).body.text.body, /META_APP_ID, WA_SIGNUP_CONFIG_ID/);

  Object.assign(process.env, { META_APP_ID: '1234567890', WA_SIGNUP_CONFIG_ID: '555', PUBLIC_URL: 'https://growth.example.com' });
  try {
    await webhook([txt(OWNER, 'CONNECT')]);
    const link = /https:\/\/growth\.example\.com\/webhook\/connect\?k=([a-f0-9]+)/.exec(lastOwnerSend(calls()).body.text.body);
    assert.ok(link, 'owner gets a link');
    const k = link[1];
    assert.equal((await gp.connectPage({ k: 'nope' })).status, 403);
    const pageOut = await gp.connectPage({ k });
    assert.equal(pageOut.status, 200);
    assert.match(pageOut.html, /whatsapp_business_app_onboarding/);
    assert.match(pageOut.html, /"configId":"555"/);

    // A bad code is refused and the link still works.
    let out = await gp.finishConnect({ k, code: 'bad', waba_id: '888', phone_number_id: '777', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' });
    assert.equal(out.ok, false);
    calls();
    out = await gp.finishConnect(JSON.stringify({ k, code: 'good_code', waba_id: '888', phone_number_id: '777', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' }));
    assert.equal(out.ok, true, out.message);
    assert.equal(out.number, '919019086169');
    let cs = calls();
    assert.ok(cs.some((c) => c.method === 'POST' && c.path.endsWith('/888/subscribed_apps')));
    assert.ok(!cs.some((c) => c.path.endsWith('/register')), 'an app number is not registered again');
    const syncs = cs.filter((c) => c.path.endsWith('/777/smb_app_data')).map((c) => c.body.sync_type);
    assert.deepEqual(syncs, ['smb_app_state_sync', 'history'], 'contacts first, then history');
    const conn = await db.getState('wa_connection');
    assert.equal(conn.token, 'mock_business_token');
    assert.equal((await gp.finishConnect({ k, code: 'good_code', waba_id: '888', phone_number_id: '777' })).status, 403, 'link used up');

    // GrowthPilot now sends from the connected number.
    mock.state.ownerWindowClosed = false;
    await db.setState('owner_last_inbound', new Date().toISOString());
    calls();
    await webhook([txt(OWNER, 'HELP')]);
    cs = calls();
    assert.ok(waSends(cs).every((c) => c.path.endsWith('/777/messages')), 'sent from the connected number');

    // Contacts and history arrive once.
    const OLD = '919000000123';
    await hook({ state_sync: [{ type: 'contact', contact: { full_name: 'Meena Rao', first_name: 'Meena', phone_number: '+91 90000 00123' }, action: 'add', metadata: { timestamp: '1765000000' } }] }, 'smb_app_state_sync');
    const ts = Math.floor(Date.now() / 1000) - 40 * 86400;
    calls();
    await hook({ history: [{ metadata: { phase: 2, chunk_order: 1, progress: 100 }, threads: [{ id: OLD, messages: [
      { from: OLD, id: 'h1', timestamp: String(ts), type: 'text', text: { body: 'Do you build voice agents?' }, history_context: { status: 'READ' } },
      { from: '919019086169', to: OLD, id: 'h2', timestamp: String(ts + 60), type: 'text', text: { body: 'Yes, let us talk tomorrow' }, history_context: { status: 'DELIVERED' } },
    ] }] }] }, 'history');
    assert.match(lastOwnerSend(calls()).body.text.body, /Chat history copied: 1 customer chats/);
    const old = await one('SELECT * FROM gp_leads WHERE wa_id=$1', [OLD]);
    assert.equal(old.name, 'Meena Rao');
    assert.equal(old.source, 'history');
    assert.ok(new Date(old.first_seen) < new Date(Date.now() - 30 * 86400e3), 'not counted as a new lead');
    assert.deepEqual((await db.q('SELECT role FROM gp_lead_messages WHERE wa_id=$1 ORDER BY created_at', [OLD])).map((r) => r.role), ['user', 'owner']);

    // Meena writes again: she's known, so no "new enquiry" alert; the AI answers.
    mock.state.leadHot = false;
    calls();
    await webhook([{ ...txt(OLD, 'Hi again'), name: 'Meena' }]);
    let sends = waSends(calls());
    assert.ok(sends.some((s) => s.body.to === OLD), 'AI answered');
    assert.equal(sends.filter((s) => s.body.to === OWNER).length, 0, 'no alert for a known customer');
    const ownSent = sends.find((s) => s.body.to === OLD);

    // An echo of GrowthPilot's own message is ignored; the owner replying from the app pauses the AI.
    const aiMsgId = (await db.q("SELECT id FROM gp_processed_messages WHERE id LIKE 'echo:%' ORDER BY created_at DESC LIMIT 1"))[0].id.slice(5);
    await hook({ message_echoes: [{ from: '919019086169', to: OLD, id: aiMsgId, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: ownSent.body.text.body } }] }, 'smb_message_echoes');
    assert.equal((await one('SELECT ai_paused_until FROM gp_leads WHERE wa_id=$1', [OLD])).ai_paused_until, null);
    await hook({ message_echoes: [{ from: '919019086169', to: OLD, id: 'wamid.fromapp1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Calling you in 5 min' } }] }, 'smb_message_echoes');
    assert.ok(new Date((await one('SELECT ai_paused_until FROM gp_leads WHERE wa_id=$1', [OLD])).ai_paused_until) > new Date());
    assert.equal((await one("SELECT text FROM gp_lead_messages WHERE wa_id=$1 AND role='owner' ORDER BY id DESC LIMIT 1", [OLD])).text, 'Calling you in 5 min');

    // While paused, the customer's reply is saved but not forwarded (the owner sees it in the app).
    calls();
    await webhook([{ ...txt(OLD, 'ok sure'), name: 'Meena' }]);
    sends = waSends(calls());
    assert.equal(sends.length, 0);
    assert.equal((await one('SELECT text FROM gp_lead_messages WHERE wa_id=$1 ORDER BY id DESC LIMIT 1', [OLD])).text, 'ok sure');
  } finally {
    for (const key of ['META_APP_ID', 'WA_SIGNUP_CONFIG_ID', 'PUBLIC_URL']) delete process.env[key];
    await db.setState('wa_connection', null);
    wa.forgetConnection();
    delete mock.state.leadHot;
  }
});

test('WA STATUS shows number health, webhook link and template approvals', async () => {
  mock.state.ownerWindowClosed = false;
  await db.setState('owner_last_inbound', new Date().toISOString());
  calls();
  await webhook([txt(OWNER, 'WA STATUS')]);
  let t = lastOwnerSend(calls()).body.text.body;
  assert.match(t, /WhatsApp status/);
  assert.match(t, /Quality: 🟢 High/);
  assert.match(t, /Display name: ✅ approved/);
  assert.match(t, /Add WA_BUSINESS_ACCOUNT_ID/);

  process.env.WA_BUSINESS_ACCOUNT_ID = '4444';
  mock.state.noBizAppField = true; // older API versions: falls back to the basic fields
  try {
    calls();
    await webhook([txt(OWNER, 'wa_status')]);
    t = lastOwnerSend(calls()).body.text.body;
    assert.match(t, /Incoming messages: ✅ reaching GrowthPilot/);
    assert.match(t, /Wake-up \(gp_updates_waiting\): ✅ approved/);
    assert.match(t, /❌ old_promo · marketing · rejected/);
    assert.match(t, /Your 24-hour window: open/);
  } finally {
    delete process.env.WA_BUSINESS_ACCOUNT_ID;
    delete mock.state.noBizAppField;
  }
});

test('TEMPLATE creates the wake-up template in the WhatsApp account; TEMPLATE NEW makes a copy', async () => {
  mock.state.ownerWindowClosed = false;
  await db.setState('owner_last_inbound', new Date().toISOString());
  calls();
  await webhook([txt(OWNER, 'TEMPLATE')]);
  assert.match(lastOwnerSend(calls()).body.text.body, /Add WA_BUSINESS_ACCOUNT_ID/);

  process.env.WA_BUSINESS_ACCOUNT_ID = '4444';
  mock.state.createdTemplates = [];
  try {
    await webhook([txt(OWNER, 'TEMPLATE')]);
    assert.match(lastOwnerSend(calls()).body.text.body, /"gp_updates_waiting" already exists \(approved\)/);
    assert.equal(mock.state.createdTemplates.length, 0);

    await webhook([txt(OWNER, 'template new')]);
    const cs = calls();
    const t = lastOwnerSend(cs).body.text.body;
    assert.match(t, /Template "gp_updates_waiting_2" created .*status: pending/);
    assert.match(t, /set WA_WAKEUP_TEMPLATE=gp_updates_waiting_2/);
    const sent = mock.state.createdTemplates[0];
    assert.equal(sent.name, 'gp_updates_waiting_2');
    assert.equal(sent.category, 'UTILITY');
    assert.equal(sent.language, 'en');
    assert.match(sent.components[0].text, /\{\{1\}\} marketing update/);
    assert.deepEqual(sent.components[0].example, { body_text: [['2']] });
    assert.ok(cs.some((c) => c.method === 'POST' && c.path.endsWith('/4444/message_templates')));
  } finally {
    delete process.env.WA_BUSINESS_ACCOUNT_ID;
  }
});

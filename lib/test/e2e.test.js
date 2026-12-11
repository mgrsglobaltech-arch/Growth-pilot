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
const tap = (from, id) => ({ id: `wamid.in${++seq}`, from, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'x' } } });

const calls = () => mock.calls.splice(0);
const waSends = (cs) => cs.filter((c) => c.path.endsWith('/messages') && c.body.messaging_product);

test.before(async () => {
  mock = createMock();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${mock.server.address().port}`;
  mock.state.ownerWa = OWNER;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-'));
  const profile = JSON.parse(fs.readFileSync(path.join(__dirname, '../../config/business.example.json'), 'utf8'));
  profile.photo_library = [{ url: `${base}/img/1.jpg`, description: 'biryani' }, { url: `${base}/img/2.jpg`, description: 'restaurant interior' }];
  profile.ads.enabled = true;
  profile.ads.max_daily_budget = 1000;
  profile.ads.max_cost_per_lead = 100;
  fs.writeFileSync(path.join(dir, 'business.json'), JSON.stringify(profile));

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
  });
  gp = require('..');
  db = gp._internal.db;
  await db.q('DROP TABLE IF EXISTS gp_campaigns, gp_posts, gp_outbox, gp_state, gp_leads, gp_lead_messages, gp_processed_messages, gp_events CASCADE');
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
});

test('webhook verification handshake', () => {
  assert.deepEqual(gp.verifyWhatsApp({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '42' }), { status: 200, body: '42' });
  assert.equal(gp.verifyWhatsApp({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '42' }).status, 403);
});

test('planning creates posts; owner window closed -> queued + wake-up template', async () => {
  calls();
  const r = await gp.planContent();
  assert.equal(r.created, 2);
  const cs = calls();
  const claude = cs.find((c) => c.path.startsWith('/v1/messages'));
  assert.ok(claude, 'Claude was called');
  assert.equal(claude.body.model, 'claude-opus-5-5');
  assert.match(JSON.stringify(claude.body.messages), /Hyderabad rain/, 'trends are in the prompt');
  const sends = waSends(cs);
  assert.equal(sends.length, 1, 'only the wake-up template is sent');
  assert.equal(sends[0].body.type, 'template');
  assert.equal(sends[0].body.template.components[0].parameters[0].text, '2');
  const posts = await db.q('SELECT * FROM gp_posts ORDER BY id');
  assert.deepEqual(posts.map((p) => p.status), ['pending_approval', 'pending_approval']);
  assert.ok(posts.every((p) => p.image_url && p.hashtags.includes('#foodie')));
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
  assert.equal(sends.length, 2);
  assert.equal(sends[0].body.type, 'interactive');
  assert.equal(sends[0].body.interactive.header.type, 'image');
  assert.deepEqual(sends[0].body.interactive.action.buttons.map((b) => b.reply.id), ['post:approve:1', 'post:edit:1', 'post:reject:1']);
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

test('publisher posts due posts to Facebook and Instagram', async () => {
  await db.q("UPDATE gp_posts SET scheduled_at = now() - interval '1 minute' WHERE id IN (1,2)");
  calls();
  const r = await gp.publishDue();
  assert.equal(r.published, 2);
  const cs = calls();
  assert.equal(cs.filter((c) => c.path.endsWith('/page1/photos')).length, 2);
  assert.equal(cs.filter((c) => c.path.endsWith('/ig1/media_publish')).length, 2);
  const photo = cs.find((c) => c.path.endsWith('/page1/photos'));
  assert.equal(photo.auth, 'Bearer mock_page_token', 'page token used for page posts');
  const rows = await db.q('SELECT status, fb_post_id, ig_media_id FROM gp_posts WHERE id IN (1,2)');
  assert.ok(rows.every((x) => x.status === 'published' && x.fb_post_id && x.ig_media_id));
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
  assert.match(toOwner.body.text.body, /Hot lead/);
  const lead = await db.one('SELECT * FROM gp_leads WHERE wa_id=$1', [LEAD]);
  assert.equal(lead.qualified, true);
  calls();
  await webhook([txt(LEAD, 'ok and do you deliver? I want to order')]);
  assert.equal(waSends(calls()).filter((s) => s.body.to === OWNER).length, 0, 'owner alerted only once per lead');
});

test('BOOST proposes an ad with budget clamped to owner limits', async () => {
  calls();
  await webhook([txt(OWNER, 'BOOST')]);
  const camp = await db.one('SELECT * FROM gp_campaigns ORDER BY id DESC LIMIT 1');
  assert.equal(camp.status, 'proposed');
  assert.equal(Number(camp.daily_budget), 1000, 'Claude asked for 5000/day, capped at 1000');
  assert.equal(camp.days, 7, 'Claude asked for 30 days, capped at max_days');
  const msg = waSends(calls()).find((s) => s.body.type === 'interactive');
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
  const creative = cs.find((c) => c.path.endsWith('/act_555/adcreatives'));
  assert.equal(creative.body.object_story_spec.link_data.call_to_action.type, 'WHATSAPP_MESSAGE');
  assert.equal(cs.filter((c) => c.method === 'POST' && c.body.status === 'ACTIVE').length, 3, 'ad, ad set, campaign activated');
});

test('guardian pauses an ad that spends without conversations', async () => {
  mock.state.insights = { spend: '350', actions: [] };
  calls();
  const r = await gp.guardAds();
  assert.equal(r.actions[0].action, 'paused_no_leads');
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
  assert.ok(delivered.some((s) => /New WhatsApp leads today: 1/.test(s.body.text?.body || '')));
});

test('free-text idea becomes a post for approval', async () => {
  calls();
  await webhook([txt(OWNER, 'Post about our new mango lassi, only this weekend')]);
  const last = await db.one('SELECT * FROM gp_posts ORDER BY id DESC LIMIT 1');
  assert.equal(last.status, 'pending_approval');
  const claude = calls().find((c) => c.path.startsWith('/v1/messages'));
  assert.match(JSON.stringify(claude.body.messages), /mango lassi/);
});

test('error alerts are throttled', async () => {
  calls();
  assert.notEqual((await gp.alertOwner('Publisher failed: x')).result, 'throttled');
  assert.equal((await gp.alertOwner('Publisher failed: x')).result, 'throttled');
  assert.notEqual((await gp.alertOwner('Other failure')).result, 'throttled');
});

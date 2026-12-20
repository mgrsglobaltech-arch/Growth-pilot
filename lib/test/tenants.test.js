'use strict';
// Multi-tenant: one business can never see or change another's data, each tenant gets its
// own settings, profile and encrypted tokens, webhooks reach the right tenant, and the
// scheduler runs each tenant's jobs in its own time zone.
// Needs: TEST_DATABASE_URL (a throwaway database; tables are dropped).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMock } = require('../../mock/server');

if (!process.env.TEST_DATABASE_URL) {
  test('tenants (skipped: set TEST_DATABASE_URL to a throwaway Postgres database)', { skip: true }, () => {});
  return;
}

const SECRET = 'test_app_secret';
const OWNER1 = '919000000001';
const OWNER2 = '919000000002';
let mock;
let gp;
let db;
let tenants;
let tenant2;
const calls = () => mock.calls.splice(0);
const waSends = (cs) => cs.filter((c) => c.path.endsWith('/messages') && c.body.messaging_product);

function signed(body) {
  const rawBody = JSON.stringify(body);
  return { body, rawBody, signature: `sha256=${crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex')}` };
}
const waHook = (phoneNumberId, from, text, id) => signed({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id: phoneNumberId },
    contacts: [{ wa_id: from, profile: { name: 'Test' } }],
    messages: [{ id, from, type: 'text', text: { body: text } }],
  } }] }],
});

test.before(async () => {
  mock = createMock();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpt-'));
  const profile = JSON.parse(fs.readFileSync(path.join(__dirname, '../../config/business.example.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'business.json'), JSON.stringify(profile));
  Object.assign(process.env, {
    GP_ENV_FILE: path.join(dir, 'none.env'),
    BUSINESS_PROFILE_PATH: path.join(dir, 'business.json'),
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    DRY_RUN: 'false',
    ANTHROPIC_API_KEY: 'test-key',
    ANTHROPIC_BASE_URL: base,
    META_GRAPH_BASE_URL: base,
    META_ACCESS_TOKEN: 'platform_token',
    META_APP_SECRET: SECRET,
    WA_PHONE_NUMBER_ID: 'phone1',
    WA_VERIFY_TOKEN: 'verify-me',
    OWNER_WHATSAPP: OWNER1,
    MEDIA_SERVICE_URL: base,
    TRENDS_RSS_URL: `${base}/trends/rss`,
    GP_MASTER_KEY: crypto.randomBytes(32).toString('base64'),
  });
  gp = require('..');
  db = gp._internal.db;
  tenants = gp.tenants;
  await db.adminQuery('DROP TABLE IF EXISTS gp_campaigns, gp_posts, gp_outbox, gp_state, gp_leads, gp_lead_messages, gp_processed_messages, gp_events, gp_assets, gp_sales, gp_msg_map, gp_msg_ref, gp_ai_spend, gp_contacts, gp_tenant_secrets, gp_tenants, gp_runtime CASCADE');
  await db.close();
});

test.after(async () => {
  await db.close();
  mock.server.close();
});

test('an existing single-business database becomes tenant 1', async () => {
  // Tables as an older version created them, with data in them.
  await db.adminQuery(`CREATE TABLE gp_state (key TEXT PRIMARY KEY, value JSONB, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    INSERT INTO gp_state(key, value) VALUES ('holidays', '"cached"');
    CREATE TABLE gp_leads (wa_id TEXT PRIMARY KEY, name TEXT, summary TEXT, qualified BOOLEAN NOT NULL DEFAULT false,
      owner_notified BOOLEAN NOT NULL DEFAULT false, first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now());
    INSERT INTO gp_leads(wa_id, name) VALUES ('919811111111', 'Old customer');`);
  await db.ensureSchema();
  assert.equal(await db.getState('holidays'), 'cached', 'tenant 1 still sees its data');
  const raw = await db.adminQuery("SELECT tenant_id FROM gp_leads WHERE wa_id='919811111111'");
  assert.equal(raw[0].tenant_id, 1);
  const pk = await db.adminQuery("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid='gp_leads'::regclass AND contype='p'");
  assert.match(pk[0].d, /tenant_id, wa_id/);
  assert.deepEqual((await tenants.list()).map((t) => t.id), [1]);
});

test('queries run as the restricted role, so row-level security always applies', async () => {
  assert.equal((await db.one('SELECT current_user AS u')).u, 'gp_app');
  const rls = await db.adminQuery("SELECT relname FROM pg_class WHERE relname LIKE 'gp\\_%' AND relkind='r' AND relrowsecurity AND relforcerowsecurity ORDER BY 1");
  for (const t of ['gp_posts', 'gp_leads', 'gp_lead_messages', 'gp_state', 'gp_assets', 'gp_campaigns', 'gp_sales', 'gp_ai_spend']) {
    assert.ok(rls.some((r) => r.relname === t), `${t} has row-level security`);
  }
});

test('two tenants never see each other\'s rows', async () => {
  tenant2 = await tenants.create({ name: 'Example Bakery', settings: { ownerWa: `+${OWNER2}`, waPhoneNumberId: 'phone2' }, profile: { name: 'Example Bakery', timezone: 'Asia/Dubai' } });
  assert.equal(tenant2.id, 2);
  const lead = '919822222222';
  await tenants.run(1, async () => {
    await db.q("INSERT INTO gp_leads(wa_id, name) VALUES($1, 'Customer of business 1')", [lead]);
    await db.setState('greeting', 'one');
  });
  await tenants.run(2, async () => {
    // The same customer number can be a lead of both businesses.
    await db.q("INSERT INTO gp_leads(wa_id, name) VALUES($1, 'Customer of business 2')", [lead]);
    await db.setState('greeting', 'two');
  });
  await tenants.run(1, async () => {
    assert.equal(await db.getState('greeting'), 'one');
    assert.equal((await db.one('SELECT name FROM gp_leads WHERE wa_id=$1', [lead])).name, 'Customer of business 1');
    assert.ok((await db.q('SELECT DISTINCT tenant_id FROM gp_leads')).every((r) => r.tenant_id === 1));
  });
  await tenants.run(2, async () => {
    assert.equal(await db.getState('greeting'), 'two');
    assert.equal(await db.getState('holidays'), null, 'tenant 1\'s state is invisible');
    const rows = await db.q('SELECT name FROM gp_leads');
    assert.deepEqual(rows.map((r) => r.name), ['Customer of business 2']);
    // Even a query that names the other tenant gets nothing, and cannot write there.
    assert.equal((await db.q('SELECT * FROM gp_leads WHERE tenant_id=1')).length, 0);
    assert.equal((await db.q("UPDATE gp_leads SET name='hacked' WHERE tenant_id=1 RETURNING wa_id")).length, 0);
    await assert.rejects(db.q("INSERT INTO gp_leads(tenant_id, wa_id) VALUES (1, '919833333333')"), /row-level security/);
  });
  await tenants.run(1, async () => {
    assert.equal((await db.one('SELECT name FROM gp_leads WHERE wa_id=$1', [lead])).name, 'Customer of business 1', 'not changed by tenant 2');
  });
});

test('each tenant gets its own settings and business profile', async () => {
  await tenants.run(1, () => {
    const c = require('../config').cfg();
    assert.equal(c.ownerWa, OWNER1);
    assert.equal(c.waPhoneNumberId, 'phone1');
    assert.equal(require('../config').loadProfile().name, 'Spice Route Kitchen');
  });
  await tenants.run(2, () => {
    const c = require('../config').cfg();
    assert.equal(c.ownerWa, OWNER2, 'digits only');
    assert.equal(c.waPhoneNumberId, 'phone2');
    assert.equal(c.anthropicApiKey, 'test-key', 'platform keys are shared');
    const p = require('../config').loadProfile();
    assert.equal(p.name, 'Example Bakery');
    assert.equal(p.creative.tier, 'premium', 'defaults filled in');
  });
  const t3 = await tenants.create({ name: 'No profile yet' });
  await assert.rejects(tenants.run(t3.id, async () => require('../config').loadProfile()), /no business profile yet/,
    'a new tenant never falls back to business.json');
  await tenants.update(t3.id, { status: 'cancelled' });
});

test('unknown settings are refused', async () => {
  await assert.rejects(tenants.update(2, { settings: { anthropicApiKey: 'x' } }), /Unknown tenant setting/);
  await assert.rejects(tenants.setSecret(2, 'databaseUrl', 'x'), /Unknown secret/);
});

test('tokens are stored encrypted and bound to their tenant', async () => {
  await tenants.setSecret(2, 'metaToken', 'tenant2_meta_token');
  const raw = await db.adminQuery('SELECT tenant_id, name, value FROM gp_tenant_secrets WHERE tenant_id=2');
  assert.equal(raw.length, 1);
  assert.ok(!raw[0].value.includes('tenant2_meta_token'));
  assert.equal(await tenants.getSecret(2, 'metaToken'), 'tenant2_meta_token');
  await tenants.run(2, () => {
    const c = require('../config').cfg();
    assert.equal(c.metaToken, 'tenant2_meta_token');
    assert.equal(c.waToken, 'tenant2_meta_token', 'WhatsApp uses the tenant token too');
  });
  await tenants.run(1, () => assert.equal(require('../config').cfg().metaToken, 'platform_token'));
  // A value copied to another tenant does not decrypt.
  await db.adminQuery("INSERT INTO gp_tenant_secrets(tenant_id, name, value) SELECT 1, 'metaToken', value FROM gp_tenant_secrets WHERE tenant_id=2 AND name='metaToken'");
  await assert.rejects(tenants.getSecret(1, 'metaToken'));
  await db.adminQuery("DELETE FROM gp_tenant_secrets WHERE tenant_id=1 AND name='metaToken'");
  await tenants.setSecret(2, 'metaToken', null);
  assert.equal(await tenants.getSecret(2, 'metaToken'), null);
});

test('WhatsApp webhooks reach the tenant that owns the number', async () => {
  calls();
  let r = await gp.handleWhatsApp(waHook('phone2', OWNER2, 'HELP', 'wamid.t2a'));
  assert.equal(r.tenant, 2);
  let sends = waSends(calls());
  assert.ok(sends.length > 0, 'tenant 2 answered');
  assert.ok(sends.every((s) => s.path.endsWith('/phone2/messages') && s.body.to === OWNER2), 'from tenant 2\'s number to its owner');

  r = await gp.handleWhatsApp(waHook('phone1', OWNER1, 'HELP', 'wamid.t1a'));
  assert.equal(r.tenant, 1);
  sends = waSends(calls());
  assert.ok(sends.length > 0 && sends.every((s) => s.path.endsWith('/phone1/messages') && s.body.to === OWNER1));

  // Each owner's 24-hour window is tracked for their own business.
  assert.ok(await tenants.run(1, () => db.getState('owner_last_inbound')));
  assert.ok(await tenants.run(2, () => db.getState('owner_last_inbound')));

  // A number nobody owns is ignored.
  r = await gp.handleWhatsApp(waHook('phone_unknown', OWNER1, 'HELP', 'wamid.x1'));
  assert.equal(r.ok, false);
  assert.equal(waSends(calls()).length, 0);

  // A bad signature is refused before any routing.
  const bad = waHook('phone2', OWNER2, 'HELP', 'wamid.t2b');
  bad.signature = 'sha256=00';
  assert.equal((await gp.handleWhatsApp(bad)).ok, false);
  assert.equal(waSends(calls()).length, 0);

  // The same message id for two tenants is handled by each (duplicates are per tenant).
  r = await gp.handleWhatsApp(waHook('phone2', '919844444444', 'hello', 'wamid.same'));
  assert.equal(r.tenant, 2);
  r = await gp.handleWhatsApp(waHook('phone1', '919844444444', 'hello', 'wamid.same'));
  assert.equal(r.tenant, 1);
  assert.notEqual(r.results?.[0]?.skipped, 'duplicate');
  calls();
});

test('connect links belong to the tenant that asked for them', async () => {
  const connect = require('../flows/connect');
  assert.equal(connect.tenantOfKey('2.abcdef'), 2);
  assert.equal(connect.tenantOfKey('abcdef'), 1, 'older links are tenant 1');
  assert.equal((await gp.connectPage({ k: '99.abcdef' })).status, 403, 'unknown tenant');
});

test('the scheduler runs each tenant\'s jobs at its own local time', async () => {
  const scheduler = require('../scheduler');
  // 03:30 UTC = 09:00 in India (tenant 1) and 07:30 in Dubai (tenant 2).
  let due = await scheduler.dueJobs(new Date('2026-12-21T03:30:00Z'));
  assert.deepEqual(due.map((d) => [d.tenantId, d.jobs]), [[1, ['publishDue']], [2, ['publishDue']]]);
  // 03:00 UTC = 07:00 in Dubai: tenant 2 plans its posts; tenant 1 (08:30 India) does not.
  due = await scheduler.dueJobs(new Date('2026-12-21T03:00:00Z'));
  assert.deepEqual(due.map((d) => [d.tenantId, d.jobs]), [[1, ['publishDue']], [2, ['planContent', 'publishDue']]]);
  // A paused tenant gets nothing.
  await tenants.update(2, { status: 'paused' });
  due = await scheduler.dueJobs(new Date('2026-12-21T03:00:00Z'));
  assert.deepEqual(due.map((d) => d.tenantId), [1]);
  await tenants.update(2, { status: 'active' });

  // tick() runs due jobs in the right tenant; a failing job alerts that tenant's owner only.
  const ran = [];
  const fake = {
    publishDue: async () => { ran.push(['publishDue', require('../tenant').currentId()]); return {}; },
    planContent: async () => { throw new Error('boom'); },
    alertOwner: async (m) => { ran.push(['alert', require('../tenant').currentId(), m]); },
  };
  const log = [];
  await scheduler.tick(new Date('2026-12-21T03:00:00Z'), { gp: fake, log: (e) => log.push(e) });
  assert.deepEqual(ran.filter((r) => r[0] === 'publishDue').map((r) => r[1]).sort(), [1, 2]);
  assert.deepEqual(ran.filter((r) => r[0] === 'alert').map((r) => [r[1], r[2]]), [[2, 'planContent failed: boom']]);
  assert.ok(log.some((e) => e.tenant === 2 && e.job === 'planContent' && e.ok === false));

  // Dry mode only reports.
  ran.length = 0;
  await scheduler.tick(new Date('2026-12-21T03:00:00Z'), { gp: fake, mode: 'dry', log: () => {} });
  assert.equal(ran.length, 0);
});

test('n8n\'s schedules stand aside while the engine scheduler runs', async () => {
  const scheduler = require('../scheduler');
  await scheduler.heartbeat('on');
  const r = await gp.dailyReport();
  assert.match(r.skipped, /engine scheduler/);
  await scheduler.heartbeat('dry');
  const r2 = await gp.healthCheck();
  assert.equal(r2.ok, true, 'other jobs are not affected');
  await db.adminQuery('DELETE FROM gp_runtime');
});

test('the engine server answers Meta and routes webhooks', async () => {
  const { createServer } = require('../server');
  const server = createServer({ log: () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    let res = await fetch(`${base}/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=777`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '777');
    assert.equal((await fetch(`${base}/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1`)).status, 403);

    calls();
    const h = waHook('phone2', OWNER2, 'HELP', 'wamid.srv1');
    res = await fetch(`${base}/webhook/whatsapp`, { method: 'POST', body: h.rawBody, headers: { 'content-type': 'application/json', 'x-hub-signature-256': h.signature } });
    assert.equal(res.status, 200);
    await Promise.allSettled([...server.background]);
    const sends = waSends(calls());
    assert.ok(sends.length > 0 && sends.every((s) => s.path.endsWith('/phone2/messages')));

    res = await fetch(`${base}/webhook/connect?k=2.deadbeef`);
    assert.equal(res.status, 503, 'connect page says what is missing');
    res = await fetch(`${base}/webhook/connect`, { method: 'POST', body: JSON.stringify({ k: '2.deadbeef' }) });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).ok, false);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  } finally {
    server.close();
  }
});

test('admin tool manages tenants', async () => {
  const { main } = require('../cli/tenants');
  const created = await main(['create', 'Example Clinic', '--set', 'ownerWa=+91 90000 00003', '--set', 'dryRun=true']);
  assert.equal(created.name, 'Example Clinic');
  assert.equal(created.settings.ownerWa, '+91 90000 00003');
  assert.equal(created.profile, 'none yet');
  const shown = await main(['set', String(created.id), 'pageId=pg9']);
  assert.equal(shown.settings.pageId, 'pg9');
  assert.equal(await tenants.forPageId('pg9'), created.id);
  process.env.META_APP_ID = '1';
  process.env.WA_SIGNUP_CONFIG_ID = '2';
  process.env.PUBLIC_URL = 'https://growth.example.com';
  try {
    assert.match(await main(['connect-link', '2']), /webhook\/connect\?k=2\.[0-9a-f]+/, 'link made for business 2');
  } finally {
    for (const k of ['META_APP_ID', 'WA_SIGNUP_CONFIG_ID', 'PUBLIC_URL']) delete process.env[k];
  }
  const listed = await main(['list']);
  assert.ok(listed.some((t) => t.id === created.id && t.page_id === 'pg9'));
});

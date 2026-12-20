'use strict';
const { Pool } = require('pg');
const { cfg, env } = require('./config');
const tenant = require('./tenant');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gp_posts (
  id SERIAL PRIMARY KEY,
  status TEXT NOT NULL,            -- pending_approval | awaiting_edit | approved | publishing | published | failed | rejected | expired
  caption TEXT NOT NULL,
  hashtags TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  idea TEXT,
  trend TEXT,
  why TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL,
  fb_post_id TEXT,
  ig_media_id TEXT,
  error TEXT,
  metrics JSONB,
  metrics_at TIMESTAMPTZ,
  score NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS gp_campaigns (
  id SERIAL PRIMARY KEY,
  status TEXT NOT NULL,            -- proposed | awaiting_budget | launching | active | paused | completed | rejected | failed
  post_id INT REFERENCES gp_posts(id),
  name TEXT,
  daily_budget NUMERIC NOT NULL,
  days INT NOT NULL,
  primary_text TEXT,
  rationale TEXT,
  expected TEXT,
  meta_campaign_id TEXT,
  meta_adset_id TEXT,
  meta_ad_id TEXT,
  spend NUMERIC NOT NULL DEFAULT 0,
  leads INT NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  pause_reason TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS gp_outbox (
  id SERIAL PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS gp_state (
  key TEXT PRIMARY KEY,
  value JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_leads (
  wa_id TEXT PRIMARY KEY,
  name TEXT,
  summary TEXT,
  qualified BOOLEAN NOT NULL DEFAULT false,
  owner_notified BOOLEAN NOT NULL DEFAULT false,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_lead_messages (
  id SERIAL PRIMARY KEY,
  wa_id TEXT NOT NULL,
  role TEXT NOT NULL,              -- user | assistant
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_processed_messages (
  id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_assets (
  id SERIAL PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'image', -- image | video
  description TEXT,
  quality TEXT,                        -- good | poor (Claude's check)
  source TEXT NOT NULL DEFAULT 'whatsapp',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_sales (
  id SERIAL PRIMARY KEY,
  lead_wa_id TEXT,
  campaign_id INT,
  amount NUMERIC NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_msg_map (
  wamid TEXT PRIMARY KEY,
  lead_wa_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_msg_ref (
  wamid TEXT PRIMARY KEY,
  post_id INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS gp_ai_spend (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,                  -- video | image | voice
  provider TEXT NOT NULL,
  units NUMERIC NOT NULL DEFAULT 0,    -- seconds / images / characters
  usd NUMERIC NOT NULL DEFAULT 0,      -- estimated cost
  ok BOOLEAN NOT NULL DEFAULT true,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE gp_assets ADD COLUMN IF NOT EXISTS enhanced JSONB NOT NULL DEFAULT '{}';
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS ai_cost NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS ai_paused_until TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS gp_contacts (
  wa_id TEXT PRIMARY KEY,
  name TEXT,
  removed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE gp_assets ADD COLUMN IF NOT EXISTS uses INT NOT NULL DEFAULT 0;
ALTER TABLE gp_assets ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
ALTER TABLE gp_assets ADD COLUMN IF NOT EXISTS issues TEXT;
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS ig_permalink TEXT;
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'plan';
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS format TEXT NOT NULL DEFAULT 'image';
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS media JSONB;
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS spec JSONB;
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS qa JSONB;
ALTER TABLE gp_posts ADD COLUMN IF NOT EXISTS ai_generated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'leads';
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS variants JSONB;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS meta_ad_ids JSONB;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS meta_form_id TEXT;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS results INT NOT NULL DEFAULT 0;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS review_status TEXT;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS last_scale_at TIMESTAMPTZ;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS scale_proposed_budget NUMERIC;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS form_leads_synced_at TIMESTAMPTZ;
ALTER TABLE gp_campaigns ADD COLUMN IF NOT EXISTS paused_ads JSONB NOT NULL DEFAULT '[]';
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'organic';
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS campaign_id INT;
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS ad_id TEXT;
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS ctwa_clid TEXT;
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS sold_amount NUMERIC NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS gp_events (
  id SERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ─── Multi-tenant (one row per client business) ────────────────────────
CREATE TABLE IF NOT EXISTS gp_tenants (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active | paused | cancelled
  plan TEXT NOT NULL DEFAULT 'standard',
  settings JSONB NOT NULL DEFAULT '{}',    -- this tenant's ids and options (see config.js TENANT_SETTINGS)
  profile JSONB,                           -- business profile; NULL = config/business.json (tenant 1)
  wa_phone_number_id TEXT UNIQUE,          -- routes incoming WhatsApp webhooks
  page_id TEXT UNIQUE,                     -- routes incoming Page webhooks (lead forms)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO gp_tenants(id, name) VALUES (1, 'Business 1') ON CONFLICT (id) DO NOTHING;
SELECT setval(pg_get_serial_sequence('gp_tenants', 'id'), GREATEST((SELECT max(id) FROM gp_tenants), 1));
CREATE TABLE IF NOT EXISTS gp_tenant_secrets (
  tenant_id INT NOT NULL REFERENCES gp_tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value TEXT NOT NULL,                     -- AES-256-GCM, see secrets.js; never plaintext
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, name)
);
-- Platform-wide values that belong to no tenant (e.g. the scheduler's heartbeat).
CREATE TABLE IF NOT EXISTS gp_runtime (
  key TEXT PRIMARY KEY,
  value JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION gp_current_tenant() RETURNS INT LANGUAGE sql STABLE
  AS $f$ SELECT NULLIF(current_setting('gp.tenant_id', true), '')::int $f$;

-- Every table belongs to a tenant. Existing rows become tenant 1; new rows take the
-- tenant of the connection, and row-level security hides other tenants' rows.
DO $do$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['gp_posts','gp_campaigns','gp_outbox','gp_state','gp_leads','gp_lead_messages',
    'gp_processed_messages','gp_assets','gp_sales','gp_msg_map','gp_msg_ref','gp_ai_spend','gp_contacts','gp_events'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS tenant_id INT NOT NULL DEFAULT 1 REFERENCES gp_tenants(id)', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN tenant_id SET DEFAULT gp_current_tenant()', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id)', t || '_tenant_idx', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'gp_tenant_isolation') THEN
      EXECUTE format('CREATE POLICY gp_tenant_isolation ON %I USING (tenant_id = gp_current_tenant()) WITH CHECK (tenant_id = gp_current_tenant())', t);
    END IF;
  END LOOP;
END $do$;

-- Keys that were unique for one business are unique per tenant.
DO $do$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('gp_state','key'), ('gp_leads','wa_id'), ('gp_contacts','wa_id'),
      ('gp_processed_messages','id'), ('gp_msg_map','wamid'), ('gp_msg_ref','wamid')) AS v(tbl, col) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = r.tbl::regclass AND contype = 'p'
                   AND pg_get_constraintdef(oid) LIKE '%tenant_id%') THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', r.tbl, r.tbl || '_pkey');
      EXECUTE format('ALTER TABLE %I ADD PRIMARY KEY (tenant_id, %I)', r.tbl, r.col);
    END IF;
  END LOOP;
END $do$;
ALTER TABLE gp_assets DROP CONSTRAINT IF EXISTS gp_assets_url_key;
CREATE UNIQUE INDEX IF NOT EXISTS gp_assets_tenant_url ON gp_assets (tenant_id, url);

-- The engine works as gp_app, a role without superuser rights, so row-level security
-- always applies (a superuser or table owner would bypass it).
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gp_app') THEN CREATE ROLE gp_app NOLOGIN; END IF;
  BEGIN EXECUTE format('GRANT gp_app TO %I', current_user); EXCEPTION WHEN others THEN NULL; END;
END $do$;
GRANT USAGE ON SCHEMA public TO gp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gp_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO gp_app;
`;

let pool = null;
let ready = null;

// Role the engine's queries run as; '' turns it off (only for a database user that is
// neither superuser nor table owner, where row-level security already applies).
const appRole = () => env('GP_DB_ROLE', 'gp_app');

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: cfg().databaseUrl, max: 4 });
    pool.on('error', () => {}); // idle-client errors must not crash the n8n runner
  }
  return pool;
}

function tenantIdOrThrow() {
  const id = tenant.currentId();
  if (!Number.isInteger(id) || id < 1) throw new Error(`Invalid tenant id ${id}`);
  return id;
}

/** Make a pooled connection act for the current tenant (and as the restricted role). */
async function enter(client) {
  const id = tenantIdOrThrow();
  const role = appRole();
  if (client.gpRole !== role) {
    await client.query(role ? `SET ROLE ${client.escapeIdentifier(role)}` : 'RESET ROLE');
    client.gpRole = role;
  }
  if (client.gpTenant !== id) {
    await client.query(`SELECT set_config('gp.tenant_id', '${id}', false)`);
    client.gpTenant = id;
  }
}

/** Run fn(client) inside a transaction. */
async function withTx(fn) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await enter(client);
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Run SQL as the login user (schema changes, maintenance). Not for tenant data. */
async function asAdmin(fn) {
  const client = await getPool().connect();
  try {
    await client.query('RESET ROLE');
    client.gpRole = undefined;
    return await fn(client);
  } finally {
    client.release();
  }
}

async function ensureSchema() {
  if (!ready) {
    ready = asAdmin(async (client) => {
      await client.query('SELECT pg_advisory_lock(727274)');
      try {
        await client.query(SCHEMA);
      } finally {
        await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
      }
    }).catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

async function adminQuery(text, params = []) {
  return asAdmin(async (client) => (await client.query(text, params)).rows);
}

async function q(text, params = []) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await enter(client);
    return (await client.query(text, params)).rows;
  } finally {
    client.release();
  }
}

async function one(text, params) {
  return (await q(text, params))[0] || null;
}

async function getState(key) {
  const r = await one('SELECT value FROM gp_state WHERE key=$1', [key]);
  return r ? r.value : null;
}

async function setState(key, value) {
  await q(
    `INSERT INTO gp_state(key, value, updated_at) VALUES($1, $2, now())
     ON CONFLICT (tenant_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
    [key, JSON.stringify(value)],
  );
}

async function logEvent(type, data) {
  await q('INSERT INTO gp_events(type, data) VALUES($1, $2)', [type, JSON.stringify(data ?? null)]).catch(() => {});
}

// Locks use their own connections, so jobs waiting for a lock never starve the query pool.
let lockPool = null;
function getLockPool() {
  if (!lockPool) {
    lockPool = new Pool({ connectionString: cfg().databaseUrl, max: 12 });
    lockPool.on('error', () => {});
  }
  return lockPool;
}

/**
 * Run fn while holding a cluster-wide lock named `name` for the current tenant (Postgres
 * advisory lock). Used so two WhatsApp messages or a cron run and a message don't race.
 * Different tenants never wait for each other. `global: true` locks across all tenants.
 */
async function withLock(name, fn, timeoutMs = 600000, { global = false } = {}) {
  await ensureSchema();
  const key = global ? `gp:*:${name}` : `gp:${tenantIdOrThrow()}:${name}`;
  const client = await getLockPool().connect();
  try {
    await client.query(`SET statement_timeout = ${Number(timeoutMs)}`);
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

/** Try to take a lock without waiting; returns a release function, or null if it is held. */
async function tryLock(name) {
  await ensureSchema();
  const key = `gp:*:${name}`;
  const client = await getLockPool().connect();
  const got = (await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [key]).catch(() => [{ ok: false }])).rows?.[0]?.ok;
  if (!got) {
    client.release();
    return null;
  }
  return async () => {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {});
    client.release();
  };
}

async function close() {
  if (pool) await pool.end();
  if (lockPool) await lockPool.end();
  pool = null;
  lockPool = null;
  ready = null;
}

module.exports = { q, one, getState, setState, logEvent, close, ensureSchema, withLock, tryLock, withTx, adminQuery };

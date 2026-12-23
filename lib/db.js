'use strict';
const { Pool } = require('pg');
const { cfg } = require('./config');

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
ALTER TABLE gp_leads ADD COLUMN IF NOT EXISTS voice_disclosed BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS gp_events (
  id SERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

let pool = null;
let ready = null;

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: cfg().databaseUrl, max: 4 });
    pool.on('error', () => {}); // idle-client errors must not crash the n8n runner
  }
  return pool;
}

/** Run fn(client) inside a transaction. */
async function withTx(fn) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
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

async function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      const client = await getPool().connect();
      try {
        await client.query('SELECT pg_advisory_lock(727274)');
        await client.query(SCHEMA);
      } finally {
        await client.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
        client.release();
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

async function q(text, params = []) {
  await ensureSchema();
  const res = await getPool().query(text, params);
  return res.rows;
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
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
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
 * Run fn while holding a cluster-wide lock named `name` (Postgres advisory lock).
 * Used so two WhatsApp messages or a cron run and a message don't race each other.
 */
async function withLock(name, fn, timeoutMs = 600000) {
  await ensureSchema();
  const client = await getLockPool().connect();
  try {
    await client.query(`SET statement_timeout = ${Number(timeoutMs)}`);
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [`gp:${name}`]);
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`gp:${name}`]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

async function close() {
  if (pool) await pool.end();
  if (lockPool) await lockPool.end();
  pool = null;
  lockPool = null;
  ready = null;
}

module.exports = { q, one, getState, setState, logEvent, close, ensureSchema, withLock, withTx };

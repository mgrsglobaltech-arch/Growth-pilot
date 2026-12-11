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

async function close() {
  if (pool) await pool.end();
  pool = null;
  ready = null;
}

module.exports = { q, one, getState, setState, logEvent, close, ensureSchema };

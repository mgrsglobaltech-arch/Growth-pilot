'use strict';
// The client businesses ("tenants"): create, load, look up by WhatsApp number or Page,
// and keep their tokens encrypted. gp_tenants itself has no row-level security: it is the
// directory used to decide which tenant a webhook or job belongs to.
const { q, one } = require('./db');
const tenant = require('./tenant');
const secrets = require('./secrets');
const { TENANT_SETTINGS, TENANT_SECRETS } = require('./config');

const STATUSES = ['active', 'paused', 'cancelled'];

function rowToTenant(row, secretValues = {}) {
  return {
    id: row.id, name: row.name, status: row.status, plan: row.plan,
    settings: row.settings || {}, profile: row.profile || null, secrets: secretValues, loaded: true,
  };
}

/** Decrypted tokens of a tenant (only the names the engine uses). */
async function loadSecrets(id) {
  const rows = await q('SELECT name, value FROM gp_tenant_secrets WHERE tenant_id=$1', [id]);
  const out = {};
  if (!rows.length) return out;
  for (const r of rows) {
    try {
      out[r.name] = secrets.decrypt(id, r.name, r.value);
    } catch (e) {
      // Wrong or missing GP_MASTER_KEY: work without the token rather than crash every job.
      out[r.name] = undefined;
    }
  }
  return out;
}

async function load(id) {
  const row = await one('SELECT * FROM gp_tenants WHERE id=$1', [Number(id)]);
  if (!row) return null;
  return rowToTenant(row, await loadSecrets(row.id));
}

/** Run fn as tenant `id` (its settings, tokens, profile and rows). */
async function run(id, fn) {
  const t = await load(id);
  if (!t) throw new Error(`Unknown tenant ${id}`);
  return tenant.runWith(t, fn);
}

async function list({ status } = {}) {
  return status
    ? q('SELECT id, name, status, plan, wa_phone_number_id, page_id, created_at FROM gp_tenants WHERE status=$1 ORDER BY id', [status])
    : q('SELECT id, name, status, plan, wa_phone_number_id, page_id, created_at FROM gp_tenants ORDER BY id');
}

function cleanSettings(settings = {}) {
  const out = {};
  for (const [k, v] of Object.entries(settings)) {
    if (!TENANT_SETTINGS.includes(k)) throw new Error(`Unknown tenant setting "${k}". Allowed: ${TENANT_SETTINGS.join(', ')}`);
    out[k] = v;
  }
  return out;
}

async function create({ name, plan = 'standard', settings = {}, profile = null } = {}) {
  if (!name) throw new Error('A tenant needs a name');
  const s = cleanSettings(settings);
  const row = await one(
    `INSERT INTO gp_tenants(name, plan, settings, profile, wa_phone_number_id, page_id)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [name, plan, JSON.stringify(s), profile ? JSON.stringify(profile) : null, s.waPhoneNumberId || null, s.pageId || null],
  );
  return rowToTenant(row);
}

/** Change name, status, plan or profile, and merge settings (a null value removes one). */
async function update(id, { name, status, plan, settings, profile } = {}) {
  if (status && !STATUSES.includes(status)) throw new Error(`Status must be one of ${STATUSES.join(', ')}`);
  const cur = await one('SELECT * FROM gp_tenants WHERE id=$1', [id]);
  if (!cur) throw new Error(`Unknown tenant ${id}`);
  const merged = { ...(cur.settings || {}) };
  for (const [k, v] of Object.entries(cleanSettings(settings || {}))) {
    if (v === null) delete merged[k];
    else merged[k] = v;
  }
  const given = settings || {};
  const newProfile = profile === undefined ? cur.profile : profile;
  const row = await one(
    `UPDATE gp_tenants SET name=$2, status=$3, plan=$4, settings=$5, profile=$6,
       wa_phone_number_id=$7, page_id=$8, updated_at=now() WHERE id=$1 RETURNING *`,
    [id, name ?? cur.name, status ?? cur.status, plan ?? cur.plan, JSON.stringify(merged),
      newProfile ? JSON.stringify(newProfile) : null,
      'waPhoneNumberId' in given ? merged.waPhoneNumberId || null : cur.wa_phone_number_id,
      'pageId' in given ? merged.pageId || null : cur.page_id],
  );
  return rowToTenant(row);
}

/** Point incoming WhatsApp webhooks for this number at the tenant (set when it connects). */
async function setPhoneNumberId(id, phoneNumberId) {
  await q('UPDATE gp_tenants SET wa_phone_number_id=NULL WHERE wa_phone_number_id=$1 AND id<>$2', [phoneNumberId, id]);
  await q('UPDATE gp_tenants SET wa_phone_number_id=$2, updated_at=now() WHERE id=$1', [id, phoneNumberId]);
}

async function setSecret(id, name, value) {
  if (!TENANT_SECRETS.includes(name)) throw new Error(`Unknown secret "${name}". Allowed: ${TENANT_SECRETS.join(', ')}`);
  if (value === null || value === undefined || value === '') {
    await q('DELETE FROM gp_tenant_secrets WHERE tenant_id=$1 AND name=$2', [id, name]);
    return;
  }
  await q(
    `INSERT INTO gp_tenant_secrets(tenant_id, name, value, updated_at) VALUES($1,$2,$3,now())
     ON CONFLICT (tenant_id, name) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
    [id, name, secrets.encrypt(id, name, value)],
  );
}

async function getSecret(id, name) {
  const r = await one('SELECT value FROM gp_tenant_secrets WHERE tenant_id=$1 AND name=$2', [id, name]);
  return r ? secrets.decrypt(id, name, r.value) : null;
}

/**
 * Which tenant an incoming WhatsApp event belongs to, from the phone number id Meta sends.
 * Tenant 1 also owns WA_PHONE_NUMBER_ID from .env, and while it is the only tenant it gets
 * every event (as the single-business install always did).
 */
async function forPhoneNumberId(phoneNumberId, { envPhoneNumberId } = {}) {
  if (phoneNumberId) {
    const r = await one('SELECT id FROM gp_tenants WHERE wa_phone_number_id=$1', [String(phoneNumberId)]);
    if (r) return r.id;
    if (envPhoneNumberId && String(envPhoneNumberId) === String(phoneNumberId)) return tenant.DEFAULT_ID;
  }
  const n = await one('SELECT count(*)::int AS n FROM gp_tenants');
  return n.n === 1 ? tenant.DEFAULT_ID : null;
}

async function forPageId(pageId) {
  const r = await one('SELECT id FROM gp_tenants WHERE page_id=$1', [String(pageId)]);
  return r ? r.id : null;
}

module.exports = { load, run, list, create, update, setSecret, getSecret, setPhoneNumberId, forPhoneNumberId, forPageId, STATUSES };

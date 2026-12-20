'use strict';
// Encryption for client tokens kept in the database (AES-256-GCM).
// The master key lives only in the server's environment (GP_MASTER_KEY, 32 random bytes,
// base64). Each tenant gets its own key derived from it, and every value is bound to its
// tenant and name, so a value copied to another row or tenant does not decrypt.
// Create a key with:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
const crypto = require('crypto');
const { env } = require('./config');

const VERSION = 'v1';

function masterKey() {
  const raw = env('GP_MASTER_KEY', '');
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('GP_MASTER_KEY must be 32 random bytes, base64-encoded');
  return key;
}

const available = () => Boolean(masterKey());

function tenantKey(tenantId) {
  const master = masterKey();
  if (!master) throw new Error('GP_MASTER_KEY is not set: client tokens cannot be stored. Add it to .env (see docs/phase1-multi-tenant.md).');
  return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(`growthpilot-tenant:${tenantId}`), 32));
}

const aad = (tenantId, name) => Buffer.from(`${tenantId}:${name}`);

function encrypt(tenantId, name, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tenantKey(tenantId), iv);
  cipher.setAAD(aad(tenantId, name));
  const data = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

function decrypt(tenantId, name, stored) {
  const [version, iv, tag, data] = String(stored || '').split('.');
  if (version !== VERSION || !iv || !tag || data === undefined) throw new Error(`Secret ${name} has an unknown format`);
  const decipher = crypto.createDecipheriv('aes-256-gcm', tenantKey(tenantId), Buffer.from(iv, 'base64'));
  decipher.setAAD(aad(tenantId, name));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt, available };

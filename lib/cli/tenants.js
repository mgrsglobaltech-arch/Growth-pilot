#!/usr/bin/env node
'use strict';
// Manage client businesses (tenants) from the server until the admin panel exists.
//
//   node cli/tenants.js list
//   node cli/tenants.js show 2
//   node cli/tenants.js create "Example Bakery" --profile bakery.json --set ownerWa=91XXXXXXXXXX --set dryRun=true
//   node cli/tenants.js set 2 pageId=123 igUserId=456 adAccountId=act_789 waPhoneNumberId=111
//   node cli/tenants.js profile 2 bakery.json
//   node cli/tenants.js status 2 paused
//   node cli/tenants.js secret 2 metaToken        (reads the token from standard input, never from the command line)
//   node cli/tenants.js connect-link 2            (one-hour "Connect WhatsApp" link to send to that business)
//
// In Docker:  docker compose exec engine node cli/tenants.js list
const fs = require('fs');
const tenants = require('../tenants');
const db = require('../db');
const { TENANT_SETTINGS, TENANT_SECRETS } = require('../config');

function parsePairs(pairs) {
  const out = {};
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i < 1) throw new Error(`Expected key=value, got "${p}"`);
    const k = p.slice(0, i);
    const v = p.slice(i + 1);
    out[k] = v === 'null' || v === '' ? null : v === 'true' ? true : v === 'false' ? false : v;
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readStdin() {
  return new Promise((resolve) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { s += c; });
    process.stdin.on('end', () => resolve(s.trim()));
  });
}

async function show(id) {
  const t = await tenants.load(id);
  if (!t) throw new Error(`No tenant ${id}`);
  const set = await db.q('SELECT name, updated_at FROM gp_tenant_secrets WHERE tenant_id=$1 ORDER BY name', [id]);
  return {
    id: t.id, name: t.name, status: t.status, plan: t.plan, settings: t.settings,
    profile: t.profile ? `${t.profile.name || '(no name)'} (saved in the database)` : (t.id === 1 ? 'config/business.json' : 'none yet'),
    tokens: set.map((r) => `${r.name} (set ${new Date(r.updated_at).toISOString().slice(0, 10)})`),
  };
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'list':
      return tenants.list();
    case 'show':
      return show(Number(rest[0]));
    case 'create': {
      const name = rest[0];
      const opts = { settings: {} };
      for (let i = 1; i < rest.length; i++) {
        if (rest[i] === '--profile') opts.profile = readJson(rest[++i]);
        else if (rest[i] === '--set') Object.assign(opts.settings, parsePairs([rest[++i]]));
        else if (rest[i] === '--plan') opts.plan = rest[++i];
        else throw new Error(`Unknown option ${rest[i]}`);
      }
      const t = await tenants.create({ name, ...opts });
      return show(t.id);
    }
    case 'set':
      await tenants.update(Number(rest[0]), { settings: parsePairs(rest.slice(1)) });
      return show(Number(rest[0]));
    case 'profile':
      await tenants.update(Number(rest[0]), { profile: readJson(rest[1]) });
      return show(Number(rest[0]));
    case 'status':
      await tenants.update(Number(rest[0]), { status: rest[1] });
      return show(Number(rest[0]));
    case 'secret': {
      const value = await readStdin();
      await tenants.setSecret(Number(rest[0]), rest[1], value || null);
      return show(Number(rest[0]));
    }
    case 'connect-link':
      return tenants.run(Number(rest[0]), () => require('../flows/connect').connectLink());
    default:
      return [
        'Usage: node cli/tenants.js list | show <id> | create "<name>" [--profile file.json] [--set key=value] [--plan name]',
        '       | set <id> key=value... | profile <id> file.json | status <id> active|paused|cancelled | secret <id> <name> < token',
        '       | connect-link <id>',
        `Settings: ${TENANT_SETTINGS.join(', ')}`,
        `Tokens: ${TENANT_SECRETS.join(', ')}`,
      ].join('\n');
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((out) => console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2)))
    .catch((e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; })
    .finally(() => db.close());
}

module.exports = { main };

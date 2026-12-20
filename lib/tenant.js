'use strict';
// Which client business ("tenant") the current work is for.
// Every job, webhook and query runs inside a tenant context; the database only shows
// that tenant's rows (row-level security, see db.js). Code that runs without a context
// (the n8n workflows, tests, the single-business install) works as tenant 1.
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const DEFAULT_ID = 1;
const DEFAULT = Object.freeze({ id: DEFAULT_ID, name: null, status: 'active', settings: {}, secrets: {}, profile: null, loaded: false });

/** The tenant of the current async context (tenant 1 when none was set). */
function current() {
  return als.getStore() || DEFAULT;
}

function currentId() {
  return current().id;
}

const inContext = () => Boolean(als.getStore());

/** Run fn with `tenant` (a loaded tenant object, see tenants.js) as the current tenant. */
function runWith(tenant, fn) {
  const id = Number(tenant?.id);
  if (!Number.isInteger(id) || id < 1) throw new Error(`Invalid tenant id: ${tenant?.id}`);
  return als.run({ ...DEFAULT, ...tenant, id }, fn);
}

module.exports = { current, currentId, inContext, runWith, DEFAULT_ID };

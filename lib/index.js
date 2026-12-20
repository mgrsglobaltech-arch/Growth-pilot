'use strict';
// GrowthPilot engine. Called by the engine's own server (server.js) for every tenant, or by
// n8n Code nodes for the single-business install (tenant 1), e.g.
//   const gp = require('growthpilot');
//   return [{ json: await gp.planContent() }];
const { fetch } = require('./http');
const content = require('./flows/content');
const publish = require('./flows/publish');
const ads = require('./flows/ads');
const inbox = require('./flows/inbox');
const { report } = require('./flows/report');
const db = require('./db');
const { cfg, loadProfile } = require('./config');
const tenant = require('./tenant');
const tenants = require('./tenants');
const scheduler = require('./scheduler');

/** Run fn as the current tenant; without one (n8n, tests) as tenant 1, with its saved settings. */
function inTenant(fn) {
  if (tenant.inContext()) return fn();
  return tenants.run(tenant.DEFAULT_ID, fn);
}

/** Wrap a job so callers always get a JSON result and failures are recorded. */
function job(name, fn) {
  return async (...args) => {
    // Called by n8n's schedule while the engine's own scheduler runs: stand aside (no double posts).
    if (!tenant.inContext() && scheduler.SCHEDULED.has(name) && await scheduler.engineSchedulerActive()) {
      return { job: name, ok: true, skipped: 'the engine scheduler runs this job now' };
    }
    return runJob(name, fn, args);
  };
}

function runJob(name, fn, args) {
  return inTenant(async () => {
    const started = Date.now();
    try {
      const result = await fn(...args);
      return { job: name, ok: true, tenant: tenant.currentId(), ms: Date.now() - started, ...result };
    } catch (e) {
      await db.logEvent('job_error', { job: name, error: e.message });
      throw e; // let the caller mark the run as failed (n8n: Executions + error workflow)
    }
  });
}

/** The connect page and its finish step belong to the tenant the link was made for. */
function asLinkTenant(key, fn) {
  const id = require('./flows/connect').tenantOfKey(key);
  return tenants.run(id, fn).catch((e) => {
    if (/Unknown tenant/.test(e.message)) return { status: 403, ok: false, html: 'This link is not valid.', message: 'This link is not valid.' };
    throw e;
  });
}

function parseBody(input) {
  if (typeof input !== 'string') return input || {};
  try {
    return JSON.parse(input || '{}');
  } catch {
    return {};
  }
}

module.exports = {
  planContent: job('planContent', (opts) => content.planContent(opts)),
  // The 5-minute publisher tick also sends the morning briefing once a day.
  publishDue: job('publishDue', async () => {
    const r = await publish.publishDue();
    try {
      Object.assign(r, await require('./flows/ownerui').maybeSendBriefing());
    } catch (e) {
      await db.logEvent('briefing_failed', { error: e.message });
    }
    return r;
  }),
  refreshMetrics: job('refreshMetrics', () => publish.refreshMetrics()),
  proposeCampaign: job('proposeCampaign', (opts) => ads.proposeCampaign(opts)),
  guardAds: job('guardAds', () => ads.guardAds()),
  checkAds: job('checkAds', () => ads.checkAds()),
  dailyReport: job('dailyReport', () => report()),
  handleWhatsApp: job('handleWhatsApp', (input) => inbox.handleWebhook(input)),
  verifyWhatsApp: (query) => inbox.verifyWebhook(query || {}),
  /** "Connect WhatsApp" page (GET) and its finish step (POST). */
  connectPage: (query) => asLinkTenant((query || {}).k, () => require('./flows/connect').connectPage(query || {})),
  finishConnect: (input) => {
    const body = parseBody(input);
    return asLinkTenant(body.k, job('finishConnect', () => require('./flows/connect').finishConnect(body)));
  },
  /** Used by the error workflow: tell the owner a job failed. */
  alertOwner: job('alertOwner', async (message) => {
    const wa = require('./whatsapp');
    const text = String(message).slice(0, 900);
    // The same problem repeats every run (e.g. every 5 min): alert at most once an hour per message.
    const last = await db.getState('last_alert');
    if (last && last.text === text && Date.now() - new Date(last.at).getTime() < 3600e3) return { result: 'throttled' };
    await db.setState('last_alert', { text, at: new Date().toISOString() });
    return { result: await wa.sendToOwner(wa.text(`⚠️ GrowthPilot problem: ${text}\n\n(Same alert is muted for 1 hour.)`)) };
  }),
  healthCheck: job('healthCheck', async () => {
    const p = loadProfile();
    const c = cfg();
    await db.ensureSchema();
    return {
      tenant: tenant.currentId(),
      business: p.name,
      dryRun: c.dryRun,
      configured: {
        claude: Boolean(c.anthropicApiKey),
        facebookPage: Boolean(c.pageId),
        instagram: Boolean(c.igUserId),
        adAccount: Boolean(c.adAccountId),
        whatsapp: Boolean(c.waPhoneNumberId && c.ownerWa),
        wakeupTemplate: Boolean(c.waWakeupTemplate),
        photos: p.photo_library.length,
        pixel: Boolean(c.pixelId),
        mediaService: await fetch(`${c.mediaServiceUrl}/health`, { timeoutMs: 5000 }).then((r) => r.ok).catch(() => false),
      },
      premium: { tier: p.creative.tier, ...require('./genai').available(p), monthlyCapUsd: p.creative.ai_monthly_cap_usd },
    };
  }),
  tenants,
  _internal: { content, publish, ads, inbox, db },
};

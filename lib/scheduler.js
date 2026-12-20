'use strict';
// The engine's own scheduler, replacing n8n's schedule triggers. Every minute it works out,
// for every active tenant, which jobs are due in that tenant's time zone, and runs them.
//
// - One scheduler at a time: it holds a database lock, so a second engine instance waits.
// - A tenant's jobs run one after another; several tenants run side by side (GP_TENANT_CONCURRENCY).
// - A job that is still running is not started again on top of itself.
// - A failed job is logged for that tenant and its owner gets a WhatsApp alert (as n8n's error workflow did).
// - While it runs it writes a heartbeat; n8n's scheduled jobs then skip themselves, so
//   switching from n8n can never post twice (see index.js).
const cron = require('./cron');
const db = require('./db');
const tenants = require('./tenants');
const { loadProfile, env } = require('./config');

/** Same schedules as the n8n workflows, now per tenant time zone. */
const JOBS = [
  { name: 'planContent', cron: '0 7,18 * * *' },
  { name: 'publishDue', cron: '*/5 * * * *' },
  { name: 'refreshMetrics', cron: '40 */6 * * *' },
  { name: 'proposeCampaign', cron: '0 10 * * 1' },
  { name: 'guardAds', cron: '15 * * * *' },
  { name: 'dailyReport', cron: '0 21 * * *' },
];
const SCHEDULED = new Set(JOBS.map((j) => j.name));
const parsed = JOBS.map((j) => ({ ...j, spec: cron.parse(j.cron) }));

const HEARTBEAT_KEY = 'scheduler_heartbeat';
const HEARTBEAT_FRESH_MS = 3 * 60e3;

/** Which jobs are due at `now` for each active tenant: [{ tenantId, jobs: [name] }]. */
async function dueJobs(now = new Date()) {
  const out = [];
  for (const t of await tenants.list({ status: 'active' })) {
    let tz;
    try {
      tz = await tenants.run(t.id, () => loadProfile().timezone);
    } catch {
      continue; // no business profile yet: nothing to schedule
    }
    const jobs = parsed.filter((j) => cron.matches(j.spec, now, tz)).map((j) => j.name);
    if (jobs.length) out.push({ tenantId: t.id, timezone: tz, jobs });
  }
  return out;
}

const running = new Set();
const inFlight = new Set();

async function runJob(gp, tenantId, name, log) {
  const key = `${tenantId}:${name}`;
  if (running.has(key)) {
    log({ tenant: tenantId, job: name, skipped: 'still running' });
    return;
  }
  running.add(key);
  try {
    const r = await tenants.run(tenantId, () => gp[name]());
    log({ tenant: tenantId, job: name, ok: true, ms: r?.ms });
  } catch (e) {
    log({ tenant: tenantId, job: name, ok: false, error: e.message });
    await tenants.run(tenantId, () => gp.alertOwner(`${name} failed: ${e.message}`)).catch(() => {});
  } finally {
    running.delete(key);
  }
}

/** Run everything due at `now`. mode 'dry' only reports what would run. */
async function tick(now = new Date(), { gp = require('./index'), mode = 'on', concurrency, log = defaultLog } = {}) {
  const due = await dueJobs(now);
  if (mode === 'dry') {
    for (const d of due) log({ tenant: d.tenantId, would_run: d.jobs, timezone: d.timezone });
    return due;
  }
  const limit = Math.max(1, Number(concurrency || env('GP_TENANT_CONCURRENCY', '3')));
  const queue = [...due];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const d = queue.shift();
      for (const name of d.jobs) await runJob(gp, d.tenantId, name, log);
    }
  });
  const all = Promise.all(workers);
  inFlight.add(all);
  try {
    await all;
  } finally {
    inFlight.delete(all);
  }
  return due;
}

function defaultLog(entry) {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}

async function heartbeat(mode) {
  await db.adminQuery(
    `INSERT INTO gp_runtime(key, value, updated_at) VALUES($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
    [HEARTBEAT_KEY, JSON.stringify({ mode, pid: process.pid })],
  );
}

/** Is the engine's scheduler running for real (so n8n's schedules must stand aside)? */
async function engineSchedulerActive() {
  const r = await db.adminQuery('SELECT value, updated_at FROM gp_runtime WHERE key=$1', [HEARTBEAT_KEY]).catch(() => []);
  const row = r[0];
  return Boolean(row && row.value?.mode === 'on' && Date.now() - new Date(row.updated_at).getTime() < HEARTBEAT_FRESH_MS);
}

/**
 * Start ticking at the top of every minute. Returns stop(), which resolves when jobs that
 * are running have finished.
 */
function start({ mode = env('GP_SCHEDULER', 'on'), log = defaultLog } = {}) {
  let stopped = false;
  let timer = null;
  let release = null;

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(loop, 60000 - (Date.now() % 60000) + 50);
  };
  const loop = async () => {
    if (stopped) return;
    const now = new Date(Math.floor(Date.now() / 60000) * 60000);
    try {
      if (!release) {
        release = await db.tryLock('scheduler');
        if (!release) {
          log({ scheduler: 'waiting', reason: 'another scheduler is running' });
          return schedule();
        }
        log({ scheduler: 'started', mode });
      }
      await heartbeat(mode);
      tick(now, { mode, log }).catch((e) => log({ scheduler: 'tick_failed', error: e.message }));
    } catch (e) {
      log({ scheduler: 'error', error: e.message });
    }
    schedule();
  };
  schedule();

  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    await Promise.allSettled([...inFlight]);
    if (release) await release();
  };
}

module.exports = { JOBS, SCHEDULED, dueJobs, tick, start, engineSchedulerActive, heartbeat };

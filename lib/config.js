'use strict';
// Configuration.
// n8n's Code-node runner hides the container's environment variables from
// modules, so settings come from an env file mounted into the container
// (default /data/growthpilot.env). Real environment variables, when visible
// (tests, CLI use), take priority over the file.
const fs = require('fs');

const ENV_FILE = process.env.GP_ENV_FILE || '/data/growthpilot.env';
const PROFILE_FILE_DEFAULT = '/data/business.json';

let fileEnvCache = null;
let fileEnvMtime = 0;

function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    } else {
      v = v.replace(/\s+#.*$/, '');
    }
    out[m[1]] = v;
  }
  return out;
}

function fileEnv() {
  try {
    const st = fs.statSync(ENV_FILE);
    if (!fileEnvCache || st.mtimeMs !== fileEnvMtime) {
      fileEnvCache = parseEnvFile(fs.readFileSync(ENV_FILE, 'utf8'));
      fileEnvMtime = st.mtimeMs;
    }
  } catch {
    fileEnvCache = fileEnvCache || {};
  }
  return fileEnvCache;
}

function env(name, def) {
  const v = process.env[name] !== undefined && process.env[name] !== '' ? process.env[name] : fileEnv()[name];
  return v === undefined || v === '' ? def : v;
}

const digits = (s) => String(s || '').replace(/\D/g, '');

function cfg() {
  return {
    dryRun: env('DRY_RUN', 'true') !== 'false',
    databaseUrl: env('DATABASE_URL', 'postgres://growthpilot:growthpilot@postgres:5432/growthpilot'),

    anthropicApiKey: env('ANTHROPIC_API_KEY'),
    anthropicBaseUrl: env('ANTHROPIC_BASE_URL'),
    claudeModel: env('CLAUDE_MODEL', 'claude-opus-5-5'),
    claudeEffort: env('CLAUDE_EFFORT', 'medium'),
    claudeFallbacks: env('CLAUDE_FALLBACKS', 'default'),

    graphBase: env('META_GRAPH_BASE_URL', 'https://graph.facebook.com').replace(/\/$/, ''),
    graphVersion: env('META_GRAPH_VERSION', 'v23.0'),
    metaToken: env('META_ACCESS_TOKEN'),
    metaAppSecret: env('META_APP_SECRET'),
    pageId: env('FB_PAGE_ID'),
    pageToken: env('FB_PAGE_ACCESS_TOKEN'),
    igUserId: env('IG_USER_ID'),
    adAccountId: String(env('META_AD_ACCOUNT_ID', '')).replace(/^act_/, ''),

    waPhoneNumberId: env('WA_PHONE_NUMBER_ID'),
    waToken: env('WA_ACCESS_TOKEN', env('META_ACCESS_TOKEN')),
    waVerifyToken: env('WA_VERIFY_TOKEN'),
    waBusinessNumber: digits(env('WA_BUSINESS_NUMBER')),
    ownerWa: digits(env('OWNER_WHATSAPP')),
    waWakeupTemplate: env('WA_WAKEUP_TEMPLATE', ''),
    waTemplateLang: env('WA_TEMPLATE_LANG', 'en'),

    trendsUrl: env('TRENDS_RSS_URL', 'https://trends.google.com/trending/rss'),
    imageApiUrl: env('IMAGE_API_URL', ''),
    imageApiKey: env('IMAGE_API_KEY', ''),

    profilePath: env('BUSINESS_PROFILE_PATH', PROFILE_FILE_DEFAULT),
  };
}

const PROFILE_DEFAULTS = {
  timezone: 'Asia/Kolkata',
  posting_times: ['12:30', '19:00'],
  languages: ['English'],
  tone: 'friendly and professional',
  offers: [],
  faq: [],
  hashtags: [],
  banned_topics: ['politics', 'religion', 'tragedies or disasters', 'competitor names'],
  photo_library: [],
  auto_approve_posts: false,
  lead_autoreply: true,
  ads: {
    enabled: false,
    currency: 'INR',
    max_daily_budget: 500,
    monthly_cap: 10000,
    max_cost_per_lead: 100,
    min_days: 3,
    max_days: 7,
    age_min: 18,
    age_max: 65,
    special_ad_categories: [],
  },
};

function loadProfile() {
  const p = cfg().profilePath;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read business profile at ${p}: ${e.message}`);
  }
  const prof = { ...PROFILE_DEFAULTS, ...raw, ads: { ...PROFILE_DEFAULTS.ads, ...(raw.ads || {}) } };
  prof.photo_library = (prof.photo_library || []).map((x) => (typeof x === 'string' ? { url: x, description: '' } : x));
  if (!prof.name) throw new Error('Business profile needs a "name"');
  return prof;
}

module.exports = { cfg, env, loadProfile, parseEnvFile, digits };

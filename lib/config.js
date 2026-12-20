'use strict';
// Configuration.
// n8n's Code-node runner hides the container's environment variables from
// modules, so settings come from an env file mounted into the container
// (default /data/growthpilot.env). Real environment variables, when visible
// (tests, CLI use), take priority over the file.
const fs = require('fs');
const tenant = require('./tenant');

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

// Settings a tenant can set for itself (stored in gp_tenants.settings). Everything else
// (API keys, app secret, database, URLs) belongs to the platform and comes from .env.
const TENANT_SETTINGS = ['pageId', 'igUserId', 'adAccountId', 'pixelId', 'waPhoneNumberId', 'waBusinessNumber',
  'ownerWa', 'waWakeupTemplate', 'waTemplateLang', 'dryRun', 'holidayIcsUrl'];
// Tokens a tenant gets when it connects its accounts (stored encrypted in gp_tenant_secrets).
const TENANT_SECRETS = ['metaToken', 'pageToken', 'waToken'];

function normalize(key, value) {
  if (key === 'ownerWa' || key === 'waBusinessNumber') return digits(value);
  if (key === 'adAccountId') return String(value).replace(/^act_/, '');
  if (key === 'dryRun') return value !== false && value !== 'false';
  return value;
}

/** Settings for the current tenant: the platform's .env, with the tenant's own settings on top. */
function cfg() {
  const base = baseCfg();
  const t = tenant.current();
  for (const key of TENANT_SETTINGS) {
    const v = t.settings?.[key];
    if (v !== undefined && v !== null && v !== '') base[key] = normalize(key, v);
  }
  for (const key of TENANT_SECRETS) {
    const v = t.secrets?.[key];
    if (v) base[key] = v;
  }
  if (t.secrets?.metaToken && !t.secrets?.waToken) base.waToken = t.secrets.metaToken;
  base.tenantId = t.id;
  return base;
}

function baseCfg() {
  return {
    dryRun: env('DRY_RUN', 'true') !== 'false',
    databaseUrl: env('DATABASE_URL', 'postgres://growthpilot:growthpilot@postgres:5432/growthpilot'),

    anthropicApiKey: env('ANTHROPIC_API_KEY'),
    anthropicBaseUrl: env('ANTHROPIC_BASE_URL'),
    claudeModel: env('CLAUDE_MODEL', 'claude-opus-5-5'),
    claudeEffort: env('CLAUDE_EFFORT', 'medium'),
    claudeFallbacks: env('CLAUDE_FALLBACKS', 'default'),

    graphBase: env('META_GRAPH_BASE_URL', 'https://graph.facebook.com').replace(/\/$/, ''),
    graphVersion: env('META_GRAPH_VERSION', 'v27.0'),
    pixelId: env('META_PIXEL_ID', ''),
    metaToken: env('META_ACCESS_TOKEN'),
    metaAppSecret: env('META_APP_SECRET'),
    metaAppId: env('META_APP_ID', ''),
    waSignupConfigId: env('WA_SIGNUP_CONFIG_ID', ''),
    publicUrl: String(env('PUBLIC_URL', '')).replace(/\/*$/, '/'),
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
    holidayIcsUrl: env('HOLIDAY_ICS_URL', ''),
    // Premium creative (AI video, photo enhancement, voiceover)
    geminiApiKey: env('GEMINI_API_KEY', ''),
    geminiBaseUrl: env('GEMINI_BASE_URL', 'https://generativelanguage.googleapis.com').replace(/\/$/, ''),
    veoModel: env('VEO_MODEL', 'veo-3.1-generate-preview'),
    veoUsdPerSecond: Number(env('VEO_USD_PER_SECOND', '0.40')),
    veoPollMs: Number(env('VEO_POLL_MS', '10000')),
    geminiImageModel: env('GEMINI_IMAGE_MODEL', 'gemini-3-pro-image'),
    imageUsdEach: Number(env('GEMINI_IMAGE_USD', '0.14')),
    elevenApiKey: env('ELEVENLABS_API_KEY', ''),
    elevenBaseUrl: env('ELEVENLABS_BASE_URL', 'https://api.elevenlabs.io').replace(/\/$/, ''),
    elevenVoiceId: env('ELEVENLABS_VOICE_ID', ''),
    elevenModel: env('ELEVENLABS_MODEL', 'eleven_multilingual_v2'),
    elevenUsdPer1k: Number(env('ELEVENLABS_USD_PER_1K_CHARS', '0.20')),
    mediaServiceUrl: env('MEDIA_SERVICE_URL', 'http://media:4100').replace(/\/$/, ''),
    claudeVision: env('CLAUDE_VISION', 'true') !== 'false',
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
  auto_posting_times: false,
  lead_autoreply: true,
  // Posts per week by format; adjusted automatically by what performs best.
  content_mix: { reel: 3, carousel: 2, image: 2 },
  brand: {},
  events: [],
  // Premium creative: AI video from your photos (Veo), photo enhancement (Gemini), voiceover (ElevenLabs).
  creative: {
    tier: 'premium',             // premium | standard (templates only, no AI generation cost)
    ai_monthly_cap_usd: 80,      // hard stop for AI generation spend; falls back to templates
    ai_clips_per_reel: 3,        // AI video clips per reel (rest use your photos with motion)
    enhance_photos: true,        // studio-style retouch of your photos (once per photo)
    voiceover: true,
    voiceover_language: 'English',
    voice_id: '',                // ElevenLabs voice id; empty = ELEVENLABS_VOICE_ID
  },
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
    default_type: 'leads',        // boost | leads | sales
    lead_mode: 'whatsapp',        // whatsapp (chat) | form (instant form)
    max_cost_per_sale: 500,
    target_roas: 3,               // revenue / spend that counts as a winner
    advantage_audience: false,    // let Meta widen the audience
    scale_step: 0.2,              // budget increase proposed for winners
  },
};

/** The current tenant's business profile: from the database, or business.json for tenant 1. */
function loadProfile() {
  const t = tenant.current();
  if (t.profile && typeof t.profile === 'object') return normalizeProfile(t.profile);
  // business.json is tenant 1's. Another tenant must never post with it.
  if (t.id !== tenant.DEFAULT_ID) throw new Error(`Business ${t.id} has no business profile yet`);
  const p = cfg().profilePath;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read business profile at ${p}: ${e.message}`);
  }
  return normalizeProfile(raw);
}

function normalizeProfile(raw) {
  const prof = {
    ...PROFILE_DEFAULTS, ...raw,
    ads: { ...PROFILE_DEFAULTS.ads, ...(raw.ads || {}) },
    content_mix: { ...PROFILE_DEFAULTS.content_mix, ...(raw.content_mix || {}) },
    creative: { ...PROFILE_DEFAULTS.creative, ...(raw.creative || {}) },
    brand: { ...(raw.brand || {}) },
  };
  prof.photo_library = (prof.photo_library || []).map((x) => (typeof x === 'string' ? { url: x, description: '' } : x))
    .map((x) => ({ ...x, kind: x.kind || (/\.(mp4|mov|m4v|3gp)(\?|$)/i.test(x.url) ? 'video' : 'image') }));
  if (!prof.name) throw new Error('Business profile needs a "name"');
  return prof;
}

module.exports = { cfg, env, loadProfile, normalizeProfile, parseEnvFile, digits, TENANT_SETTINGS, TENANT_SECRETS };

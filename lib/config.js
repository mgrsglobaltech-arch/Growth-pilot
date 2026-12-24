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
    waBusinessAccountId: String(env('WA_BUSINESS_ACCOUNT_ID', '')).replace(/\D/g, ''),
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
    // Rough cost estimates for the monthly AI cap (check your ElevenLabs plan and adjust).
    elevenSttUsdPerMin: Number(env('ELEVENLABS_STT_USD_PER_MIN', '0.007')),
    elevenSfxUsdEach: Number(env('ELEVENLABS_SFX_USD_EACH', '0.05')),
    elevenMusicUsdEach: Number(env('ELEVENLABS_MUSIC_USD_EACH', '0.80')),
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
  voice_messages: true,          // understand WhatsApp voice notes (yours and customers') with ElevenLabs speech-to-text
  // Voice replies to customers in your cloned voice (creative.voice_id). Off until you turn it on:
  // only use a person's voice with their written consent. The first voice reply to each customer
  // is preceded by voice_reply_disclosure, so they know it is an AI voice.
  voice_replies: false,
  voice_reply_when: 'voice',     // 'voice' = only when the customer sent a voice note; 'always' = every AI reply
  voice_reply_disclosure: '🎙️ Quick note: our voice replies are made by an AI assistant using our founder\'s voice, with the founder\'s consent.',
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
    voice_style: 'natural',      // natural | energetic: energetic = expressive delivery, tight pauses, faster pace
    voice_tempo: 1.0,            // pace of the voiceover (1.0 = as spoken, 1.12 = 12% faster, pitch unchanged)
    captions: true,              // word-by-word captions synced to the voiceover (needs the voiceover)
    caption_style: 'kinetic',    // kinetic = small lead-in line + giant animated keyword; simple = one line
    caption_mode: 'smart',       // smart = full captions on photo/video scenes, only new keywords on designed scenes; full = always
    reel_effects: true,          // zoom punches on keywords, black-and-white / white flashes, dark end card with your handle
    zoom_punch: 0.025,           // how far the picture moves in on keywords (0.025 = 2.5%, subtle); 0 = no zoom
    reel_min_seconds: 30,        // length of reels with a voiceover (the script is written to fit)
    reel_max_seconds: 70,
    sound_effects: true,         // whoosh on cuts, ring on calls, pop on messages (made once with ElevenLabs)
    ai_music: true,              // if the music library is empty, make one background track with ElevenLabs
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

function loadProfile() {
  const p = cfg().profilePath;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read business profile at ${p}: ${e.message}`);
  }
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

module.exports = { cfg, env, loadProfile, parseEnvFile, digits };

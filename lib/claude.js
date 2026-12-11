'use strict';
// Claude calls with structured (JSON-schema) outputs.
const { fetch, sdkFetch } = require('./http');
const Anthropic = require('@anthropic-ai/sdk');
const { cfg } = require('./config');

let client = null;
let clientKey = '';

function getClient() {
  const c = cfg();
  const key = `${c.anthropicApiKey}|${c.anthropicBaseUrl || ''}`;
  if (!client || key !== clientKey) {
    if (!c.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is not set in growthpilot.env');
    // sdkFetch: see http.js (the global fetch can crash n8n's task runner).
    client = new Anthropic({ apiKey: c.anthropicApiKey, fetch: sdkFetch, ...(c.anthropicBaseUrl ? { baseURL: c.anthropicBaseUrl } : {}) });
    clientKey = key;
  }
  return client;
}

/** Strict object schema helper: every property required, no extras. */
function obj(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** Download an image and turn it into a base64 image block (null if unusable). */
async function imageBlock(url) {
  try {
    const res = await fetch(url, { timeoutMs: 20000 });
    if (!res.ok) return null;
    let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type === 'image/jpg') type = 'image/jpeg';
    const buf = Buffer.from(await res.arrayBuffer());
    if (!IMAGE_TYPES.includes(type) || buf.length > 4.5 * 1024 * 1024) return null;
    return { type: 'image', source: { type: 'base64', media_type: type, data: buf.toString('base64') } };
  } catch {
    return null;
  }
}

/**
 * Build user content: optional labelled images followed by the prompt text.
 * images: [{label, url}] - images that cannot be fetched are listed as unavailable.
 */
async function buildContent(prompt, images) {
  if (!images || !images.length || !cfg().claudeVision) return prompt;
  const blocks = [];
  const missing = [];
  const fetched = await Promise.all(images.map((im) => imageBlock(im.url)));
  images.forEach((im, i) => {
    if (fetched[i]) blocks.push({ type: 'text', text: im.label }, fetched[i]);
    else missing.push(im.label);
  });
  if (!blocks.length) return prompt;
  const note = missing.length ? `\n\n(Could not load: ${missing.join(', ')})` : '';
  return [...blocks, { type: 'text', text: prompt + note }];
}

/**
 * Ask Claude for JSON matching `schema`. Returns the parsed object.
 * `images` ([{label, url}]) lets Claude look at photos (vision).
 */
async function askJSON({ system, prompt, schema, images = null, maxTokens = 16000 }) {
  const c = cfg();
  const params = {
    model: c.claudeModel,
    max_tokens: maxTokens,
    output_config: { effort: c.claudeEffort, format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content: await buildContent(prompt, images) }],
  };
  let res;
  if (c.claudeFallbacks && c.claudeFallbacks !== 'off') {
    // Server-side fallback: if a safety classifier declines, the API retries on a fallback model.
    res = await getClient().beta.messages.create({
      ...params,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: c.claudeFallbacks === 'default' ? 'default' : [{ model: c.claudeFallbacks }],
    });
  } else {
    res = await getClient().messages.create(params);
  }
  if (res.stop_reason === 'refusal') {
    throw new Error(`Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`);
  }
  if (res.stop_reason === 'max_tokens') throw new Error('Claude response was cut off (max_tokens)');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Claude returned invalid JSON: ${text.slice(0, 200)}`);
  }
}

module.exports = { askJSON, obj, imageBlock };

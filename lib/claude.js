'use strict';
// Claude calls with structured (JSON-schema) outputs.
const Anthropic = require('@anthropic-ai/sdk');
const { cfg } = require('./config');

let client = null;
let clientKey = '';

function getClient() {
  const c = cfg();
  const key = `${c.anthropicApiKey}|${c.anthropicBaseUrl || ''}`;
  if (!client || key !== clientKey) {
    if (!c.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY is not set in growthpilot.env');
    client = new Anthropic({ apiKey: c.anthropicApiKey, ...(c.anthropicBaseUrl ? { baseURL: c.anthropicBaseUrl } : {}) });
    clientKey = key;
  }
  return client;
}

/** Strict object schema helper: every property required, no extras. */
function obj(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/**
 * Ask Claude for JSON matching `schema`. Returns the parsed object.
 */
async function askJSON({ system, prompt, schema, maxTokens = 16000 }) {
  const c = cfg();
  const params = {
    model: c.claudeModel,
    max_tokens: maxTokens,
    output_config: { effort: c.claudeEffort, format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content: prompt }],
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

module.exports = { askJSON, obj };

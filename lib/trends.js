'use strict';
// Trend signals: Google Trends daily "trending now" RSS for the business's country.
const { fetch } = require('./http');
const { cfg } = require('./config');

const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .trim();

function parseTrendsRss(xml, limit = 20) {
  return [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit).map((m) => {
    const item = m[1];
    const tag = (name) => decode((new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item) || [])[1]);
    return { topic: tag('title'), traffic: tag('ht:approx_traffic'), headline: tag('ht:news_item_title') };
  }).filter((t) => t.topic);
}

async function googleTrends(country) {
  const url = `${cfg().trendsUrl}?geo=${encodeURIComponent(country || 'IN')}`;
  const res = await fetch(url, { timeoutMs: 15000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GrowthPilot/0.1)' } });
  if (!res.ok) throw new Error(`Google Trends HTTP ${res.status}`);
  return parseTrendsRss(await res.text());
}

/** Never throws: trends are a bonus signal, content planning works without them. */
async function getTrends(profile) {
  try {
    return await googleTrends(profile.country);
  } catch (e) {
    return [];
  }
}

module.exports = { getTrends, parseTrendsRss };

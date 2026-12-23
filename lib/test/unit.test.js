'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { zonedToUtc, nextSlots } = require('../time');
const { clampBudget } = require('../flows/ads');
const { parseBudget } = require('../flows/inbox');
const { parseTrendsRss } = require('../trends');
const { parseEnvFile } = require('../config');

test('IST wall clock converts to UTC', () => {
  assert.equal(zonedToUtc('2026-12-11', '19:00', 'Asia/Kolkata').toISOString(), '2026-12-11T13:30:00.000Z');
});

test('DST zone handled (New York, summer vs winter)', () => {
  assert.equal(zonedToUtc('2026-07-01', '09:00', 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z');
  assert.equal(zonedToUtc('2026-12-01', '09:00', 'America/New_York').toISOString(), '2026-12-01T14:00:00.000Z');
});

test('next slots skip times that are too soon', () => {
  const now = new Date('2026-12-11T07:30:00Z'); // 13:00 IST
  const s = nextSlots(['12:30', '19:00'], 'Asia/Kolkata', 3, 30, now).map((d) => d.toISOString());
  assert.deepEqual(s, ['2026-12-11T13:30:00.000Z', '2026-12-12T07:00:00.000Z', '2026-12-12T13:30:00.000Z']);
});

test('budget clamp respects daily max, day range and remaining monthly budget', () => {
  const ads = { max_daily_budget: 1000, min_days: 3, max_days: 7 };
  assert.deepEqual(clampBudget({ daily: 5000, days: 30 }, ads, 100000), { daily: 1000, days: 7 });
  assert.deepEqual(clampBudget({ daily: 1000, days: 7 }, ads, 4000), { daily: 1000, days: 4 });
  assert.deepEqual(clampBudget({ daily: 1000, days: 7 }, ads, 2400), { daily: 800, days: 3 });
});

test('budget replies are parsed', () => {
  assert.deepEqual(parseBudget('300'), { daily: 300, days: null });
  assert.deepEqual(parseBudget('Rs 1,500 for 4 days'), { daily: 1500, days: 4 });
  assert.equal(parseBudget('hmm'), null);
});

test('trends RSS parsing', () => {
  const t = parseTrendsRss('<rss><item><title><![CDATA[IPL &amp; final]]></title><ht:approx_traffic>2M+</ht:approx_traffic></item></rss>');
  assert.deepEqual(t, [{ topic: 'IPL & final', traffic: '2M+', headline: '' }]);
});

test('env file parsing', () => {
  assert.deepEqual(parseEnvFile('# c\nA=1\nB="x y"\nC=z # note\nexport D=4'), { A: '1', B: 'x y', C: 'z', D: '4' });
});

test('WhatsApp voice notes are parsed as audio media to transcribe', () => {
  const { parseWebhook } = require('../whatsapp');
  const [m] = parseWebhook({ entry: [{ changes: [{ value: { messages: [{ id: 'w1', from: '919000000000', type: 'audio', audio: { id: 'A1', mime_type: 'audio/ogg; codecs=opus', voice: true } }] } }] }] });
  assert.equal(m.media.kind, 'audio');
  assert.equal(m.media.id, 'A1');
  assert.equal(m.media.voice, true);
  assert.equal(m.text, '[sent a voice message]');
});

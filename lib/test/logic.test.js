'use strict';
// Unit tests for the pure decision logic (no network, no database).
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GP_ENV_FILE = '/nonexistent.env';
process.env.FB_PAGE_ID = 'page1';
process.env.IG_USER_ID = 'ig1';
const creative = require('../creative');
const genai = require('../genai');
const planning = require('../planning');
const adsapi = require('../adsapi');
const { shouldScale, unitEconomics } = require('../flows/ads');
const wa = require('../whatsapp');

const baseProfile = (over = {}) => ({
  country: 'IN', location: { lat: 17.4, lng: 78.4, radius_km: 8 },
  ads: { age_min: 21, age_max: 55, special_ad_categories: [], advantage_audience: false, ...over.ads }, ...over,
});

test('spec normalization enforces formats and limits', () => {
  const s = creative.normalizeSpec({ format: 'carousel', slides: [{ template: 'bogus', headline: 'x'.repeat(300), asset: 0 }], scenes: [] });
  assert.equal(s.format, 'image', 'a 1-slide carousel becomes an image');
  assert.equal(s.slides[0].template, 'photo_caption');
  assert.equal(s.slides[0].headline.length, 90);
  const r = creative.normalizeSpec({ format: 'reel', slides: [], scenes: [{ text: 'a', asset: 0, seconds: 20 }] });
  assert.equal(r.format, 'image', 'a 1-scene reel falls back');
  const ok = creative.normalizeSpec({ format: 'reel', slides: [{ template: 'cover' }], scenes: [{ text: 'a', asset: 0, seconds: 20 }, { text: 'b', asset: 9, seconds: 0.1 }] });
  assert.equal(ok.format, 'reel');
  assert.deepEqual(ok.slides, []);
  assert.deepEqual(ok.scenes.map((x) => x.seconds), [4.5, 1.5]);
  const many = creative.normalizeSpec({ format: 'carousel', slides: Array.from({ length: 14 }, () => ({ template: 'list' })), scenes: [] });
  assert.equal(many.slides.length, 10, 'Instagram allows 10 carousel items');
});

test('render jobs map library photos/videos and number list slides', () => {
  const lib = [{ url: 'p0.jpg', kind: 'image' }, { url: 'v1.mp4', kind: 'video' }];
  const car = creative.buildRenderJob(creative.normalizeSpec({
    format: 'carousel', scenes: [],
    slides: [{ template: 'cover', asset: 0 }, { template: 'list', asset: -1 }, { template: 'list', asset: 1 }, { template: 'cta', asset: -1 }],
  }), lib);
  assert.equal(car.kind, 'images');
  assert.equal(car.slides[0].photo_url, 'p0.jpg');
  assert.equal(car.slides[2].photo_url, undefined, 'a video cannot be a slide photo');
  assert.deepEqual(car.slides.filter((x) => x.template === 'list').map((x) => [x.data.index, x.data.total]), [[1, 2], [2, 2]]);
  const reel = creative.buildRenderJob(creative.normalizeSpec({
    format: 'reel', slides: [], scenes: [{ text: 'a', asset: 1, seconds: 3 }, { text: 'b', asset: 0, seconds: 3 }, { text: 'c', asset: -1, seconds: 3 }],
  }), lib, 'ai.jpg');
  assert.equal(reel.scenes[0].video_url, 'v1.mp4');
  assert.equal(reel.scenes[1].photo_url, 'p0.jpg');
  assert.equal(reel.scenes[2].photo_url, 'ai.jpg', 'generated image fills gaps when configured');
  const img = creative.buildRenderJob(creative.normalizeSpec({ format: 'image', slides: [{ template: 'tip', asset: -1 }], scenes: [] }), lib, 'ai.jpg');
  assert.equal(img.slides[0].photo_url, undefined, 'text templates never get an AI photo');
});

test('premium: AI clips, retouched photos and voiceover go into the render job', () => {
  const lib = [{ url: 'p0.jpg', kind: 'image' }, { url: 'p1.jpg', kind: 'image' }];
  const spec = creative.normalizeSpec({
    format: 'reel', slides: [], voiceover: 'Hungry? Order now.',
    scenes: [{ text: 'a', asset: 0, seconds: 3, motion: 'steam rising' }, { text: 'b', asset: 1, seconds: 3 }, { text: 'c', asset: -1, seconds: 3 }],
  });
  assert.equal(spec.scenes[0].motion, 'steam rising');
  assert.equal(spec.voiceover, 'Hungry? Order now.');
  assert.equal(creative.normalizeSpec({ format: 'image', voiceover: 'x', slides: [{}] }).voiceover, '', 'voiceover is for reels only');
  const job = creative.buildRenderJob(spec, lib, null, { sceneClips: { 0: 'clip.mp4' }, scenePhotos: { 0: 'e0.jpg', 1: 'e1.jpg' }, voiceoverUrl: 'vo.mp3' });
  assert.equal(job.scenes[0].video_url, 'clip.mp4');
  assert.equal(job.scenes[0].keep_audio, true, "the AI clip's own sound is kept under the voiceover");
  assert.equal(job.scenes[1].photo_url, 'e1.jpg', 'retouched photo replaces the original');
  assert.equal(job.voiceover_url, 'vo.mp3');
  const car = creative.buildRenderJob(creative.normalizeSpec({ format: 'carousel', slides: [{ template: 'cover', asset: 0 }, { template: 'cta', asset: -1 }] }), lib, null, { slidePhotos: { 0: 'e0-45.jpg' } });
  assert.equal(car.slides[0].photo_url, 'e0-45.jpg');
  const prompt = creative.veoPrompt(spec.scenes[0], { description: 'chicken biryani' }, baseProfile());
  assert.match(prompt, /steam rising/);
  assert.match(prompt, /biryani/);
});

test('premium: Veo clip lengths, cost estimate and availability', () => {
  assert.deepEqual([1.5, 4, 4.5, 6, 8].map(genai.veoSeconds), [4, 4, 4, 6, 8]);
  const spec = creative.normalizeSpec({
    format: 'reel', slides: [], voiceover: 'x'.repeat(500),
    scenes: [1, 2, 3, 4].map((i) => ({ text: `s${i}`, asset: i, seconds: 3, motion: 'push-in' })),
  });
  const c = { veoUsdPerSecond: 0.4, elevenUsdPer1k: 0.2 };
  assert.equal(genai.estimate(spec, { video: true, voice: true }, c, 3), 4.9, '3 clips x 4 s x $0.40 + 500 chars voice');
  assert.equal(genai.estimate(spec, { video: false, voice: false }, c, 3), 0);
  const off = genai.available({ creative: { tier: 'standard' } });
  assert.deepEqual(off, { video: false, image: false, voice: false });
});

test('format mix follows weekly targets, avoids repeats and tilts to winners', () => {
  const mix = { reel: 3, carousel: 2, image: 2 };
  assert.deepEqual(planning.pickFormats({ mix, slots: 2, assets: 10 }), ['reel', 'carousel']);
  assert.deepEqual(planning.pickFormats({ mix, done: { reel: 3 }, slots: 2, assets: 10 }), ['carousel', 'image']);
  assert.deepEqual(planning.pickFormats({ mix, slots: 2, assets: 1 }), ['carousel', 'image'], 'few photos: fewer reels');
  assert.equal(planning.pickFormats({ mix, weights: { image: 1.6, reel: 0.6 }, slots: 1, assets: 10 })[0], 'image');
  const week = planning.pickFormats({ mix, slots: 7, assets: 10 });
  assert.deepEqual([...week].sort(), ['carousel', 'carousel', 'image', 'image', 'reel', 'reel', 'reel']);
  assert.ok(week.every((f, i) => f !== week[i - 1]), 'no format twice in a row');
});

test('holiday calendar (iCalendar) parsing', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261108\r\nSUMMARY:Diwali/Deepavali\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261225\r\nSUMMARY:Christmas\\, Day\r\n with fold\r\nEND:VEVENT\r\nEND:VCALENDAR';
  assert.deepEqual(planning.parseIcs(ics), [{ date: '2026-11-08', name: 'Diwali/Deepavali' }, { date: '2026-12-25', name: 'Christmas, Daywith fold' }]);
  assert.match(planning.holidayUrl({ country: 'India' }), /en\.indian%23holiday%40group\.v\.calendar\.google\.com/);
  assert.equal(planning.holidayUrl({ country: 'Atlantis' }), null);
});

test('best posting hours need enough data', () => {
  const rows = [[12, 9], [12, 7], [19, 12], [19, 10], [9, 2], [9, 3], [21, 1]].map(([hour, score]) => ({ hour, score }));
  assert.deepEqual(planning.bestHours(rows, 2), ['12:00', '19:00']);
  assert.equal(planning.bestHours(rows.slice(0, 4), 2), null);
});

test('targeting: normal, Advantage+ audience and special ad categories', () => {
  const t = adsapi.buildTargeting(baseProfile());
  assert.deepEqual([t.age_min, t.age_max, t.targeting_automation.advantage_audience], [21, 55, 0]);
  assert.equal(t.geo_locations.custom_locations[0].radius, 8);
  const adv = adsapi.buildTargeting(baseProfile({ ads: { advantage_audience: true, age_min: 30, age_max: 50 } }));
  assert.deepEqual([adv.age_min, adv.age_max, adv.targeting_automation.advantage_audience], [25, 65, 1]);
  const sp = adsapi.buildTargeting(baseProfile({ ads: { special_ad_categories: ['HOUSING'] } }));
  assert.equal(sp.age_min, undefined, 'no age targeting for special categories');
  assert.equal(sp.geo_locations.custom_locations[0].radius, 25, 'minimum radius for special categories');
  const country = adsapi.buildTargeting({ country: 'India', ads: { special_ad_categories: [] } });
  assert.deepEqual(country.geo_locations, { countries: ['IN'] });
});

test('campaign plans for BOOST / LEADS / SALES', () => {
  const common = { pageId: 'page1', waNumber: '919999' };
  const boost = adsapi.plan({ type: 'boost', ...common });
  assert.deepEqual([boost.objective, boost.optimization_goal, boost.destination_type], ['OUTCOME_ENGAGEMENT', 'POST_ENGAGEMENT', 'ON_POST']);
  const chats = adsapi.plan({ type: 'leads', ...common });
  assert.deepEqual([chats.objective, chats.optimization_goal, chats.destination_type], ['OUTCOME_ENGAGEMENT', 'CONVERSATIONS', 'WHATSAPP']);
  assert.equal(chats.promoted_object.whatsapp_phone_number, '919999');
  const form = adsapi.plan({ type: 'leads', leadMode: 'form', ...common });
  assert.deepEqual([form.objective, form.optimization_goal, form.destination_type], ['OUTCOME_LEADS', 'LEAD_GENERATION', 'ON_AD']);
  const pixel = adsapi.plan({ type: 'sales', pixelId: 'px1', website: 'https://shop.example', ...common });
  assert.deepEqual([pixel.objective, pixel.optimization_goal], ['OUTCOME_SALES', 'OFFSITE_CONVERSIONS']);
  assert.deepEqual(pixel.promoted_object, { pixel_id: 'px1', custom_event_type: 'PURCHASE' });
  assert.equal(pixel.cta.type, 'SHOP_NOW');
  const waSales = adsapi.plan({ type: 'sales', ...common });
  assert.deepEqual([waSales.objective, waSales.optimization_goal, waSales.destination_type], ['OUTCOME_SALES', 'CONVERSATIONS', 'WHATSAPP']);
});

test('boost creatives use the existing Facebook or Instagram post', () => {
  const p = adsapi.plan({ type: 'boost', pageId: 'page1' });
  assert.deepEqual(adsapi.buildCreatives({ type: 'boost', p, post: { fb_post_id: 'page1_9' }, name: 'n' })[0].object_story_id, 'page1_9');
  const ig = adsapi.buildCreatives({ type: 'boost', p, post: { ig_media_id: '178' }, name: 'n' })[0];
  assert.deepEqual([ig.object_id, ig.instagram_user_id, ig.source_instagram_media_id], ['page1', 'ig1', '178']);
  assert.throws(() => adsapi.buildCreatives({ type: 'boost', p, post: {}, name: 'n' }), /not been published/);
});

test('budgets in minor units per currency', () => {
  assert.equal(adsapi.minorUnits(300, 'INR'), 30000);
  assert.equal(adsapi.minorUnits(12.5, 'USD'), 1250);
  assert.equal(adsapi.minorUnits(5000, 'JPY'), 5000);
  assert.equal(adsapi.minorUnits(150000, 'IDR'), 150000);
});

test('losing ad variants are picked, the best is always kept', () => {
  const s = (ad_id, spend, results) => ({ ad_id, spend, results });
  assert.deepEqual(adsapi.pickLosers([s('a', 400, 10), s('b', 250, 2), s('c', 200, 0)], 100).sort(), ['b', 'c']);
  assert.deepEqual(adsapi.pickLosers([s('a', 90, 0), s('b', 90, 0)], 100), [], 'too early to judge');
  assert.deepEqual(adsapi.pickLosers([s('a', 400, 10)], 100), [], 'single ad is never paused here');
  assert.deepEqual(adsapi.pickLosers([s('a', 400, 0), s('b', 400, 0)], 100), ['b'], 'keeps one running even if all are bad');
});

test('scale only proven winners', () => {
  const ads = { max_daily_budget: 1000, max_cost_per_lead: 100, max_cost_per_sale: 500, target_roas: 3 };
  const camp = { type: 'leads', daily_budget: 300 };
  assert.equal(shouldScale({ camp, ads, rname: 'WhatsApp chats', totals: { spend: 600, results: 20, sales: 0, revenue: 0 } }), true);
  assert.equal(shouldScale({ camp, ads, rname: 'WhatsApp chats', totals: { spend: 500, results: 20, sales: 0, revenue: 0 } }), false, 'under 2 days of spend');
  assert.equal(shouldScale({ camp, ads, rname: 'WhatsApp chats', totals: { spend: 900, results: 10, sales: 0, revenue: 0 } }), false, '90/chat is not cheap enough');
  assert.equal(shouldScale({ camp, ads, rname: 'WhatsApp chats', totals: { spend: 900, results: 10, sales: 3, revenue: 4000 } }), true, 'ROAS 4.4x');
  assert.equal(shouldScale({ camp: { ...camp, last_scale_at: new Date() }, ads, rname: 'WhatsApp chats', totals: { spend: 600, results: 20, sales: 0, revenue: 0 } }), false);
  assert.equal(shouldScale({ camp: { ...camp, type: 'boost' }, ads, rname: 'engagements', totals: { spend: 600, results: 200, sales: 0, revenue: 0 } }), false);
});

test('unit economics', () => {
  assert.deepEqual(unitEconomics({ spend: 1000, leads: 20, sales: 4, revenue: 6000 }), { cpl: 50, cps: 250, roas: 6, conversion: 0.2 });
  assert.deepEqual(unitEconomics({ spend: 0, leads: 0, sales: 0, revenue: 0 }), { cpl: null, cps: null, roas: null, conversion: null });
});

test('WhatsApp parsing: ad referral, reply context and media', () => {
  const [m1, m2] = wa.parseWebhook({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '91', profile: { name: 'A' } }], messages: [
    { id: 'w1', from: '91', type: 'text', text: { body: 'hi' }, referral: { source_type: 'ad', source_id: 'ad9', ctwa_clid: 'c1' }, context: { id: 'wamid.x' } },
    { id: 'w2', from: '91', type: 'video', video: { id: 'm5', mime_type: 'video/mp4', caption: 'new dish' } },
  ] } }] }] });
  assert.deepEqual(m1.referral, { source_id: 'ad9', source_type: 'ad', ctwa_clid: 'c1', headline: null });
  assert.equal(m1.context, 'wamid.x');
  assert.deepEqual(m2.media, { kind: 'video', id: 'm5', mime: 'video/mp4', caption: 'new dish' });
  assert.equal(m2.text, 'new dish');
  const vid = wa.buttons({ body: 'b', videoUrl: 'v.mp4', imageUrl: 'i.jpg', buttons: [{ id: 'x', title: 'y' }] });
  assert.equal(vid.interactive.header.type, 'video');
});

test('engine never uses the global fetch (it can crash the n8n task runner)', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..');
  const files = [...fs.readdirSync(dir).filter((f) => f.endsWith('.js')), ...fs.readdirSync(path.join(dir, 'flows')).map((f) => `flows/${f}`)];
  for (const f of files.filter((x) => x !== 'http.js')) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/\bfetch\(/.test(src)) assert.match(src, /require\('\.\.?\/http'\)/, `${f} must use ./http fetch`);
  }
});

test('http client: timeouts become plain errors, no keep-alive sockets', async () => {
  const http = require('http');
  const { fetch } = require('../http');
  const srv = http.createServer((req, res) => { if (req.url === '/slow') return; res.end('{"a":1}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/ok`)).json(), { a: 1 });
  await assert.rejects(fetch(`${base}/slow`, { timeoutMs: 150 }), (e) => e.code === 'ETIMEDOUT' && Object.getPrototypeOf(e) === Error.prototype);
  await assert.rejects(fetch('http://127.0.0.1:1/x', { timeoutMs: 2000 }), (e) => /Could not reach/.test(e.message));
  srv.closeAllConnections();
  srv.close();
});

test('parseWhen: owner times for MOVE', () => {
  const { parseWhen, fmt } = require('../time');
  const tz = 'Asia/Kolkata';
  const now = new Date('2026-12-17T09:49:00Z'); // 15:19 IST
  const iso = (s) => parseWhen(s, tz, now)?.toISOString();
  assert.equal(iso('3pm'), '2026-12-17T09:30:00.000Z');
  assert.equal(iso('3:30 PM'), '2026-12-17T10:00:00.000Z');
  assert.equal(iso('15:45'), '2026-12-17T10:15:00.000Z');
  assert.equal(iso('tomorrow 10am'), '2026-12-18T04:30:00.000Z');
  assert.equal(iso('10.30am tomorrow'), '2026-12-18T05:00:00.000Z');
  assert.equal(iso('12am'), '2026-12-16T18:30:00.000Z');
  assert.equal(iso('now'), now.toISOString());
  assert.equal(parseWhen('3', tz, now), null);
  assert.equal(parseWhen('13pm', tz, now), null);
  assert.equal(parseWhen('later', tz, now), null);
  assert.match(fmt(parseWhen('3pm', tz, now), tz), /3:00/);
});

test('reel timing follows the narration cues; captions keep script spelling and keywords', () => {
  const { timeScenes, captionTrack, normalizeSpec } = require('../creative');
  const words = 'Your leads go cold. Someone fills your form and waits. Now imagine this. Comment DEMO now.'.split(' ')
    .map((text, i) => ({ text, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const scenes = [{ seconds: 3 }, { seconds: 3, cue: 'Someone fills' }, { seconds: 3, cue: 'Now imagine' }, { seconds: 3, cue: 'comment demo' }];
  const secs = timeScenes(scenes, words, 8);
  assert.equal(secs.length, 4);
  assert.ok(Math.abs(secs[0] - (4 * 0.5 + 0.3 - 0.1)) < 0.01, 'scene 2 starts when "Someone" is spoken');
  assert.ok(Math.abs(secs.reduce((a, b) => a + b, 0) - (8 + 0.3 + 0.5)) < 0.05, 'reel runs to the end of the narration');
  // a cue that is not in the narration shares time in proportion
  const loose = timeScenes([{ seconds: 2 }, { seconds: 2, cue: 'not spoken' }, { seconds: 4, cue: 'Now imagine' }], words, 8);
  assert.ok(loose.every((s) => s >= 1.2));
  const script = '[excited] Your leads go cold. Someone fills your form and waits. Now imagine THIS. Comment DEMO now.';
  const cap = captionTrack(words.map((w) => ({ ...w, text: w.text.toLowerCase() })), script, ['cold.']);
  assert.equal(cap.words[0].text, 'Your', 'script spelling, delivery tag dropped');
  assert.ok(cap.words.find((w) => w.text === 'DEMO').key && cap.words.find((w) => w.text === 'THIS.').key && cap.words.find((w) => w.text === 'cold.').key);
  assert.equal(cap.words[0].start, 0.3, 'shifted by the narration delay');
  const spec = normalizeSpec({ format: 'reel', scenes: [{ text: 'a', seconds: 2 }, { text: 'b', seconds: 2, cue: 'x y', design: 'cta' }], caption_keywords: ['x'] });
  assert.equal(spec.scenes[1].cue, 'x y');
  assert.equal(spec.scenes[1].design, 'cta');
  assert.deepEqual(spec.caption_keywords, ['x']);
});

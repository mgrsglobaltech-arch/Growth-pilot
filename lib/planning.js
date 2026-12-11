'use strict';
// Planning helpers: which format to post next, upcoming occasions, best posting times.
const { fetch } = require('./http');
const { cfg } = require('./config');
const { q, getState, setState } = require('./db');
const { ymdInTz, addDaysYmd } = require('./time');

// ---------- Format mix ----------

/** Average score per format over the last 60 days, as a multiplier around 1 (0.6..1.6). */
async function formatWeights() {
  const rows = await q(
    `SELECT format, avg(score)::float AS avg, count(*)::int AS n FROM gp_posts
     WHERE status='published' AND metrics_at IS NOT NULL AND published_at > now() - interval '60 days' GROUP BY format`,
  );
  const known = rows.filter((r) => r.n >= 3);
  if (known.length < 2) return {};
  const overall = known.reduce((s, r) => s + r.avg * r.n, 0) / known.reduce((s, r) => s + r.n, 0) || 1;
  return Object.fromEntries(known.map((r) => [r.format, Math.min(1.6, Math.max(0.6, r.avg / overall))]));
}

/**
 * Pure: pick a format per slot so the week matches the target mix, tilted toward what performs.
 * mix: {reel, carousel, image} per week; done: counts already planned this week; weights: multipliers.
 */
function pickFormats({ mix, done = {}, weights = {}, slots, assets = 0 }) {
  const out = [];
  const counts = { ...done };
  const targets = Object.fromEntries(Object.entries(mix).map(([f, n]) => [f, Math.max(0, Number(n) || 0) * (weights[f] || 1)]));
  // Reels need some real footage/photos to look good.
  if (assets < 4) targets.reel = Math.min(targets.reel || 0, 1);
  for (let i = 0; i < slots; i++) {
    const ranked = Object.entries(targets)
      .map(([f, t]) => [f, t - (counts[f] || 0) - (out[out.length - 1] === f ? 0.75 : 0)])
      .sort((a, b) => b[1] - a[1]);
    const f = ranked.length && ranked[0][1] > -Infinity ? ranked[0][0] : 'image';
    out.push(f);
    counts[f] = (counts[f] || 0) + 1;
  }
  return out;
}

async function chooseFormats(profile, slots, assets) {
  const done = Object.fromEntries((await q(
    `SELECT format, count(*)::int AS n FROM gp_posts
     WHERE status IN ('pending_approval','awaiting_edit','approved','publishing','published')
       AND scheduled_at > now() - interval '6 days' GROUP BY format`,
  )).map((r) => [r.format, r.n]));
  return pickFormats({ mix: profile.content_mix, done, weights: await formatWeights(), slots, assets });
}

// ---------- Occasions ----------

const GOOGLE_HOLIDAY_CAL = {
  india: 'en.indian', in: 'en.indian', usa: 'en.usa', us: 'en.usa', 'united states': 'en.usa', uk: 'en.uk',
  gb: 'en.uk', 'united kingdom': 'en.uk', uae: 'en.ae', ae: 'en.ae', 'united arab emirates': 'en.ae',
  australia: 'en.australian', au: 'en.australian', canada: 'en.canadian', ca: 'en.canadian',
  singapore: 'en.singapore', sg: 'en.singapore', malaysia: 'en.malaysia', my: 'en.malaysia',
  'saudi arabia': 'en.saudiarabian', sa: 'en.saudiarabian', nigeria: 'en.ng', kenya: 'en.ke', 'south africa': 'en.sa',
};

function holidayUrl(profile) {
  if (cfg().holidayIcsUrl) return cfg().holidayIcsUrl;
  const id = GOOGLE_HOLIDAY_CAL[(profile.country || '').toLowerCase().trim()];
  return id ? `https://calendar.google.com/calendar/ical/${encodeURIComponent(`${id}#holiday@group.v.calendar.google.com`)}/public/basic.ics` : null;
}

/** Pure: parse an iCalendar file into [{date:'YYYY-MM-DD', name}]. */
function parseIcs(text) {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const out = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const d = block.match(/DTSTART[^:\n]*:(\d{4})(\d{2})(\d{2})/);
    const s = block.match(/\nSUMMARY[^:\n]*:([^\r\n]*)/);
    if (d && s) out.push({ date: `${d[1]}-${d[2]}-${d[3]}`, name: s[1].replace(/\\([,;\\])/g, '$1').trim() });
  }
  return out;
}

async function holidays(profile) {
  const url = holidayUrl(profile);
  if (!url) return [];
  const cached = await getState('holidays');
  if (cached && cached.url === url && Date.now() - cached.at < 7 * 864e5) return cached.list;
  try {
    const res = await fetch(url, { timeoutMs: 15000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const today = new Date().toISOString().slice(0, 10);
    const list = parseIcs(await res.text()).filter((h) => h.date >= addDaysYmd(today, -2)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 120);
    await setState('holidays', { url, at: Date.now(), list });
    return list;
  } catch {
    return cached?.list || [];
  }
}

/** Holidays + the business's own events in the next `days` days. Never throws. */
async function upcomingOccasions(profile, days = 10, now = new Date()) {
  const start = ymdInTz(now, profile.timezone);
  const end = addDaysYmd(start, days);
  const year = start.slice(0, 4);
  // "MM-DD" events repeat every year (checked for this year and next, for the turn of the year).
  const own = (profile.events || []).flatMap((e) => (/^\d{2}-\d{2}$/.test(e.date)
    ? [`${year}-${e.date}`, `${Number(year) + 1}-${e.date}`] : [e.date]).map((date) => ({ date, name: e.name, own: true })));
  let hol = [];
  try { hol = await holidays(profile); } catch { hol = []; }
  const seen = new Set();
  return [...own, ...hol]
    .filter((o) => o.date >= start && o.date <= end)
    .filter((o) => { const k = `${o.date}|${o.name}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- Best posting times ----------

/**
 * Pure: from published posts [{hour, score}], find the best local hours (needs enough data).
 * Returns e.g. ['12:00','19:00'] or null.
 */
function bestHours(rows, count) {
  const byHour = new Map();
  for (const r of rows) {
    const h = Number(r.hour);
    const e = byHour.get(h) || { sum: 0, n: 0 };
    e.sum += Number(r.score) || 0; e.n += 1;
    byHour.set(h, e);
  }
  const ranked = [...byHour.entries()].filter(([, e]) => e.n >= 2).map(([h, e]) => [h, e.sum / e.n]).sort((a, b) => b[1] - a[1]);
  if (ranked.length < Math.max(3, count)) return null;
  return ranked.slice(0, count).map(([h]) => `${String(h).padStart(2, '0')}:00`).sort();
}

/** Posting times to use: learned from results when auto_posting_times is on, else the configured ones. */
async function postingTimes(profile) {
  if (!profile.auto_posting_times) return profile.posting_times;
  const rows = await q(
    `SELECT extract(hour FROM published_at AT TIME ZONE $1)::int AS hour, score FROM gp_posts
     WHERE status='published' AND metrics_at IS NOT NULL AND published_at > now() - interval '90 days'`,
    [profile.timezone],
  );
  return bestHours(rows, profile.posting_times.length) || profile.posting_times;
}

module.exports = { pickFormats, chooseFormats, parseIcs, upcomingOccasions, holidayUrl, bestHours, postingTimes, formatWeights };

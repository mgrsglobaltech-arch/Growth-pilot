'use strict';
// Small timezone helpers built on Intl (no extra dependencies).

function tzOffsetMs(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Wall-clock date ('YYYY-MM-DD') + time ('HH:MM') in tz -> Date (UTC instant). */
function zonedToUtc(ymd, hm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off1 = tzOffsetMs(new Date(guess), tz);
  let t = guess - off1;
  const off2 = tzOffsetMs(new Date(t), tz);
  if (off2 !== off1) t = guess - off2;
  return new Date(t);
}

function ymdInTz(date, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function addDaysYmd(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function fmt(date, tz) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  }).format(new Date(date));
}

/** The next `count` posting slots (Date objects) at least `leadMinutes` from now. */
function nextSlots(times, tz, count, leadMinutes = 30, now = new Date()) {
  const sorted = [...times].sort();
  const earliest = now.getTime() + leadMinutes * 60e3;
  const out = [];
  let day = ymdInTz(now, tz);
  for (let i = 0; i < 14 && out.length < count; i++) {
    for (const t of sorted) {
      const at = zonedToUtc(day, t, tz);
      if (at.getTime() >= earliest && out.length < count) out.push(at);
    }
    day = addDaysYmd(day, 1);
  }
  return out;
}

/**
 * Parse an owner's time like "3pm", "3:30 pm", "15:00", "tomorrow 10am" or "now" in tz.
 * Returns a Date, or null if it isn't a time. Without a day, it means today.
 */
function parseWhen(text, tz, now = new Date()) {
  const s = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(now|right now|immediately|asap)$/.test(s)) return new Date(now);
  const m = /^(?:(today|tomorrow|tmrw|tom)\s*(?:at\s*)?)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*(today|tomorrow|tmrw|tom))?$/.exec(s);
  if (!m) return null;
  let h = Number(m[2]);
  const mi = Number(m[3] || 0);
  const ap = (m[4] || '').replace(/\./g, '');
  if (mi > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'pm' && h !== 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
  } else if (h > 23 || !m[3]) {
    return null; // a bare "3" is too ambiguous; ask for 3pm or 15:00
  }
  const day = m[1] || m[5] || 'today';
  const ymd = day === 'today' ? ymdInTz(now, tz) : addDaysYmd(ymdInTz(now, tz), 1);
  return zonedToUtc(ymd, `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`, tz);
}

module.exports = { zonedToUtc, ymdInTz, fmt, nextSlots, addDaysYmd, parseWhen };

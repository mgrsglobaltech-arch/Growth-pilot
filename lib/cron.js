'use strict';
// Minimal 5-field cron ("minute hour day-of-month month day-of-week"), evaluated in a
// time zone, so each tenant's 07:00 is 07:00 where that business is.
// Supports *, numbers, lists (1,2), ranges (1-5) and steps (*/5, 0-30/10).

const FIELDS = [['minute', 0, 59], ['hour', 0, 23], ['dom', 1, 31], ['month', 1, 12], ['dow', 0, 6]];

function parseField(expr, min, max) {
  const out = new Set();
  for (const part of String(expr).split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`Bad cron field "${expr}"`);
    let [lo, hi] = m[1] === '*' ? [min, max] : m[1].split('-').map(Number);
    if (hi === undefined) hi = m[2] ? max : lo;
    const step = m[2] ? Number(m[2]) : 1;
    const top = max === 6 ? 7 : max; // day of week: 0 and 7 are both Sunday
    if (lo < min || hi > top || lo > hi || step < 1) throw new Error(`Cron field "${expr}" out of range`);
    for (let v = lo; v <= hi; v += step) out.add(v === 7 && max === 6 ? 0 : v);
  }
  return out;
}

function parse(expression) {
  const parts = String(expression).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`Cron needs 5 fields: "${expression}"`);
  const spec = {};
  FIELDS.forEach(([name, min, max], i) => {
    spec[name] = parseField(parts[i], min, max);
    spec[`${name}Any`] = parts[i] === '*';
  });
  return spec;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Minute, hour, day, month and weekday of `date` in time zone `tz`. */
function partsInTz(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short', minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { minute: Number(p.minute), hour: Number(p.hour), dom: Number(p.day), month: Number(p.month), dow: WEEKDAYS[p.weekday] };
}

/** Does `expression` fire at `date` (to the minute) in time zone `tz`? */
function matches(expression, date, tz) {
  const s = typeof expression === 'string' ? parse(expression) : expression;
  const t = partsInTz(date, tz);
  if (!s.minute.has(t.minute) || !s.hour.has(t.hour) || !s.month.has(t.month)) return false;
  // Standard cron: if both day fields are restricted, either one matching is enough.
  if (!s.domAny && !s.dowAny) return s.dom.has(t.dom) || s.dow.has(t.dow);
  return s.dom.has(t.dom) && s.dow.has(t.dow);
}

module.exports = { parse, matches, partsInTz };

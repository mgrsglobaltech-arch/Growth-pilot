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

module.exports = { zonedToUtc, ymdInTz, fmt, nextSlots, addDaysYmd };

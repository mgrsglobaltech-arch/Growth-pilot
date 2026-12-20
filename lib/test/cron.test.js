'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cron = require('../cron');

test('cron fields: lists, ranges and steps', () => {
  const s = cron.parse('*/15 9-17 * * 1-5');
  assert.deepEqual([...s.minute], [0, 15, 30, 45]);
  assert.deepEqual([...s.hour], [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...cron.parse('0 7,18 * * *').hour], [7, 18]);
  assert.deepEqual([...cron.parse('40 */6 * * *').hour], [0, 6, 12, 18]);
  assert.deepEqual([...cron.parse('0 0 * * 7').dow], [0], 'Sunday as 7');
  assert.throws(() => cron.parse('0 7 * *'), /5 fields/);
  assert.throws(() => cron.parse('61 * * * *'), /out of range/);
});

test('cron matches in the business time zone', () => {
  // 01:30 UTC on a Monday = 07:00 in India.
  const at = new Date('2026-12-21T01:30:00Z');
  assert.equal(cron.matches('0 7 * * *', at, 'Asia/Kolkata'), true);
  assert.equal(cron.matches('0 7 * * *', at, 'Asia/Dubai'), false);
  assert.equal(cron.matches('0 7 * * 1', at, 'Asia/Kolkata'), true, 'Monday there');
  // 23:30 UTC Sunday is already Monday 05:00 in India.
  assert.equal(cron.matches('0 5 * * 1', new Date('2026-12-20T23:30:00Z'), 'Asia/Kolkata'), true);
  assert.equal(cron.matches('0 10 * * 1', new Date('2026-12-21T04:30:00Z'), 'Asia/Kolkata'), true, 'weekly ad proposal');
});

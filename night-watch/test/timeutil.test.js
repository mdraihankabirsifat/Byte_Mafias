'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseTimestamp, parseDate, dhakaHour, dhakaDay, minutesBetween } = require('../src/timeutil');

test('Dhaka midnight advances the local day and resets the clock hour', () => {
  const before = parseTimestamp('2026-12-10T23:59:59+06:00');
  const after = parseTimestamp('2026-12-11T00:00:00+06:00');
  assert.equal(after - before, 1);
  assert.equal(dhakaHour(before), 23);
  assert.equal(dhakaHour(after), 0);
  assert.equal(dhakaDay(after) - dhakaDay(before), 1);
  assert.equal(minutesBetween(before - 58, after), 0);
  assert.equal(minutesBetween(before - 59, after), 1);
});

test('calendar parsing rejects normalized or malformed dates', () => {
  assert.equal(parseTimestamp('2026-04-31T00:00:00+06:00'), null);
  assert.equal(parseTimestamp('2026-12-10T24:00:00+06:00'), null);
  assert.equal(parseTimestamp('2026-12-10T12:00:00.000+06:00'), null);
  assert.equal(parseTimestamp('2026-12-10T12:00:00Z'), null);
  assert.equal(parseDate('2026-02-29'), null);
  assert.equal(dhakaDay(parseDate('2024-03-01')) - dhakaDay(parseDate('2024-02-29')), 1);
});

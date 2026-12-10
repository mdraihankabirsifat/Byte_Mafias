'use strict';

const OFFSET = 6 * 3600;

function parseTimestamp(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/.test(text)) return null;
  const epoch = Date.parse(text);
  if (!Number.isFinite(epoch)) return null;
  const local = new Date(epoch + OFFSET * 1000).toISOString().slice(0, 19);
  return local === text.slice(0, 19) ? epoch / 1000 : null;
}

function parseDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  return parseTimestamp(text + 'T00:00:00+06:00');
}

const dhakaHourBucket = ts => Math.floor((ts + OFFSET) / 3600);
const dhakaHour = ts => ((dhakaHourBucket(ts) % 24) + 24) % 24;
const dhakaDay = ts => Math.floor((ts + OFFSET) / 86400);
const minutesBetween = (earlier, later) => Math.floor((later - earlier) / 60);

module.exports = { parseTimestamp, parseDate, dhakaHour, dhakaHourBucket, dhakaDay, minutesBetween };

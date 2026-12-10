'use strict';

const isInteger = value => typeof value === 'bigint' || Number.isSafeInteger(value);

function compactInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

// Public responses contain plain JSON values and possibly exact whole Taka.
function stringifyExact(value) {
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => stringifyExact(item) ?? 'null').join(',') + ']';
  const entries = [];
  for (const [key, item] of Object.entries(value)) {
    const encoded = stringifyExact(item);
    if (encoded !== undefined) entries.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + entries.join(',') + '}';
}

module.exports = { compactInteger, isInteger, stringifyExact };

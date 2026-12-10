'use strict';

const { keywords, features } = require('./keywords');
const { moneyOut, own } = require('./validate');
const { compactInteger } = require('./exact-json');
const time = require('./timeutil');

function pathValue(event, path) {
  let value = event;
  for (const key of path.split('.')) {
    if (value == null || typeof value !== 'object' || Array.isArray(value) || !own(value, key)) return null;
    value = value[key];
  }
  return value ?? null;
}

function historyFeature(recipe, history, event, ts) {
  const key = pathValue(event, recipe.key);
  if (key === null) return null;
  const lowerBound = recipe.minutes === null ? -Infinity : ts - recipe.minutes * 60;
  const eligible = item => recipe.types.includes(item.type) &&
    pathValue(item, recipe.key) === key && (!recipe.filter || recipe.filter(item));

  if (recipe.operation === 'last' || recipe.operation === 'since') {
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const item = history[index];
      if (item.ts <= ts && eligible(item.event)) {
        return recipe.operation === 'last' ? pathValue(item.event, recipe.value) : time.minutesBetween(item.ts, ts);
      }
    }
    return null;
  }

  let count = 0;
  let sum = 0n;
  let max = null;
  const distinct = new Set();
  function add(item) {
    if (!eligible(item)) return;
    switch (recipe.operation) {
      case 'count': count += 1; break;
      case 'sum':
        if (Number.isSafeInteger(item.amount)) sum += BigInt(item.amount);
        break;
      case 'max':
        if (typeof item.amount === 'number' && (max === null || item.amount > max)) max = item.amount;
        break;
      case 'distinct': {
        const value = pathValue(item, recipe.value);
        if (value !== null) distinct.add(value);
        break;
      }
    }
  }
  for (const item of history) {
    if (item.ts >= lowerBound && item.ts <= ts) add(item.event);
  }
  if (recipe.includeCurrent) add(event);
  switch (recipe.operation) {
    case 'count': return count;
    case 'sum': return compactInteger(sum);
    case 'max': return max;
    case 'distinct': return distinct.size;
  }
  return null;
}

function minutesSinceBeneficiary(history, event, ts) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const prior = history[index];
    if (prior.type === 'BENEFICIARY_ADD' && prior.ts <= ts &&
        prior.event.customer.id === event.customer.id &&
        prior.event.beneficiary.account_id === event.counterparty.account_id) {
      return time.minutesBetween(prior.ts, ts);
    }
  }
  return null;
}

function compute(keyword, history, event, ctx = {}) {
  if (!own(keywords, keyword)) return null;
  if (keyword.startsWith('event.')) {
    if ((keyword === 'event.amount' && event.type === 'LOGIN') ||
        (keyword === 'event.device_id' && event.type === 'MFS_CASHOUT')) return null;
    return pathValue(event, keyword.slice(6));
  }
  const ts = ctx.ts ?? time.parseTimestamp(event.ts);
  if (own(features, keyword)) return historyFeature(features[keyword], history, event, ts);
  if (!moneyOut.has(event.type)) return null;
  switch (keyword) {
    case 'account.balance': return ctx.available == null ? null : compactInteger(ctx.available);
    case 'txn.hour': return time.dhakaHour(ts);
    case 'txn.geo_is_home': return event.geo == null ? null : event.geo === event.customer.home_geo;
    case 'txn.amount_pct_of_monthly_avg':
      return compactInteger(BigInt(event.amount) * 100n / BigInt(Math.max(1, event.customer.avg_monthly_out)));
  }
  if (event.type !== 'TRANSFER') return null;
  switch (keyword) {
    case 'counterparty.is_new': return event.counterparty.first_seen === null;
    case 'counterparty.first_seen_days': {
      const first = time.parseDate(event.counterparty.first_seen);
      return first === null ? null : time.dhakaDay(ts) - time.dhakaDay(first);
    }
    case 'counterparty.confirmed_fraud': return ctx.confirmedFraudPayees?.has(event.counterparty.account_id) ?? false;
    case 'counterparty.mins_since_beneficiary_add': return minutesSinceBeneficiary(history, event, ts);
    default: return null;
  }
}

function factsFor(names, history, event, ctx) {
  return Object.fromEntries(Array.from(names)
    .filter(name => own(keywords, name) && !name.startsWith('event.'))
    .map(name => [name, compute(name, history, event, ctx)]));
}

module.exports = { compute, factsFor, pathValue };

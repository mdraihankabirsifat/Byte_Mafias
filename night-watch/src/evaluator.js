'use strict';

const { own } = require('./validate');
const { isInteger } = require('./exact-json');
const scalar = value => isInteger(value) || typeof value === 'string' || typeof value === 'boolean';
const fold = value => value.normalize('NFC').toLowerCase();

function equal(fact, value) {
  return fact === value || (
    typeof fact !== typeof value && isInteger(fact) && isInteger(value) && BigInt(fact) === BigInt(value)
  );
}

function compare(fact, op, value) {
  if (op === 'is_missing') return fact == null;
  if (!scalar(fact)) return false;
  switch (op) {
    case 'eq': return equal(fact, value);
    case 'neq': return scalar(value) &&
      (typeof fact === typeof value || (isInteger(fact) && isInteger(value))) && !equal(fact, value);
    case 'gt': return isInteger(fact) && isInteger(value) && fact > value;
    case 'gte': return isInteger(fact) && isInteger(value) && fact >= value;
    case 'lt': return isInteger(fact) && isInteger(value) && fact < value;
    case 'lte': return isInteger(fact) && isInteger(value) && fact <= value;
    case 'in': return Array.isArray(value) && value.some(item => equal(fact, item));
    case 'not_in': return Array.isArray(value) && !value.some(item => equal(fact, item));
    case 'contains_any':
      return typeof fact === 'string' && Array.isArray(value) &&
        value.every(item => typeof item === 'string') && value.some(item => fold(fact).includes(fold(item)));
    default: return false;
  }
}

function conditionMatches(condition, resolveFact) {
  if (own(condition, 'all')) return condition.all.every(child => conditionMatches(child, resolveFact));
  if (own(condition, 'any')) return condition.any.some(child => conditionMatches(child, resolveFact));
  if (own(condition, 'not')) return !conditionMatches(condition.not, resolveFact);
  return compare(resolveFact(condition.fact), condition.op, condition.value);
}

function collect(condition, target) {
  if (own(condition, 'all') || own(condition, 'any')) {
    for (const child of condition.all ?? condition.any) collect(child, target);
  } else if (own(condition, 'not')) {
    collect(condition.not, target);
  } else {
    target.add(condition.fact);
  }
}

function compareIds(left, right) {
  const a = Array.from(left, char => char.codePointAt(0));
  const b = Array.from(right, char => char.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function evaluate(ruleset, resolveFact) {
  const enabled = ruleset.rules.filter(rule => rule.enabled)
    .sort((a, b) => a.priority - b.priority || compareIds(a.id, b.id));
  const readKeywords = new Set();
  for (const rule of enabled) collect(rule.when, readKeywords);
  const matchedRules = [];
  for (const rule of enabled) {
    if (!conditionMatches(rule.when, resolveFact)) continue;
    matchedRules.push(rule);
    if (rule.stop) break;
  }
  return { matched: matchedRules.map(rule => rule.id), matchedRules, readKeywords };
}

function resolveOutcome(matchedRules, ruleset) {
  if (matchedRules.length === 0) {
    return { decision: ruleset.default.decision, reasonCodes: [ruleset.default.reason], freeze: false };
  }
  // ASSUMPTION D2: the last match supplies the decision and its own freeze flag.
  const { decision, freeze } = matchedRules[matchedRules.length - 1].then;
  const reasonCodes = [...new Set(matchedRules.map(rule => rule.then.reason))].filter(reason => reason !== 'NONE');
  return { decision, reasonCodes: reasonCodes.length ? reasonCodes : ['NONE'], freeze };
}

module.exports = { compare, conditionMatches, evaluate, resolveOutcome };

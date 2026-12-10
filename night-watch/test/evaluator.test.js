'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compare, evaluate, resolveOutcome } = require('../src/evaluator');

const cases = [
  [null, 'neq', 1, false], [undefined, 'not_in', [], false], [null, 'eq', null, false],
  [null, 'is_missing', 'ignored', true], ['', 'is_missing', null, false],
  [true, 'eq', 1, false], ['1', 'neq', 1, false], ['7', 'gt', 2, false],
  [7, 'gt', true, false], [7, 'gt', 2, true], [7, 'gte', 7, true],
  [7, 'lt', 8, true], [7, 'lte', 7, true], ['Cash', 'eq', 'cash', false],
  [5000000000, 'gt', 4999999999, true],
  [2, 'in', [], false], [2, 'not_in', [], true], [2, 'in', ['2', 2], true],
  [2, 'not_in', ['2'], true], [false, 'in', [0, false], true],
  ['Cafe\u0301 CASH', 'contains_any', ['CAFÉ'], true],
  ['a', 'contains_any', [''], true], ['a', 'contains_any', [], false],
  [1, 'contains_any', ['1'], false], ['a', 'contains_any', ['a', 2], false],
];
for (const [fact, op, value, expected] of cases) {
  test(JSON.stringify([fact, op, value]), () => assert.equal(compare(fact, op, value), expected));
}

test('collects all enabled keywords and uses code-point ties and stop', () => {
  const rule = (id, priority, when, then, stop = false, enabled = true) =>
    ({ id, priority, when, then, stop, enabled });
  const end = { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false };
  const decline = { decision: 'DECLINE', reason: 'NONE', freeze: true };
  const ruleset = { default: end, rules: [
    rule('disabled', 0, { fact: 'disabled', op: 'is_missing' }, decline, true, false),
    rule('𐀀', 1, { fact: 'afterStop', op: 'is_missing' }, end),
    rule('z', 0, { any: [] }, decline, true),
    rule('a', 0, { all: [] }, decline),
    rule('\uE000', 1, { not: { fact: 'wrapped', op: 'neq', value: 1 } }, end, true),
  ] };
  const result = evaluate(ruleset, () => null);
  assert.deepEqual(result.matched, ['a', '\uE000']);
  assert.deepEqual([...result.readKeywords].sort(), ['afterStop', 'wrapped']);
  assert.deepEqual(resolveOutcome(result.matchedRules, ruleset),
    { decision: 'HOLD', reasonCodes: ['MULE_ACTIVITY'], freeze: false });
});

test('exact integers keep JSON number semantics in comparisons and membership', () => {
  assert.equal(compare(9007199254740993n, 'gt', Number.MAX_SAFE_INTEGER), true);
  assert.equal(compare(9007199254740993n, 'eq', 9007199254740992n), false);
  assert.equal(compare(9007199254740993n, 'neq', '9007199254740993'), false);
  assert.equal(compare(5n, 'eq', 5), true);
  assert.equal(compare(5n, 'in', [5, '5']), true);
  assert.equal(compare(9007199254740993n, 'not_in', ['9007199254740993']), true);
});

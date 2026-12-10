'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compile } = require('../src/compiler');
const fixture = require('../fixtures/night0.json');

const leaf = (fact, op, value) => ({ fact, op, value });
const sim = leaf('f.mins_since_sim_swap', 'lte', 60);
const takeover = {
  when: { all: [
    sim,
    leaf('counterparty.is_new', 'eq', true),
    { any: [
      leaf('event.amount', 'gte', 50000),
      leaf('f.out_count_10m', 'gte', 1),
    ] },
  ] },
  then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
  stop: true,
};
const hold = {
  when: { all: [leaf('f.failed_logins_45m', 'gte', 2), sim] },
  then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
  stop: false,
};

const inputs = [fixture.deliveries[0].event.config.rules, fixture.deliveries[4].event.rules];
for (const [index, ruleset] of inputs.entries()) {
  test('Night 0 compiled ruleset ' + ruleset.version, async () => {
    const result = await compile(ruleset, {
      fallback: async text => assert.fail('Unexpected fallback: ' + text),
    });
    assert.deepEqual(result, {
      version: ruleset.version,
      default: ruleset.default,
      rules: ruleset.rules.map(({ id, priority, enabled }, ruleIndex) => ({
        id, priority, enabled,
        ...(index === 1 && ruleIndex === 1 ? hold : takeover),
      })),
    });
  });
}

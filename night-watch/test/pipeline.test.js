'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createStore } = require('../src/session');
const { prepare, processEvent } = require('../src/pipeline');
const { synthetic } = require('../tools/http');
const { replayReport } = require('../tools/replay');
const fixture = require('../fixtures/night0.json');

function rules(...texts) {
  return {
    version: 'pipeline',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: texts.map((text, index) => ({ id: 'R-' + index, priority: index, enabled: true, text })),
  };
}

test('replay report distinguishes delivery order and duplicate response drift', async () => {
  const store = createStore({ prepare, processEvent });
  let transferDeliveries = 0;
  const report = await replayReport(fixture, async event => {
    const result = await store.decide(event);
    if (event.type === 'TRANSFER' && ++transferDeliveries === 2) {
      return { ...result, body: { ...result.body, explanation: 'changed' } };
    }
    return result;
  });
  assert.equal(report.passed, false);
  assert.equal(report.deliveries, fixture.deliveries.length);
  assert.equal(report.duplicates, 1);
  assert.deepEqual(report.checks.map(({ seq }) => seq), [1, 2, 4, 3, 5, 6, 6, 7]);
  const duplicate = report.checks.find(check => check.duplicate);
  assert.equal(duplicate.passed, false);
  assert.match(duplicate.error, /explanation/);
});

test('holds count against their original hour after FRAUD releases them', async () => {
  const night = synthetic({
    hold_capacity_per_hour: 1,
    rules: rules('Hold it as mule activity when all of an empty list of conditions are met, which is always true. Keep checking the rest.'),
  });
  const store = createStore({ prepare, processEvent });
  const result = event => store.decide(event).then(response => {
    assert.equal(response.status, 200);
    return response.body;
  });
  await result(night.start);
  const transfer = await result(night.payment(2));
  assert.equal(transfer.decision, 'HOLD');
  assert.equal(transfer.balance_after, 90);
  await result(night.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  await result(night.event(4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  const next = await result(night.payment(5));
  assert.equal(next.decision, 'APPROVE');
  assert.deepEqual(next.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.deepEqual(next.matched_rules, ['R-0']);
  assert.equal(next.balance_after, 90);
  const time = '2026-12-10T23:00:00+06:00';
  const later = await result(night.payment(6, { ts: time, received_at: time }));
  assert.equal(later.decision, 'HOLD');
  assert.equal(later.balance_after, 80);
});

test('internal hold capture credits the receiver exactly once and does not re-debit available funds', async () => {
  const night = synthetic({
    rules: rules('If the transfer rail is INTERNAL, hold it as mule activity and keep checking the rest.'),
  });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const payment = night.payment(2, {
    amount: 20, rail: 'INTERNAL', counterparty: { account_id: 'A-OTHER', bank: 'Byte City', name: 'Other', first_seen: null },
  });
  const held = await store.decide(payment);
  assert.equal(held.body.decision, 'HOLD');
  const session = store.sessions.get(payment.session_id);
  assert.equal(session.accounts.get('A-OTHER').balance, 40n);
  await store.decide(night.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' }));
  await store.decide(night.event(4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' }));
  assert.equal(session.accounts.get('A-OTHER').balance, 60n);
  assert.equal((await store.decide(night.payment(5))).body.balance_after, 70);
  assert.strictEqual(await store.decide(payment), held);
});

test('an earlier freeze rule takes effect when the final rule also declines, and frozen accounts still get credits', async () => {
  const night = synthetic({
    rules: rules(
      'If the amount is 20, decline it as an account takeover and freeze the account and keep checking the rest.',
      'If the amount is 20, decline it as card testing and keep checking the rest.',
    ),
  });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const frozen = await store.decide(night.payment(2, { amount: 20 }));
  assert.deepEqual(frozen.body.actions, [{ type: 'FREEZE', account_id: night.start.config.accounts[0].account_id }]);
  assert.deepEqual(frozen.body.reason_codes, ['ACCOUNT_TAKEOVER', 'CARD_TESTING']);
  const salary = night.event(3, 'SALARY_CREDIT', {
    customer: night.customer, account_id: night.start.config.accounts[0].account_id, amount: 10, source: 'Employer',
  });
  assert.equal((await store.decide(salary)).body.balance_after, 110);
  const declined = (await store.decide(night.payment(4, { amount: 400 }))).body;
  assert.deepEqual(declined.reason_codes, ['ACCOUNT_FROZEN']);
  assert.deepEqual(declined.actions, []);
  assert.deepEqual(declined.matched_rules, []);
  assert.equal('facts' in declined, false);
});

test('D2 keeps match order, deduplicates reasons and stops at the last evaluated match', async () => {
  const night = synthetic({ rules: rules(
    'If the amount is 20, approve it with no fraud reason and keep checking the rest.',
    'If the amount is 20, hold it as mule activity and keep checking the rest.',
    "If the amount is 20, decline it as mule activity and don't check any further rules.",
    'If the amount is 20, decline it as card testing and freeze the account and keep checking the rest.',
  ) });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const { body } = await store.decide(night.payment(2, { amount: 20 }));
  assert.equal(body.decision, 'DECLINE');
  assert.deepEqual(body.reason_codes, ['MULE_ACTIVITY']);
  assert.deepEqual(body.matched_rules, ['R-0', 'R-1', 'R-2']);
  assert.deepEqual(body.actions, []);
  assert.equal(body.balance_after, 100);
});

test('only typed optional LOGIN amounts and MFS devices contribute to the documented features', async () => {
  const night = synthetic({ rules: rules(
    'If the total amount of transfers or logins of the same customer in the last 60 minutes is at least 23, hold it as mule activity and keep checking the rest.',
    'If the number of transfers or cash-outs of at least 10000 from the same device in the last 60 minutes is at least 2, decline it as mule activity and keep checking the rest.',
  ) });
  night.start.config.accounts[0].balance = 60000;
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const { customer, device_id, geo, account_id } = night.payment(2);
  const login = { customer, device_id, geo, success: false };
  const cashout = { customer, account_id, geo, agent_id: 'Agent', amount: 10000 };
  for (const [index, extras] of [
    [{}, {}],
    [{ amount: null }, { device_id: null }],
    [{ amount: '23' }, { device_id: 1 }],
    [{ amount: 23 }, { device_id }],
  ].entries()) {
    const response = await store.decide(night.event(2 + index * 2, 'LOGIN', { ...login, ...extras[0] }));
    assert.equal(response.body.decision, 'ACK');
    const cash = await store.decide(night.event(3 + index * 2, 'MFS_CASHOUT', { ...cashout, ...extras[1] }));
    assert.equal(cash.status, 200);
  }
  const { body } = await store.decide(night.payment(10));
  assert.deepEqual(body.facts, { 'f.cust_amt_60m': 23, 'f.dev_big_60m': 1 });
});

test('a FRAUD verdict on a previously approved transfer flags the payee without changing balance', async () => {
  const night = synthetic({
    rules: rules('If the payee is confirmed fraud, decline it as mule activity and keep checking the rest.'),
  });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  assert.equal((await store.decide(night.payment(2))).body.decision, 'APPROVE');
  await store.decide(night.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  const answer = (await store.decide(night.payment(4))).body;
  assert.equal(answer.decision, 'DECLINE');
  assert.equal(answer.balance_after, 90);
  assert.deepEqual(answer.facts, { 'counterparty.confirmed_fraud': true });
});

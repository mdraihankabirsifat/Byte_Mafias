'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createStore } = require('../src/session');
const { prepare, processEvent } = require('../src/pipeline');
const { synthetic } = require('../tools/http');
const { replay, replayReport } = require('../tools/replay');
const fixture = require('../fixtures/night0.json');

function rules(...texts) {
  return {
    version: 'pipeline',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: texts.map((text, index) => ({ id: 'R-' + index, priority: index, enabled: true, text })),
  };
}

test('Night 0 verifies all public fields and trace facts without modifying the fixture', async () => {
  const store = createStore({ prepare, processEvent });
  assert.equal(await replay(fixture, store.decide), 7);
  const session = store.sessions.get(fixture.deliveries[0].event.session_id);
  const trace = session.records.get(6).trace;
  assert.equal(trace.rulesetVersion, 'R-2');
  assert.deepEqual(trace.matchedRules, ['R-ATO-03']);
  assert.equal(trace.computedFacts['f.out_count_10m'], 0);
  assert.equal(trace.computedFacts['event.amount'], 15000);
  assert.equal(trace.holdCapacity.consumed, true);
  assert.deepEqual(trace.ledgerEffects, [{ accountId: 'A-113', balanceDelta: '0', reservedDelta: '15000' }]);
  const transfer = fixture.deliveries.find(entry => entry.event.type === 'TRANSFER');
  const account = session.accounts.get(transfer.event.account_id);
  assert.equal(account.reserved, BigInt(transfer.event.amount));
  assert.equal(account.balance - account.reserved, BigInt(transfer.body.balance_after));
  assert.equal(session.history.length, fixture.deliveries.length);
});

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

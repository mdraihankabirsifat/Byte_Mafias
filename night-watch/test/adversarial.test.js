'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { synthetic } = require('../tools/http');
const { createStore } = require('../src/session');
const { prepare, processEvent } = require('../src/pipeline');

const defaultRules = (decision, reason) => ({ version: decision, default: { decision, reason }, rules: [] });
const stamp = (event, ts, received_at = ts) => ({ ...event, ts, received_at });

test('holds respect event hour across midnight despite out-of-order arrival and later receipt', async () => {
  const night = synthetic({ hold_capacity_per_hour: 1, rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const before = '2026-12-10T23:59:59+06:00';
  const midnight = '2026-12-11T00:00:00+06:00';
  const after = '2026-12-11T00:00:01+06:00';
  const received = '2026-12-11T00:00:30+06:00';
  const last = store.decide(stamp(night.payment(4), after, received));
  const second = store.decide(stamp(night.payment(3), midnight, received));
  const first = store.decide(stamp(night.payment(2), before, received));
  const results = await Promise.all([first, second, last]);
  assert.deepEqual(results.map(answer => answer.body.decision), ['HOLD', 'HOLD', 'APPROVE']);
  assert.deepEqual(results[2].body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.equal(store.sessions.get(night.start.session_id).holdUsedByHour.size, 2);
});

test('zero capacity approves the exact available amount and consumes no slot', async () => {
  const night = synthetic({ hold_capacity_per_hour: 0, rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const first = (await store.decide(night.payment(2, { amount: 100 }))).body;
  assert.equal(first.decision, 'APPROVE');
  assert.equal(first.balance_after, 0);
  assert.deepEqual(first.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  const second = (await store.decide(night.payment(3))).body;
  assert.deepEqual(second.reason_codes, ['INSUFFICIENT_FUNDS']);
  const session = store.sessions.get(night.start.session_id);
  assert.equal(session.holds.size, 0);
  assert.equal(session.holdUsedByHour.size, 0);
});

test('verdicts cannot resolve future or abandoned transfers and an internal FRAUD hold releases only the sender', async () => {
  const night = synthetic({ gap_timeout_ms: 5, rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = createStore({ prepare, processEvent });
  const verdict = (seq, ref_seq) => night.event(seq, 'ANALYST_VERDICT', { ref_seq, verdict: 'FRAUD' });
  const transfer = night.payment(3, {
    rail: 'INTERNAL', counterparty: { account_id: 'A-OTHER', bank: 'Byte City', name: 'Other', first_seen: null },
  });
  await store.decide(night.start);
  await store.decide(verdict(2, 3));
  const held = await store.decide(transfer);
  assert.equal(held.body.balance_after, 90);
  await store.decide(verdict(5, 4));
  assert.deepEqual((await store.decide(night.payment(4))).body, { error: 'STALE_SEQ' });
  await store.decide(verdict(6, 3));
  await store.decide(verdict(7, 3));
  const session = store.sessions.get(night.start.session_id);
  assert.equal(session.accounts.get(transfer.account_id).reserved, 0n);
  assert.equal(session.accounts.get(transfer.account_id).balance, 100n);
  assert.equal(session.accounts.get('A-OTHER').balance, 40n);
  assert.deepEqual([...session.confirmedFraudPayees], ['A-OTHER']);
  assert.strictEqual(await store.decide(transfer), held);
});

test('two concurrent holds, a release, a credit and a withdrawal commit in sequence without double reservation', async () => {
  const night = synthetic({ rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const remittance = night.event(5, 'REMITTANCE_IN', {
    customer: night.customer, account_id: night.start.config.accounts[0].account_id, amount: 30, source_country: 'MY',
  });
  const results = await Promise.all([
    store.decide(night.payment(6, { amount: 80 })),
    store.decide(remittance),
    store.decide(night.event(4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' })),
    store.decide(night.payment(3, { amount: 50 })),
    store.decide(night.payment(2, { amount: 50 })),
  ]);
  assert.deepEqual(results.map(result => result.body.decision), ['HOLD', 'APPROVE', 'ACK', 'HOLD', 'HOLD']);
  assert.equal(results[0].body.balance_after, 0);
  const session = store.sessions.get(night.start.session_id);
  const account = session.accounts.get(remittance.account_id);
  assert.equal(account.balance, 130n);
  assert.equal(account.reserved, 130n);
  assert.equal([...session.holds.values()].filter(hold => hold.open).length, 2);
});

test('a freeze and rule update preserve earlier responses and cannot affect a second session', async () => {
  const a = synthetic();
  const bAccounts = a.start.config.accounts.map(account => ({ ...account, balance: 60 }));
  const b = synthetic({ rules: defaultRules('HOLD', 'MULE_ACTIVITY'), hold_capacity_per_hour: 0, accounts: bAccounts });
  const store = createStore({ prepare, processEvent });
  await Promise.all([store.decide(a.start), store.decide(b.start)]);
  const previous = a.payment(2);
  const original = await store.decide(previous);
  await store.decide(a.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  const update = a.event(4, 'RULES_UPDATE', { rules: {
    ...a.defaultRules, version: 'freeze',
    rules: [{
      id: 'freeze-payee', priority: 1, enabled: true,
      text: 'If the payee is confirmed fraud, decline it as mule activity, freeze the account and keep checking the rest.',
    }],
  } });
  const [afterFreeze, freeze, replaced] = await Promise.all([
    store.decide(a.payment(6)),
    store.decide(a.payment(5)),
    store.decide(update),
  ]);
  assert.equal(replaced.body.decision, 'ACK');
  assert.equal(freeze.body.actions.length, 1);
  assert.deepEqual(afterFreeze.body.reason_codes, ['ACCOUNT_FROZEN']);
  assert.strictEqual(await store.decide(previous), original);
  const other = await store.decide(b.payment(2));
  assert.deepEqual(other.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.equal(other.body.balance_after, 50);
  const left = store.sessions.get(a.start.session_id);
  const right = store.sessions.get(b.start.session_id);
  assert.equal(left.confirmedFraudPayees.size, 1);
  assert.equal(right.confirmedFraudPayees.size, 0);
  assert.equal(right.history.length, 2);
  assert.equal(right.accounts.get(previous.account_id).frozen, false);
});

test('approved internal payments credit immediately during concurrent activity on both accounts', async () => {
  const night = synthetic();
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const receiver = night.payment(3, { customer: night.other, account_id: 'A-OTHER', amount: 65 });
  const transfer = night.payment(2, {
    amount: 25, rail: 'INTERNAL',
    counterparty: { account_id: 'A-OTHER', bank: 'Byte City', name: 'Other', first_seen: null },
  });
  const [debit, credit] = await Promise.all([store.decide(receiver), store.decide(transfer)]);
  assert.equal(credit.body.decision, 'APPROVE');
  assert.equal(credit.body.balance_after, 75);
  assert.equal(debit.body.decision, 'APPROVE');
  assert.equal(debit.body.balance_after, 0);
  assert.equal(store.sessions.get(night.start.session_id).accounts.get('A-OTHER').balance, 0n);
});

function withMissingReceiverAtCommit(sequence) {
  return createStore({
    prepare,
    processEvent(session, record) {
      if (record.seq !== sequence) return processEvent(session, record);
      const receiver = session.accounts.get('A-OTHER');
      session.accounts.delete('A-OTHER');
      try {
        return processEvent(session, record);
      } finally {
        session.accounts.set('A-OTHER', receiver);
      }
    },
  });
}

test('failed internal transfer settlement leaves sender, receiver, and feature history intact', async () => {
  const night = synthetic();
  const store = withMissingReceiverAtCommit(2);
  await store.decide(night.start);
  const payment = night.payment(2, {
    rail: 'INTERNAL', counterparty: { account_id: 'A-OTHER', bank: 'Byte', name: 'Payee', first_seen: null },
  });
  const failure = await store.decide(payment);
  assert.equal(failure.status, 500);
  assert.strictEqual(await store.decide(payment), failure);
  const session = store.sessions.get(night.start.session_id);
  assert.deepEqual(session.history.map(record => record.seq), [1]);
  assert.equal(session.accounts.get(payment.account_id).balance, 100n);
  assert.equal(session.accounts.get('A-OTHER').balance, 40n);
  await store.decide(night.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  assert.equal(session.confirmedFraudPayees.size, 0);
});

test('failed INTERNAL hold capture keeps the reservation open until a later verdict can settle it', async () => {
  const night = synthetic({ rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = withMissingReceiverAtCommit(3);
  await store.decide(night.start);
  const payment = night.payment(2, {
    amount: 20, rail: 'INTERNAL', counterparty: { account_id: 'A-OTHER', bank: 'Byte', name: 'Payee', first_seen: null },
  });
  assert.equal((await store.decide(payment)).body.decision, 'HOLD');
  const verdict = sequence => night.event(sequence, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' });
  assert.equal((await store.decide(verdict(3))).status, 500);
  const session = store.sessions.get(night.start.session_id);
  assert.equal(session.accounts.get(payment.account_id).balance, 100n);
  assert.equal(session.accounts.get(payment.account_id).reserved, 20n);
  assert.equal(session.accounts.get('A-OTHER').balance, 40n);
  assert.equal(session.holds.get(2).open, true);
  assert.equal((await store.decide(verdict(4))).body.decision, 'ACK');
  assert.equal(session.accounts.get(payment.account_id).balance, 80n);
  assert.equal(session.accounts.get(payment.account_id).reserved, 0n);
  assert.equal(session.accounts.get('A-OTHER').balance, 60n);
  assert.equal(session.holds.get(2).open, false);
});

test('a failure while building a HOLD response leaves the reservation and capacity available', async () => {
  const night = synthetic({ hold_capacity_per_hour: 1, rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
  const store = createStore({
    prepare,
    processEvent(session, record) {
      if (record.seq === 2) {
        Object.defineProperty(record.trace, 'decision', { set() { throw new Error('Response build failed'); } });
      }
      return processEvent(session, record);
    },
  });
  await store.decide(night.start);
  assert.equal((await store.decide(night.payment(2))).status, 500);
  const session = store.sessions.get(night.start.session_id);
  assert.equal(session.holds.size, 0);
  assert.equal(session.holdUsedByHour.size, 0);
  assert.equal((await store.decide(night.payment(3))).body.decision, 'HOLD');
  assert.equal(session.holdUsedByHour.size, 1);
});

test('the same FRAUD verdict releases a hold but never refunds a capacity-overflow approval', async () => {
  const store = createStore({ prepare, processEvent });
  const decisions = await Promise.all([0, 1].map(async capacity => {
    const night = synthetic({ hold_capacity_per_hour: capacity, rules: defaultRules('HOLD', 'MULE_ACTIVITY') });
    night.start.config.accounts[1].balance = 50;
    await store.decide(night.start);
    const transfer = night.payment(2, {
      amount: 40, rail: 'INTERNAL', counterparty: { account_id: 'A-OTHER', bank: 'Byte', name: 'Payee', first_seen: null },
    });
    const original = await store.decide(transfer);
    await store.decide(night.event(3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
    const nightState = store.sessions.get(transfer.session_id);
    assert.deepEqual([...nightState.accounts.values()].map(account => account.balance), capacity ? [100n, 50n] : [60n, 90n]);
    assert.deepEqual([...nightState.accounts.values()].map(account => account.reserved), [0n, 0n]);
    assert.ok(nightState.confirmedFraudPayees.has('A-OTHER'));
    assert.strictEqual(await store.decide(transfer), original);
    return original.body.decision;
  }));
  assert.deepEqual(decisions, ['APPROVE', 'HOLD']);
});

'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createStore } = require('../src/session');
const { prepare, processEvent } = require('../src/pipeline');
const { synthetic } = require('../tools/http');

test('ordered commit and shared pending response, including canonical property ordering', async () => {
  const night = synthetic();
  const store = createStore({ prepare, processEvent });
  assert.equal((await store.decide(night.start)).status, 200);
  const event = night.payment(3);
  const original = store.decide(event);
  assert.strictEqual(store.decide(Object.fromEntries(Object.entries(event).reverse())), original);
  assert.deepEqual((await store.decide({ ...event, amount: 30 })).body, { error: 'PAYLOAD_MISMATCH' });
  assert.equal((await store.decide(night.payment(2))).body.balance_after, 90);
  assert.equal((await original).body.balance_after, 80);
  assert.deepEqual((await store.decide(event)), await original);
  const session = store.sessions.get(event.session_id);
  assert.deepEqual(session.history.map(item => item.seq), [1, 2, 3]);
  assert.match(session.history[2].trace.hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(session.history[2].trace.response, await original);
});

test('a missing sequence goes stale and an invalid request leaves its slot open', async () => {
  const night = synthetic({ gap_timeout_ms: 20 });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const waiting = store.decide(night.payment(3));
  assert.deepEqual((await store.decide(night.payment(2, { amount: 0 }))).body, { error: 'INVALID_FIELD' });
  assert.equal((await waiting).body.balance_after, 90);
  assert.deepEqual((await store.decide(night.payment(2))).body, { error: 'STALE_SEQ' });
  assert.deepEqual(store.sessions.get(night.start.session_id).history.map(record => record.seq), [1, 3]);
});

test('an earlier control event activates its rules before later money even if it finishes compiling later', async () => {
  const night = synthetic({ gap_timeout_ms: 20 });
  const rules = { version: 'decline', default: { decision: 'DECLINE', reason: 'CARD_TESTING' }, rules: [] };
  const store = createStore({
    prepare: async event => event.type === 'RULES_UPDATE' ? (await delay(40), rules) : prepare(event),
    processEvent,
  });
  await store.decide(night.start);
  const queued = store.decide(night.payment(3));
  assert.equal((await store.decide(night.event(2, 'RULES_UPDATE', { rules }))).status, 200);
  assert.equal((await queued).body.decision, 'DECLINE');
});

test('a failed start and update consume their sequences and retain the supplied default', async () => {
  const failed = {
    version: 'uncompiled', default: { decision: 'HOLD', reason: 'MULE_ACTIVITY' },
    rules: [{ id: 'bad', priority: 1, enabled: true, text: '' }],
  };
  const night = synthetic({ rules: failed });
  const store = createStore({ prepare, processEvent });
  const firstResponse = await store.decide(night.start);
  assert.deepEqual(firstResponse, { status: 422, body: { error: 'COMPILATION_FAILED' } });
  assert.strictEqual(await store.decide(night.start), firstResponse);
  assert.equal((await store.decide(night.payment(2))).body.decision, 'HOLD');
  const update = night.event(3, 'RULES_UPDATE', { rules: { ...failed, version: 'cannot replace' } });
  assert.equal((await store.decide(update)).status, 422);
  assert.equal((await store.decide(night.payment(4))).body.decision, 'HOLD');
  const history = store.sessions.get(night.start.session_id).history;
  assert.equal(history.length, 4);
  assert.equal(history[3].trace.rulesetVersion, 'uncompiled');
});

test('sessions reuse account ids without sharing ledger or sequences', async () => {
  const a = synthetic();
  const b = synthetic();
  const store = createStore({ prepare, processEvent });
  assert.deepEqual((await store.decide(a.payment(2))).body, { error: 'UNKNOWN_SESSION' });
  await Promise.all([store.decide(a.start), store.decide(b.start)]);
  assert.equal((await store.decide(a.payment(2, { amount: 70 }))).body.balance_after, 30);
  assert.equal((await store.decide(b.payment(2))).body.balance_after, 90);
});

test('early SESSION_END waits after disjoint gaps and earlier replies remain replayable', async () => {
  const night = synthetic({ gap_timeout_ms: 10 });
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const end = store.decide(night.event(8, 'SESSION_END'));
  const prior = night.payment(5);
  const payment = store.decide(prior);
  const original = await payment;
  assert.equal(original.body.balance_after, 90);
  assert.equal((await end).body.decision, 'ACK');
  assert.deepEqual(store.sessions.get(night.start.session_id).history.map(record => record.seq), [1, 5, 8]);
  for (const sequence of [2, 3, 4, 6, 7]) {
    assert.deepEqual((await store.decide(night.payment(sequence))).body, { error: 'STALE_SEQ' });
  }
  assert.strictEqual(await store.decide(prior), original);
});

test('retry identity preserves deep field order independence, array order, and optional field presence', async () => {
  const night = synthetic();
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const event = { ...night.payment(2), memo: null, extra: { b: [1, 2], a: { x: 1 } } };
  const original = await store.decide(event);
  assert.strictEqual(await store.decide({ ...event, extra: { a: { x: 1 }, b: [1, 2] } }), original);
  assert.deepEqual((await store.decide({ ...event, extra: { ...event.extra, b: [2, 1] } })).body, {
    error: 'PAYLOAD_MISMATCH',
  });
  const { memo, ...omitted } = event;
  assert.deepEqual((await store.decide(omitted)).body, { error: 'PAYLOAD_MISMATCH' });
});

test('a known pending or completed sequence rejects differences before event validation', async () => {
  const night = synthetic();
  const store = createStore({ prepare, processEvent });
  await store.decide(night.start);
  const event = night.payment(3);
  const original = store.decide(event);
  const mismatch = { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };

  assert.deepEqual(await store.decide({ ...event, amount: 0 }), mismatch);
  assert.deepEqual(await store.decide(night.payment(2, { amount: 0 })),
    { status: 400, body: { error: 'INVALID_FIELD' } });
  assert.deepEqual(await store.decide({ ...event, seq: '3' }),
    { status: 400, body: { error: 'INVALID_FIELD' } });
  assert.deepEqual(await store.decide({ ...event, session_id: 'unknown-session' }),
    { status: 400, body: { error: 'UNKNOWN_SESSION' } });
  assert.equal((await store.decide(night.payment(2))).body.balance_after, 90);
  assert.equal((await original).body.balance_after, 80);
  assert.deepEqual(await store.decide({ ...event, type: 'NOT_AN_EVENT' }), mismatch);
  assert.deepEqual(await store.decide({ ...event, memo: null }), mismatch);
  assert.strictEqual(store.decide(event), original);
});

for (const corrected of [true, false]) {
  test('an invalid gap filler and failed update do not corrupt later history, correction ' + corrected, async () => {
    const night = synthetic({ gap_timeout_ms: 25 });
    const store = createStore({ prepare, processEvent });
    await store.decide(night.start);
    const fourth = store.decide(night.payment(4, { amount: 30 }));
    const failed = night.event(3, 'RULES_UPDATE', { rules: {
      ...night.defaultRules, rules: [{ id: 'bad', priority: 1, enabled: true, text: '' }],
    } });
    const third = store.decide(failed);
    assert.strictEqual(store.decide(failed), third);
    const fields = { customer: night.customer, device_id: 'D-1', geo: 'Dhaka' };
    const login = night.event(2, 'LOGIN', { ...fields, success: false });
    assert.deepEqual((await store.decide(night.event(2, 'LOGIN', fields))).body, { error: 'MISSING_FIELD' });
    if (corrected) assert.equal((await store.decide(login)).body.decision, 'ACK');
    assert.equal((await third).status, 422);
    assert.equal((await fourth).body.balance_after, 70);
    if (!corrected) assert.deepEqual((await store.decide(login)).body, { error: 'STALE_SEQ' });

    const rules = { ...night.defaultRules, version: 'successful', rules: [{
      id: 'new', priority: 1, enabled: true,
      text: 'If the number of failed logins in the last 20 minutes is at least 1, hold it as mule activity and keep checking the rest.',
    }] };
    assert.equal((await store.decide(night.event(5, 'RULES_UPDATE', { rules }))).body.decision, 'ACK');
    const sixth = (await store.decide(night.payment(6, { amount: 60 }))).body;
    assert.equal(sixth.decision, corrected ? 'HOLD' : 'APPROVE');
    assert.equal(sixth.balance_after, 10);
    assert.equal(sixth.facts['f.failed_logins_20m'], corrected ? 1 : 0);
    assert.strictEqual(await store.decide(failed), await third);
  });
}

'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp } = require('../src/server');
const { processEvent } = require('../src/pipeline');
const { send } = require('../tools/http');
const { replay } = require('../tools/replay');
const fixture = require('../fixtures/night0.json');

test('Night 0 matches the given HTTP fixture and verifies the stored ledger and trace', async t => {
  let session;
  const server = createApp({
    processEvent(currentSession, record) {
      session = currentSession;
      return processEvent(currentSession, record);
    },
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  assert.equal(await replay(fixture, event => send(event, baseUrl)), fixture.deliveries.length);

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

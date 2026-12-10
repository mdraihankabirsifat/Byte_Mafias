'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp } = require('../src/server');
const fixture = require('../Edge Cases/Night_Watch_Curated_Executable_Edge_Cases.json');

const cases = [
  'EDGE-FRAUD-VERDICT', 'EDGE-WINDOW-BOUNDARY', 'EDGE-CARD-INCLUSION', 'EDGE-FREEZE-INCOMING',
];

for (const name of cases) {
  test('HTTP fixture ' + name, async t => {
    const night = fixture.find(entry => entry.night === name);
    assert.ok(night, 'fixture night exists');
    const server = createApp().listen(0, '127.0.0.1');
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/decide';

    const previous = new Map();
    for (const delivery of night.deliveries) {
      const payload = JSON.stringify(delivery.event);
      const response = await fetch(endpoint, { method: 'POST', body: payload, signal: AbortSignal.timeout(8000) });
      const body = await response.json();
      const label = delivery.event.type + ' seq ' + delivery.event.seq;
      assert.equal(response.status, delivery.status, label);
      const { explanation, ...actual } = body;
      const { explanation: _expectedExplanation, ...expected } = delivery.body;
      if ('balance_after' in expected) assert.equal(typeof explanation, 'string', label);

      if (name === 'EDGE-FREEZE-INCOMING' &&
          (delivery.event.type === 'SALARY_CREDIT' || expected.reason_codes.includes('ACCOUNT_FROZEN'))) {
        if ('facts' in actual) assert.deepEqual(actual.facts, {}, label);
        delete actual.facts;
        delete expected.facts;
      }
      assert.deepEqual(actual, expected, label);

      if (previous.has(payload)) {
        assert.deepEqual(body, previous.get(payload), label + ' preserves the complete original response');
      } else {
        previous.set(payload, body);
      }
    }
  });
}

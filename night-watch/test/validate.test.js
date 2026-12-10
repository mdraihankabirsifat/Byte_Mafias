'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validate, normalize } = require('../src/validate');
const { synthetic } = require('../tools/http');

const night = synthetic();
const session = { accounts: new Map(night.start.config.accounts.map(account =>
  [account.account_id, { customerId: account.customer_id }])) };
const base = night.payment(2);
const cases = [
  ['non-object', [], 'MALFORMED_JSON'],
  ['unknown type', { ...base, type: 'FAKE' }, 'UNKNOWN_TYPE'],
  ['missing type', { ...base, type: null }, 'MISSING_FIELD'],
  ['wrong type shape', { ...base, type: { toString: 0 } }, 'INVALID_FIELD'],
  ['null customer', { ...base, customer: null }, 'MISSING_FIELD'],
  ['missing customer id', { ...base, customer: { ...base.customer, id: null } }, 'MISSING_FIELD'],
  ['wrong segment', { ...base, customer: { ...base.customer, segment: 'STUDENTS' } }, 'INVALID_FIELD'],
  ['wrong verdict', night.event(2, 'ANALYST_VERDICT', { verdict: 'LATE', ref_seq: 1 }), 'INVALID_FIELD'],
  ['bad rail', { ...base, rail: 'OTHER' }, 'INVALID_FIELD'],
  ['unsafe amount', { ...base, amount: Number.MAX_SAFE_INTEGER + 1 }, 'INVALID_FIELD'],
  ['large amount', { ...base, amount: 5000000000 }, null],
  ['null memo', { ...base, memo: null }, null],
  ['missing first_seen key', { ...base, counterparty: { ...base.counterparty, first_seen: undefined } }, 'INVALID_FIELD'],
  ['null first_seen', base, null],
  ['invalid first_seen day', { ...base, counterparty: { ...base.counterparty, first_seen: '2026-02-30' } }, 'INVALID_FIELD'],
  ['unknown source account', { ...base, account_id: 'other' }, 'UNKNOWN_ACCOUNT'],
  ['unknown internal receiver', { ...base, rail: 'INTERNAL' }, 'UNKNOWN_ACCOUNT'],
  ['account owner mismatch', { ...base, customer: night.other }, 'INVALID_FIELD'],
  ['wrong offset', { ...base, ts: base.ts.replace('+06:00', 'Z') }, 'INVALID_FIELD'],
];
for (const [name, event, code] of cases) {
  test(name, () => assert.equal(validate(event, session), code));
}
test('the first_seen key is required even when its value may be null', () => {
  const event = structuredClone(base);
  delete event.counterparty.first_seen;
  assert.equal(validate(event, session), 'MISSING_FIELD');
});
test('unknown fields are ignored by normalized events', () => {
  const event = { ...base, agent_id: 'not a cash-out', surprise: 'ignored' };
  assert.equal(validate(event, session), null);
  assert.deepEqual(normalize(event), base);
});

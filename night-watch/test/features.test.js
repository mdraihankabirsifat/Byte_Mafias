'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compute, factsFor } = require('../src/features');
const { features } = require('../src/keywords');
const { parseTimestamp } = require('../src/timeutil');

const ts = parseTimestamp('2026-12-11T00:00:30+06:00');
const base = {
  account_id: 'A-1', card_id: 'C-01', device_id: 'D-1', agent_id: 'Agent',
  amount: 100, success: false, memo: 'previous', method: 'SMS_OTP',
  new_device_id: 'D-2', geo: 'Dhaka',
  customer: { id: 'C-1', avg_monthly_out: 300, home_geo: 'Dhaka' },
  counterparty: { account_id: 'X-1', first_seen: null },
};
function record(event, seconds = ts) {
  return { ts: seconds, type: event.type, event };
}

test('the 45-minute failed-login window is inclusive and customer-scoped', () => {
  const event = { ...base, type: 'TRANSFER' };
  const login = { ...base, type: 'LOGIN' };
  const edge = record(login, ts - 45 * 60);
  const history = [
    record(login, ts - 46 * 60),
    record(login, ts - 45 * 60 - 1),
    record({ ...login, customer: { id: 'another-customer' } }, ts - 60),
    record({ ...login, success: true }, ts - 30),
  ];
  assert.equal(compute('f.failed_logins_45m', history, event, { ts }), 0);
  assert.equal(compute('f.failed_logins_45m', [...history, edge], event, { ts }), 1);
  assert.equal(compute('f.failed_logins_45m', [...history, edge], event, { ts: ts + 1 }), 0);
});

test('card maximum includes the current card and card count uses earlier activity only', () => {
  const event = { ...base, type: 'CARD_TXN', amount: 6000 };
  const otherCard = record({ ...event, card_id: 'C-02', amount: 30000 }, ts - 60);
  const tooOld = record({ ...event, amount: 20000 }, ts - 120 * 60 - 1);
  const history = [otherCard, tooOld];
  assert.equal(compute('f.card_max_120m', history, event, { ts }), 6000);
  assert.equal(compute('f.card_count_10m', history, event, { ts }), 0);

  const earlierMax = record({ ...event, amount: 8000 }, ts - 120 * 60);
  const earlierCount = record({
    ...event, account_id: 'another-account', customer: { id: 'another-customer' }, amount: 200,
  }, ts - 10 * 60);
  assert.equal(compute('f.card_max_120m', [...history, earlierMax, earlierCount], event, { ts }), 8000);
  assert.equal(compute('f.card_count_10m', [...history, earlierMax, earlierCount], event, { ts }), 1);
});
function empty(recipe) {
  return ['sum', 'count', 'distinct'].includes(recipe.operation) ? 0 : null;
}
function one(recipe, current) {
  if (recipe.operation === 'sum') return current.amount;
  if (recipe.operation === 'max') return current.amount;
  if (recipe.operation === 'last') return current[recipe.value];
  if (recipe.operation === 'since') return 0;
  return 1;
}

for (const [name, recipe] of Object.entries(features)) {
  const type = name === 'f.mins_since_login' ? 'LOGIN' : recipe.types[0];
  const current = { ...base, type, success: name === 'f.mins_since_login', amount: name === 'f.dev_big_60m' ? 10000 : 100 };
  test(name + ' resolves missing without its identifying key', () => {
    assert.equal(compute(name, [record(current)], { type }, { ts }), null);
  });
  test(name + ' includes or excludes the current event as specified', () => {
    assert.equal(compute(name, [], current, { ts }), recipe.includeCurrent ? one(recipe, current) : empty(recipe));
  });
  test(name + ' includes earlier records exactly at t', () => {
    assert.equal(compute(name, [record(current)], current, { ts }),
      recipe.operation === 'sum' && recipe.includeCurrent ? current.amount * 2 : one(recipe, current));
  });
  test(name + ' ignores other keys and unrelated event types', () => {
    const [field, child] = recipe.key.split('.');
    const different = {
      ...current, [field]: child ? { ...current[field], [child]: 'unrelated' } : 'unrelated',
    };
    const unrelated = { ...current, type: 'SESSION_END' };
    const history = [record(different, ts - 2), record(unrelated, ts - 1)];
    assert.equal(compute(name, history, current, { ts }),
      recipe.includeCurrent ? one(recipe, current) : empty(recipe));
  });
  if (recipe.minutes !== null) {
    test(name + ' includes t-W and excludes t-W-1', () => {
      const right = ts - recipe.minutes * 60;
      assert.equal(compute(name, [record(current, right - 1)], current, { ts }),
        recipe.includeCurrent ? one(recipe, current) : empty(recipe));
      assert.equal(compute(name, [record(current, right)], current, { ts }),
        recipe.operation === 'sum' && recipe.includeCurrent ? current.amount * 2 : one(recipe, current));
    });
  }
}

test('distinct agent identities retain type and ignore records without an agent', () => {
  const current = { ...base, type: 'MFS_CASHOUT', agent_id: '1' };
  const history = [
    record({ ...current, agent_id: 1 }, ts - 1),
    record({ ...current, agent_id: null }, ts - 5),
    record({ ...current, account_id: 'another', agent_id: 'ignored' }, ts - 10),
  ];
  assert.equal(compute('f.agents_90m', history, current, { ts }), 2);
});

test('outgoing count includes declined history, excludes mismatched identifiers and the current event', () => {
  const current = { ...base, type: 'TRANSFER' };
  const history = [
    { ...record({ ...current, type: 'CARD_TXN' }, ts - 600), response: { decision: 'DECLINE' } },
    record({ ...current, type: 'BILL_PAY', account_id: 'unrelated' }, ts - 60),
    record({ ...current, type: 'SALARY_CREDIT' }, ts - 20),
    record(current, ts - 601),
    record(current, ts + 1),
  ];
  assert.equal(compute('f.out_count_10m', history, current, { ts }), 1);
});

test('last memo follows the latest event even if its memo was absent', () => {
  const current = { ...base, type: 'TRANSFER' };
  const history = [record(current, ts - 120), record({ ...current, memo: null }, ts - 60)];
  assert.equal(compute('f.last_memo', history, current, { ts }), null);
});

test('all built-ins, epoch time, and facts projection', () => {
  const event = { ...base, type: 'TRANSFER', counterparty: { account_id: 'X-1', first_seen: '2026-12-10' } };
  const history = [
    record({ ...base, type: 'BENEFICIARY_ADD', beneficiary: { account_id: 'X-1' } }, ts - 120),
    record({ ...base, type: 'BENEFICIARY_ADD', beneficiary: { account_id: 'X-2' } }, ts - 20),
  ];
  const expected = {
    'account.balance': 9000, 'txn.hour': 0, 'txn.geo_is_home': true,
    'txn.amount_pct_of_monthly_avg': 33, 'counterparty.is_new': false,
    'counterparty.first_seen_days': 1, 'counterparty.confirmed_fraud': true,
    'counterparty.mins_since_beneficiary_add': 2,
  };
  const ctx = { ts, available: 9000n, confirmedFraudPayees: new Set(['X-1']) };
  assert.deepEqual(factsFor([...Object.keys(expected), 'event.amount', 'not_listed'], history, event, ctx), expected);
  assert.equal(compute('event.memo', [], { ...event, memo: '' }, ctx), '');
  assert.equal(compute('account.balance', [], { ...event, type: 'SALARY_CREDIT' }, ctx), null);
  assert.equal(compute('counterparty.confirmed_fraud', [], { ...event, type: 'CARD_TXN' }, ctx), null);
});

test('published sender variants distinguish the earlier population from the current transfer', () => {
  const current = { ...base, type: 'TRANSFER' };
  const history = [
    record({ ...current, account_id: 'A-2' }, ts - 15 * 60),
    record({ ...current, account_id: 'A-3' }, ts - 20 * 60),
    record({ ...current, account_id: 'A-4' }, ts - 45 * 60),
    record({ ...current, counterparty: { account_id: 'X-OTHER' } }, ts - 1),
  ];
  assert.equal(compute('f.senders_15m', history, current, { ts }), 2);
  assert.equal(compute('f.cp_senders_30m', history, current, { ts }), 3);
  assert.equal(compute('f.payers_60m', history, current, { ts }), 3);
  assert.equal(compute('f.senders_to_cp_60m', history, current, { ts }), 4);
});

test('official customer and device features use the published event types and keys', () => {
  const current = { ...base, type: 'TRANSFER' };
  const history = [
    record({ ...current, amount: 10000 }, ts - 100),
    record({ ...current, type: 'LOGIN', amount: 22 }, ts - 90),
    record({ ...current, type: 'MFS_CASHOUT', amount: 11000 }, ts - 80),
    record({ ...current, type: 'CARD_TXN', amount: 12000 }, ts - 70),
    record({ ...current, type: 'LOGIN', customer: { id: 'C-2' }, amount: 10 }, ts - 60),
    record({ ...current, type: 'TRANSFER', device_id: 'another' }, ts - 50),
    record({ ...current, type: 'LOGIN', device_id: 'another', amount: null }, ts - 40),
  ];
  assert.equal(compute('f.cust_amt_60m', history, current, { ts }), 10122);
  assert.equal(compute('f.dev_big_60m', history, current, { ts }), 2);
  assert.equal(compute('f.dev_people_60m', history, current, { ts }), 2);
  assert.equal(compute('f.devices_60m', history, current, { ts }), 2);
  assert.equal(compute('f.device_customers_60m', history, current, { ts }), null);
});

test('sums and ratios derived from safe input amounts keep exact integers beyond the safe range', () => {
  const event = { ...base, type: 'TRANSFER', amount: Number.MAX_SAFE_INTEGER,
    customer: { ...base.customer, avg_monthly_out: 0 } };
  const history = [record({ ...event, amount: 2 }, ts - 1)];
  assert.equal(compute('f.out_sum_30m_inc', history, event, { ts }), 9007199254740993n);
  assert.equal(compute('txn.amount_pct_of_monthly_avg', history, event, { ts }), 900719925474099100n);
});

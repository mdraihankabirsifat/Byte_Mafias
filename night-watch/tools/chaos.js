'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { send, synthetic } = require('./http');

async function expect(event, status = 200, code) {
  const result = await send(event);
  assert.equal(result.status, status, JSON.stringify(result.body));
  if (code) assert.deepEqual(result.body, { error: code });
  assert.ok(result.ms < 8000);
  return result;
}

async function disorder() {
  const { start, event, payment } = synthetic();
  await expect(start);
  const pending = expect(payment(4));
  await delay(30);
  const duplicate = expect(payment(4));
  await expect(payment(4, { memo: 'different payload' }), 409, 'PAYLOAD_MISMATCH');
  const third = expect(payment(3));
  await delay(30);
  await expect(payment(2));
  const [first, second, prior] = await Promise.all([pending, duplicate, third]);
  assert.deepEqual(first.body, second.body);
  assert.equal(prior.body.balance_after, 80);
  assert.equal(first.body.balance_after, 70);
  const gap = await expect(payment(6));
  assert.ok(gap.ms >= 1400 && gap.ms < 8000);
  await delay(4050);
  await expect(payment(5), 409, 'STALE_SEQ');
  await expect(event(7, 'SESSION_END'));
}

async function rushAndIsolation() {
  const nights = Array.from({ length: 20 }, () => synthetic());
  await Promise.all(nights.map(night => expect(night.start)));
  const rush = nights[0];
  const arrivals = Array.from({ length: 30 }, (_, index) => 31 - index);
  const others = nights.slice(1).map(night => expect(night.payment(2)));
  const [results, isolated] = await Promise.all([
    Promise.all(arrivals.map(seq => expect(rush.payment(seq)))),
    Promise.all(others),
  ]);
  for (const result of isolated) assert.equal(result.body.balance_after, 90);
  let balance = 100;
  for (const { body } of results.reverse()) {
    if (body.decision === 'APPROVE' || body.decision === 'HOLD') balance -= 10;
    else assert.deepEqual(body.reason_codes, ['INSUFFICIENT_FUNDS']);
    assert.equal(body.balance_after, balance);
    assert.ok(balance >= 0);
  }
  assert.equal(balance, 0);
}

async function allTypes() {
  const { start, event, payment, customer, other, defaultRules } = synthetic();
  const payee = { account_id: 'A-OTHER', bank: 'Byte City', name: 'Recipient' };
  const money = { customer, account_id: start.config.accounts[0].account_id, amount: 10 };
  await expect(start);
  await expect(event(2, 'LOGIN', { customer, device_id: 'device', geo: 'Dhaka', success: true }));
  await expect(event(3, 'DEVICE_CHANGE', { customer, old_device_id: 'old', new_device_id: 'device' }));
  await expect(event(4, 'PASSWORD_RESET', { customer, device_id: 'device', method: 'SMS_OTP' }));
  await expect(event(5, 'SIM_SWAP', { customer }));
  await expect(event(6, 'BENEFICIARY_ADD', { customer, beneficiary: payee }));
  await expect(event(7, 'SALARY_CREDIT', { ...money, source: 'Employer' }));
  await expect(event(8, 'REMITTANCE_IN', { ...money, source_country: 'MY' }));
  await expect(event(9, 'MFS_CASHOUT', { ...money, agent_id: 'Agent', geo: 'Dhaka' }));
  await expect(event(10, 'CARD_TXN', {
    ...money, card_id: 'Card', merchant: { id: 'Merchant', category: 'GROCERY', country: 'BD' }, entry_mode: 'POS',
  }));
  await expect(event(11, 'BILL_PAY', { ...money, biller_category: 'ELECTRICITY' }));
  await expect(payment(12, { rail: 'INTERNAL', counterparty: { ...payee, first_seen: null } }));
  await expect(event(13, 'ANALYST_VERDICT', { ref_seq: 12, verdict: 'FRAUD' }));
  await expect(event(14, 'RULES_UPDATE', { rules: { ...defaultRules, version: 'v2' } }));
  const result = await expect(payment(15, { customer: other, account_id: payee.account_id }));
  assert.equal(result.body.balance_after, 40);
  await expect(event(16, 'SESSION_END'));
}

async function errors() {
  const { start, event, payment, defaultRules } = synthetic();
  await expect(payment(2), 400, 'UNKNOWN_SESSION');
  await expect(start);
  await expect('{', 400, 'MALFORMED_JSON');
  await expect(payment(2, { type: 'TYPO' }), 400, 'UNKNOWN_TYPE');
  await expect(payment(2, { amount: null }), 400, 'MISSING_FIELD');
  await expect(payment(2, { amount: 0.5 }), 400, 'INVALID_FIELD');
  await expect(payment(2, { account_id: 'missing' }), 400, 'UNKNOWN_ACCOUNT');
  await expect(payment(2));
  await expect(payment(2, { amount: 20 }), 409, 'PAYLOAD_MISMATCH');
  await expect(payment(2));
  const failed = event(3, 'RULES_UPDATE', {
    rules: { ...defaultRules, rules: [{ id: 'bad', priority: 1, enabled: true, text: '' }] },
  });
  await expect(failed, 422, 'COMPILATION_FAILED');
  await expect(failed, 422, 'COMPILATION_FAILED');
  await expect(payment(3), 409, 'PAYLOAD_MISMATCH');
  await expect(payment(4));
}

async function main() {
  await Promise.all([disorder(), rushAndIsolation(), allTypes(), errors()]);
  console.log('Chaos passed: 15 event types, error recovery, duplicates, gaps, 30-request rush and 20 isolated sessions.');
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

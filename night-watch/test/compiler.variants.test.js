'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compile, CompileError } = require('../src/compiler');

const L = (fact, op, value) => ({ fact, op, value });
const all = (...leaves) => ({ all: leaves });
const any = (...leaves) => ({ any: leaves });
const not = condition => ({ not: condition });
const eq = (fact, value) => L(fact, 'eq', value);
const gte = (fact, value) => L(fact, 'gte', value);
const missing = fact => L(fact, 'is_missing', null);

const cases = [
  ['the amount is at least 7000 Taka', gte('event.amount', 7000)],
  ['the amount is more than -5', L('event.amount', 'gt', -5)],
  ['the amount is less than 500', L('event.amount', 'lt', 500)],
  ['the amount is no more than 100 Taka', L('event.amount', 'lte', 100)],
  ['the amount is 555 Taka or more', gte('event.amount', 555)],
  ['the Dhaka clock hour is 3 or less', L('txn.hour', 'lte', 3)],
  ['the memo equals " Cash  and বোনাস "', eq('event.memo', ' Cash  and বোনাস ')],
  ['the merchant country is something other than "BD"', L('event.merchant.country', 'neq', 'BD')],
  ['the payee name is not equal to "Byte City"', L('event.counterparty.name', 'neq', 'Byte City')],
  ['the transfer rail is one of these: NPSB, BEFTN and RTGS', L('event.rail', 'in', ['NPSB', 'BEFTN', 'RTGS'])],
  ['the merchant country is none of these: "BD"', L('event.merchant.country', 'not_in', ['BD'])],
  ['the memo contains any of these, ignoring case: "Cash", "বোনাস", ""', L('event.memo', 'contains_any', ['Cash', 'বোনাস', ''])],
  ['the memo is one of an empty list of values, which is never true', L('event.memo', 'in', [])],
  ['the memo is none of an empty list of values, which is always true', L('event.memo', 'not_in', [])],
  ['all of an empty list of conditions are met, which is always true', all()],
  ['any of an empty list of conditions are met, which is never true', any()],
  ['the memo is missing or null', missing('event.memo')],
  ['whether the payee is new equals the number 1', eq('counterparty.is_new', 1)],
  ['the amount equals the string "7000"', eq('event.amount', '7000')],
  ['the customer is elderly', eq('event.customer.segment', 'ELDERLY')],
  ['aged 60 or more', eq('event.customer.age_band', '60+')],
  ['sent by RTGS', eq('event.rail', 'RTGS')],
  ['the card was used at a point of sale', eq('event.entry_mode', 'POS')],
  ['the analyst verdict is legitimate', eq('event.verdict', 'LEGIT')],
  ['it is a beneficiary add', eq('event.type', 'BENEFICIARY_ADD')],
  ['it is not the case that both the amount is at least 200 and the memo is missing or null',
    not(all(gte('event.amount', 200), missing('event.memo')))],
  ['either the amount is at least 8000 or both the payee is new and the Dhaka hour is less than 4',
    any(gte('event.amount', 8000), all(eq('counterparty.is_new', true), L('txn.hour', 'lt', 4)))],
  ['three things: the customer id is "C-44", the source account is "A-18", and the home district is "Dhaka"',
    all(eq('event.customer.id', 'C-44'), eq('event.account_id', 'A-18'), eq('event.customer.home_geo', 'Dhaka'))],
  ['any one of these: the device id is "D-1", the cash-out agent is "D-2", or the card id is "D-3"',
    any(eq('event.device_id', 'D-1'), eq('event.agent_id', 'D-2'), eq('event.card_id', 'D-3'))],
  ['both the account age is at least 600 days and (either the days inactive is more than 200 or (both the event city is "Dhaka" and the available balance is at least 2000))',
    all(gte('event.customer.account_age_days', 600), any(L('event.customer.last_active_days', 'gt', 200),
      all(eq('event.geo', 'Dhaka'), gte('account.balance', 2000))))],
  ['the risk score is at least 30', gte('unknown.feature', 30)],
  ['the number of outgoing payments from the same account in the 50 minutes before this one is at least 2',
    gte('unknown.feature', 2)],
  ['all of these: the percentage of the monthly average is at least 400, the average monthly outgoing amount is at least 200, and whether the location is home equals false',
    all(gte('txn.amount_pct_of_monthly_avg', 400), gte('event.customer.avg_monthly_out', 200), eq('txn.geo_is_home', false))],
  ['both days since the payee was first paid is less than 3 and the minutes since the payee was added as a beneficiary is 5 or less',
    all(L('counterparty.first_seen_days', 'lt', 3), L('counterparty.mins_since_beneficiary_add', 'lte', 5))],
  ['both the payee has been confirmed as fraud and the payee account is "X-16"',
    all(eq('counterparty.confirmed_fraud', true), eq('event.counterparty.account_id', 'X-16'))],
  ['all of these: the first payment date is null, the payee bank is "Byte City", and the merchant id is "M-1"',
    all(eq('event.counterparty.first_seen', null), eq('event.counterparty.bank', 'Byte City'), eq('event.merchant.id', 'M-1'))],
  ['any of these: the merchant category is "BOOKS", the biller category is "GAS", or the salary source is "ABC"',
    any(eq('event.merchant.category', 'BOOKS'), eq('event.biller_category', 'GAS'), eq('event.source', 'ABC'))],
  ['all of these: the remittance source country is "MY", login success is false, and the old device is "D-old"',
    all(eq('event.source_country', 'MY'), eq('event.success', false), eq('event.old_device_id', 'D-old'))],
  ['any of these: the new device is "D-new", the password reset method is "CALL_CENTER", or the beneficiary account is "X-2"',
    any(eq('event.new_device_id', 'D-new'), eq('event.method', 'CALL_CENTER'), eq('event.beneficiary.account_id', 'X-2'))],
  ['all of these: the beneficiary bank is "Byte City", the beneficiary name is "Saved", and the verdict reference sequence is 4',
    all(eq('event.beneficiary.bank', 'Byte City'), eq('event.beneficiary.name', 'Saved'), eq('event.ref_seq', 4))],
  ['the number of distinct cash-out agents from the same account in the 90 minutes before this one is at least 3',
    gte('f.agents_90m', 3)],
  ['the number of bill payments in the 20 minutes before this one is at least 4', gte('f.bills_20m', 4)],
  ['all of these: the number of card payments in the last 30 minutes is at least 2, the number of card payments in the last 5 minutes is at least 1, and the number of card payments in the last 10 minutes is more than 4',
    all(gte('f.card_30m', 2), gte('f.card_cnt_5m', 1), L('f.card_count_10m', 'gt', 4))],
  ['all of these: the largest card payment in the last 120 minutes is at least 2000, the largest card payment in the last 30 minutes is at least 3000, and the number of card payments in the last 15 minutes is at least 2',
    all(gte('f.card_max_120m', 2000), gte('f.card_max_30m', 3000), gte('f.card_txn_15m', 2))],
  ['both the number of cash-outs by the customer in the last 60 minutes is at least 7 and the largest cash-out in the last 45 minutes is at least 1000',
    all(gte('f.cash_count_60m', 7), gte('f.cash_max_45m', 1000))],
  ['both the number of cash-outs in the last 10 minutes is at least 2 and the number of different sending accounts to this payee in the last 30 minutes including this transfer is at least 3',
    all(gte('f.cashouts_10m', 2), gte('f.cp_senders_30m', 3))],
  ['the total amount of transfers or logins of the same customer in the last 60 minutes is at least 1000', gte('f.cust_amt_60m', 1000)],
  ['the number of transfers or cash-outs of at least 10000 from the same device in the last 60 minutes is at least 3',
    gte('f.dev_big_60m', 3)],
  ['both the number of failed logins on the same device in the last 30 minutes is at least 2 and the number of different customers on the same device in the last 60 minutes is at least 3',
    all(gte('f.dev_fail_30m', 2), gte('f.dev_people_60m', 3))],
  ['the number of earlier logins of the same customer in the 45 minutes before this event whose success is false is at least 2',
    gte('f.failed_logins_45m', 2)],
  ['the number of earlier logins of the same device whose success equals false in the last 30 minutes is at least 2',
    gte('f.dev_fail_30m', 2)],
  ['the number of earlier card payments of the same card whose merchant country is "BD" in the 10 minutes before this event is at least 2',
    gte('unknown.feature', 2)],
  ['both the number of distinct devices used for login in the last 60 minutes is at least 2 and the number of failed logins in the last 25 minutes is at least 3',
    all(gte('f.devices_60m', 2), gte('f.failed_25m', 3))],
  ['all of these: the number of failed logins in the last 20 minutes is at least 1, the number of failed logins in the last 30 minutes is at least 2, the number of failed logins in the last 45 minutes is at least 3, and the number of failed logins in the last 60 minutes is at least 4',
    all(gte('f.failed_logins_20m', 1), gte('f.failed_logins_30m', 2), gte('f.failed_logins_45m', 3), gte('f.failed_logins_60m', 4))],
  ['all of these: the latest transfer memo is "old", the latest transfer or cash-out memo is "other", and the last reset method is "SMS_OTP"',
    all(eq('f.last_memo', 'old'), eq('f.last_out_memo', 'other'), eq('f.last_reset_method', 'SMS_OTP'))],
  ['all of these: the minutes since device change is 10 or less, the minutes since failed login is 7 or less, and the minutes since successful login is 13 or less',
    all(L('f.mins_since_device_change', 'lte', 10), L('f.mins_since_fail', 'lte', 7), L('f.mins_since_login', 'lte', 13))],
  ['all of these: the minutes since last outgoing payment is at least 30, the minutes since password reset is at least 12, and the minutes since SIM swap is at least 9',
    all(gte('f.mins_since_out', 30), gte('f.mins_since_reset', 12), gte('f.mins_since_sim_swap', 9))],
  ['both the new device in the last device change is "D-4" and the number of outgoing payments in the last 60 minutes is at least 2',
    all(eq('f.new_device', 'D-4'), gte('f.out_cnt_60m', 2))],
  ['all of these: the number of outgoing payments in the last 10 minutes is at least 2, the number of outgoing payments in the last 15 minutes is at least 3, the number of outgoing payments in the last 20 minutes is at least 4, the number of outgoing payments in the last 25 minutes is at least 5, and the number of outgoing payments in the last 30 minutes is at least 6',
    all(gte('f.out_count_10m', 2), gte('f.out_count_15m', 3), gte('f.out_count_20m', 4), gte('f.out_count_25m', 5), gte('f.out_count_30m', 6))],
  ['both the total transferred to new payees in the last 90 minutes is at least 5000 and the sum of outgoing payments in the last 30 minutes including this event is at least 2000',
    all(gte('f.out_new_sum_90m', 5000), gte('f.out_sum_30m_inc', 2000))],
  ['all of these: the total outgoing amount in the last 15 minutes is at least 200, the total outgoing amount in the last 30 minutes is at least 300, the total outgoing amount in the last 60 minutes is at least 600, and the total outgoing amount in the last 90 minutes is at least 900',
    all(gte('f.out_sum_15m', 200), gte('f.out_sum_30m', 300), gte('f.out_sum_60m', 600), gte('f.out_sum_90m', 900))],
  ['all of these: the number of earlier distinct senders in the last 60 minutes is at least 2, the number of distinct senders in the last 15 minutes including this one is at least 2, and the number of distinct senders in the last 60 minutes including this one is at least 2',
    all(gte('f.payers_60m', 2), gte('f.senders_15m', 2), gte('f.senders_to_cp_60m', 2))],
  ['it is not the case that (both the number of small card payments in the last 10 minutes is at least 2 and (either the largest transfer in the last 60 minutes is at least 10000 or (both the memo is missing or null and the amount is more than 12)))',
    not(all(gte('f.small_card_10m', 2), any(gte('f.tr_max_60m', 10000), all(missing('event.memo'), L('event.amount', 'gt', 12)))))],
];

const outcomes = [
  ['approve it with no fraud reason', 'APPROVE', 'NONE', false],
  ['decline it as an account takeover and freeze the account', 'DECLINE', 'ACCOUNT_TAKEOVER', true],
  ['hold it for the analysts as mule activity', 'HOLD', 'MULE_ACTIVITY', false],
  ['hold it as a social engineering scam', 'HOLD', 'SOCIAL_ENGINEERING_SCAM', false],
  ['decline it as card testing', 'DECLINE', 'CARD_TESTING', false],
  ['decline it as a dormant reactivation', 'DECLINE', 'DORMANT_REACTIVATION', false],
];

function request(text) {
  return {
    version: 'variants', default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'V', priority: 1, enabled: true, text }],
  };
}

for (const [index, [phrase, when]] of cases.entries()) {
  const [outcome, decision, reason, freeze] = outcomes[index % outcomes.length];
  const stop = index % 3 === 1;
  const stopPhrase = stop ? "don't check any further rules" : 'keep checking the rest';
  const text = index % 2
    ? outcome + ' when ' + phrase + '. ' + stopPhrase + '.'
    : 'If ' + phrase + ', then ' + outcome + ', and ' + stopPhrase + '.';
  test('spoken variant ' + (index + 1) + ': ' + phrase, async () => {
    const result = await compile(request(text), {
      fallback: async () => assert.fail('Ordinary spoken rule needed a fallback: ' + text),
    });
    assert.deepEqual(result.rules[0], { id: 'V', priority: 1, enabled: true, when, then: { decision, reason, freeze }, stop });
  });
}

test('a disabled rule cannot trigger model fallback or fail a ruleset', async () => {
  const ruleset = request('If the amount is at least 12, approve it with no fraud reason and keep checking the rest.');
  ruleset.rules.unshift({
    id: 'disabled', priority: 0, enabled: false,
    text: 'If the internal trust index is at least 93, decline it as mule activity and keep checking the rest.',
  });
  const result = await compile(ruleset, { fallback: async () => assert.fail('Disabled rule used fallback') });
  assert.deepEqual(result.rules.map(rule => rule.id), ['V']);
});

test('invalid model output retries once and successful translation is cached', async () => {
  const ruleset = request('Unusual but meaningful phrasing for fallback retry.');
  let calls = 0;
  const fallback = async (_text, deadline, correction) => {
    assert.ok(deadline > 0);
    calls += 1;
    if (!correction) return { when: eq('f.invented_score', 0) };
    return { when: eq('event.amount', 2), then: { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: false }, stop: true };
  };
  const result = await compile(ruleset, { fallback });
  assert.equal(calls, 2);
  assert.deepEqual(await compile(ruleset, { fallback }), result);
  assert.equal(calls, 2);
});

test('compiler rejects when neither parse nor fallback fits the schema', async () => {
  let calls = 0;
  await assert.rejects(compile(request('Untranslatable.'), { fallback: async () => { calls += 1; return {}; } }), CompileError);
  assert.equal(calls, 2);
});

test('the compiler bounds a stuck fallback', async () => {
  await assert.rejects(compile(request('Hanging fallback response.'), {
    fallback: () => new Promise(() => {}),
    budgetMs: 20,
  }), CompileError);
});

for (const [conditions, when] of [
  ['the number of outgoing payments in the last 10 minutes is at least 2 and the amount is 7000',
    all(gte('f.out_count_10m', 2), eq('event.amount', 7000))],
  ['the number of outgoing payments in the last 10 minutes is at least 2 and the amount is at least 7000',
    all(gte('f.out_count_10m', 2), gte('event.amount', 7000))],
  ['the number of failed logins in the last 30 minutes is at least 2 and the memo is missing or null',
    all(gte('f.failed_logins_30m', 2), missing('event.memo'))],
  ['the customer segment is one of STUDENT and ELDERLY',
    L('event.customer.segment', 'in', ['STUDENT', 'ELDERLY'])],
]) {
  test('preserves the scope of ' + conditions, async () => {
    const text = 'If ' + conditions + ', hold it as mule activity. Keep checking the rest.';
    const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
    assert.deepEqual(result.rules[0].when, when);
  });
}

test('the deterministic compiler does not guess precedence for a bare mix of AND and OR', async () => {
  const text = 'If the amount is 1 and the memo is "x" or the amount is 2, hold it as mule activity and keep checking the rest.';
  const model = async () => { throw new CompileError('Ambiguous conditions'); };
  await assert.rejects(compile(request(text), { fallback: model }), CompileError);
});

test('nested comma-separated lists retain each element inside their comparison', async () => {
  const text = 'If both the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) ' +
    'from the same account in the 10 minutes before this one is at least 2 and either the memo contains any of these, ' +
    'ignoring case: "and decline it", "Café" or it is not the case that the customer segment is none of these: elderly, ' +
    'salaried, hold it as mule activity and keep checking the rest.';
  const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
  assert.deepEqual(result.rules[0].when, all(
    gte('f.out_count_10m', 2),
    any(L('event.memo', 'contains_any', ['and decline it', 'Café']),
      not(L('event.customer.segment', 'not_in', ['ELDERLY', 'SALARIED']))),
  ));
});

test('compiles a comma-delimited current-card qualifier and a separate earlier-card count', async () => {
  const text = 'If the largest card payment amount on this card in the 120 minutes before this event, ' +
    'including this one, is 6000 Taka or more, and the number of earlier card payments on this card in the ' +
    '10 minutes before this event is 0, hold it for the analysts as card testing, and keep checking the rest.';
  const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
  assert.deepEqual(result.rules[0].when, all(gte('f.card_max_120m', 6000), eq('f.card_count_10m', 0)));
  assert.deepEqual(result.rules[0].then, { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false });
  assert.equal(result.rules[0].stop, false);
});

for (const phrase of [
  'analysts have confirmed this payee as a fraudster',
  'this payee has been confirmed as fraud',
  'payee confirmed as fraud',
  'the payee is confirmed fraud',
  'the payee has been confirmed as fraud',
]) {
  test('compiles the published payee fact for “' + phrase + '”', async () => {
    const text = 'If ' + phrase + ', decline it as mule activity and keep checking the rest.';
    const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
    assert.deepEqual(result.rules[0].when, eq('counterparty.confirmed_fraud', true));
    assert.deepEqual(result.rules[0].then, { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false });
    assert.equal(result.rules[0].stop, false);
  });
}

for (const reason of ['as account takeover', 'as an account takeover']) {
  test('compiles the 45-minute failed-login rule ' + reason, async () => {
    const text = 'If the customer has failed to log in 1 or more times in the 45 minutes before this event, ' +
      'hold it for the analysts ' + reason + ', and keep checking the rest.';
    const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
    assert.deepEqual(result.rules[0].when, gte('f.failed_logins_45m', 1));
    assert.deepEqual(result.rules[0].then, { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false });
    assert.equal(result.rules[0].stop, false);
  });
}

for (const [subject, fact] of [
  ['the number of earlier card payments from the same account in the last 10 minutes', 'unknown.feature'],
  ['the number of earlier card payments on the same card in the last 10 minutes', 'f.card_count_10m'],
  ['the largest earlier same-card payment in the last 120 minutes excluding this payment', 'unknown.feature'],
  ['the largest card payment on the same card in the last 120 minutes including this payment', 'f.card_max_120m'],
  ['the number of different senders to the same payee in the last 30 minutes not counting this transfer', 'unknown.feature'],
  ['the number of different senders to the same payee in the last 60 minutes not counting this transfer', 'f.payers_60m'],
  ['the number of different senders to the same payee in the last 30 minutes including this transfer', 'f.cp_senders_30m'],
  ['the number of transfers or cash-outs of more than 10000 from the same device in the last 60 minutes', 'unknown.feature'],
  ['the number of transfers or cash-outs of at least 10000 from the same device in the last 60 minutes', 'f.dev_big_60m'],
  ['the number of small card payments below 100 in the last 10 minutes', 'unknown.feature'],
  ['the average outgoing amount in the last 10 minutes', 'unknown.feature'],
]) {
  test('resolves the exact historical recipe for ' + subject, async () => {
    const text = 'If ' + subject + ' is at least 1, hold it as mule activity and keep checking the rest.';
    const result = await compile(request(text), { fallback: async () => assert.fail('Unexpected model call') });
    assert.deepEqual(result.rules[0].when, gte(fact, 1));
  });
}

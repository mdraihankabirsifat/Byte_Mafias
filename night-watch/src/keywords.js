'use strict';

const features = {};
const keywords = {};
const outgoing = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const transfer = ['TRANSFER'];
const login = ['LOGIN'];
const cash = ['MFS_CASHOUT'];
const card = ['CARD_TXN'];
const account = 'account_id';
const customer = 'customer.id';
const device = 'device_id';
const payee = 'counterparty.account_id';
const failed = event => event.success === false;

const eventTypes = {
  LOGIN: ['login', 'log in'], DEVICE_CHANGE: ['device change'], SIM_SWAP: ['sim swap'],
  PASSWORD_RESET: ['password reset'], BENEFICIARY_ADD: ['beneficiary add', 'payee added'],
  TRANSFER: ['transfer'], MFS_CASHOUT: ['mfs cash-out', 'mfs cashout'],
  CARD_TXN: ['card payment', 'card transaction'], BILL_PAY: ['bill payment'],
  SALARY_CREDIT: ['salary credit'], REMITTANCE_IN: ['incoming remittance', 'remittance in'],
  ANALYST_VERDICT: ['analyst verdict'], SESSION_START: ['session start'],
  SESSION_END: ['session end'], RULES_UPDATE: ['ruleset update', 'rules update'],
};

function keyword(name, type, phrases) {
  keywords[name] = { type, phrases };
}

const fields = {
  type: ['event type', 'transaction type', 'type of event'],
  amount: ['amount', 'transaction amount', 'amount of this payment'],
  account_id: ['account id', 'source account', 'sender account', 'own account'],
  'customer.id': ['customer id', 'customer identifier'],
  'customer.segment': ['customer segment', 'segment'],
  'customer.age_band': ['age band', 'age range', 'customer age band', 'age'],
  'customer.account_age_days': ['account age', 'days since the account was opened', 'account age in days'],
  'customer.last_active_days': ['days since the customer was last active', 'days since last activity', 'days inactive', 'last active days'],
  'customer.avg_monthly_out': ['average monthly outgoing amount', 'average monthly outflow', 'monthly average outgoing amount'],
  'customer.home_geo': ['home city', 'home district', 'home location', 'usual city', 'usual district', 'home geo'],
  geo: ['event location', 'event city', 'transaction location', 'transaction city', 'city', 'district', 'geo'],
  device_id: ['device used', 'device id', 'current device'],
  rail: ['rail', 'transfer rail', 'payment rail'],
  memo: ['memo', 'transaction memo', 'payment memo', 'customer memo'],
  'counterparty.account_id': ['payee account', 'payee account id', 'counterparty account', 'receiver account'],
  'counterparty.bank': ['payee bank', 'counterparty bank', 'receiving bank'],
  'counterparty.name': ['payee name', 'counterparty name', 'recipient name'],
  'counterparty.first_seen': ['date the payee was first paid', 'first paid date', 'first-seen date', 'first payment date'],
  agent_id: ['agent id', 'cash-out agent', 'mfs agent'],
  card_id: ['card id', 'card used', 'card identifier'],
  'merchant.id': ['merchant id', 'merchant identifier'],
  'merchant.category': ['merchant category', 'merchant type'],
  'merchant.country': ['merchant country', 'country of the merchant'],
  entry_mode: ['entry mode', 'card entry mode', 'how the card was used'],
  biller_category: ['biller category', 'bill category', 'type of bill'],
  source: ['salary source', 'salary payer', 'who paid the salary'],
  source_country: ['remittance source country', 'source country', 'country of the remittance'],
  success: ['login success', 'whether the login worked', 'login succeeded'],
  old_device_id: ['old device', 'previous device', 'old device id'],
  new_device_id: ['new device', 'new device id'],
  method: ['reset method', 'password reset method'],
  'beneficiary.account_id': ['beneficiary account', 'saved payee account'],
  'beneficiary.bank': ['beneficiary bank', 'saved payee bank'],
  'beneficiary.name': ['beneficiary name', 'saved payee name'],
  ref_seq: ['referenced sequence', 'verdict reference sequence', 'verdict reference'],
  verdict: ['verdict', 'analyst verdict'],
};

const numeric = new Set(['amount', 'ref_seq', 'customer.account_age_days', 'customer.last_active_days', 'customer.avg_monthly_out']);
for (const [path, phrases] of Object.entries(fields)) {
  keyword('event.' + path, numeric.has(path) ? 'integer' : path === 'success' ? 'boolean' : 'string', phrases);
}
keyword('account.balance', 'integer', ['available balance', 'spendable balance', 'account balance', 'balance before the event']);
keyword('txn.hour', 'integer', ['dhaka clock hour', 'dhaka hour', 'hour in dhaka', 'transaction hour']);
keyword('txn.geo_is_home', 'boolean', ['whether the transaction is in the home city', 'whether the location is home', 'location is home', 'geo is home']);
keyword('txn.amount_pct_of_monthly_avg', 'integer', ['amount as a percentage of average monthly outgoing', 'percentage of average monthly outgoing', 'percentage of the monthly average']);
keyword('counterparty.is_new', 'boolean', ['whether the payee is new', 'whether this is a new payee', 'new payee', 'payee is new']);
keyword('counterparty.first_seen_days', 'integer', ['days since the payee was first paid', 'days since first paying the payee']);
keyword('counterparty.confirmed_fraud', 'boolean', ['whether the payee is confirmed fraud', 'confirmed fraud payee', 'payee confirmed as fraud']);
keyword('counterparty.mins_since_beneficiary_add', 'integer', ['minutes since the payee was added as a beneficiary', 'minutes since beneficiary add']);

function add(name, operation, types, key, minutes, phrases, options = {}) {
  const fact = 'f.' + name;
  features[fact] = { operation, types, key, minutes, includeCurrent: false, ...options };
  keyword(fact, operation === 'last' ? 'string' : 'integer', phrases);
}

add('agents_90m', 'distinct', cash, account, 90, ['different mfs agents', 'distinct cash-out agents'], { value: 'agent_id', includeCurrent: true });
add('bills_20m', 'count', ['BILL_PAY'], account, 20, ['bill payments', 'bills paid']);
add('card_30m', 'count', card, 'card_id', 30, ['card payments', 'card transactions']);
add('card_cnt_5m', 'count', card, 'card_id', 5, ['card payments', 'card transactions']);
add('card_count_10m', 'count', card, 'card_id', 10, ['card payments', 'card transactions']);
add('card_max_120m', 'max', card, 'card_id', 120, ['largest card payment', 'maximum card payment'], { includeCurrent: true });
add('card_max_30m', 'max', card, 'card_id', 30, ['largest card payment', 'maximum card payment']);
add('card_txn_15m', 'count', card, 'card_id', 15, ['card payments', 'card transactions']);
add('cash_count_60m', 'count', cash, customer, 60, ['cash-outs by the customer', 'customer cash-outs', 'cash-outs']);
add('cash_max_45m', 'max', cash, account, 45, ['largest cash-out', 'maximum cash-out']);
add('cashouts_10m', 'count', cash, account, 10, ['cash-outs', 'mfs cash-outs']);
add('cp_senders_30m', 'distinct', transfer, payee, 30, ['different sending accounts', 'distinct senders'], { value: account, includeCurrent: true });
add('cust_amt_60m', 'sum', ['TRANSFER', 'LOGIN'], customer, 60, ['total amount of transfers or logins', 'sum of transfers and logins']);
add('dev_big_60m', 'count', ['TRANSFER', 'MFS_CASHOUT'], device, 60, ['large transfers or cash-outs from the same device', 'transfers or cash-outs of at least 10000'], { filter: event => event.amount >= 10000 });
add('dev_fail_30m', 'count', login, device, 30, ['failed logins from the same device', 'failed logins on the device'], { filter: failed });
add('dev_people_60m', 'distinct', ['LOGIN', 'TRANSFER'], device, 60, ['different customers on the same device', 'distinct customers on the device'], { value: customer });
add('devices_60m', 'distinct', login, customer, 60, ['different login devices', 'distinct devices'], { value: device });
add('failed_25m', 'count', login, customer, 25, ['failed logins'], { filter: failed });
for (const minutes of [20, 30, 45, 60]) {
  add('failed_logins_' + minutes + 'm', 'count', login, customer, minutes, ['failed logins', 'failed to log in'], { filter: failed });
}

add('last_memo', 'last', transfer, account, null, ['memo of the last transfer', 'latest transfer memo'], { value: 'memo' });
add('last_out_memo', 'last', ['TRANSFER', 'MFS_CASHOUT'], account, null, ['memo of the last transfer or cash-out', 'latest transfer or cash-out memo'], { value: 'memo' });
add('last_reset_method', 'last', ['PASSWORD_RESET'], customer, null, ['method of the last password reset', 'last reset method'], { value: 'method' });
add('mins_since_device_change', 'since', ['DEVICE_CHANGE'], customer, null, ['minutes since device change', 'latest device change', 'device was changed']);
add('mins_since_fail', 'since', login, customer, null, ['minutes since failed login', 'latest failed login'], { filter: failed });
add('mins_since_login', 'since', login, customer, null, ['minutes since successful login', 'latest successful login'], { filter: event => event.success === true });
add('mins_since_out', 'since', outgoing, account, null, ['minutes since last outgoing payment', 'latest outgoing payment']);
add('mins_since_reset', 'since', ['PASSWORD_RESET'], customer, null, ['minutes since password reset', 'latest password reset', 'password was reset']);
add('mins_since_sim_swap', 'since', ['SIM_SWAP'], customer, null, ['minutes since sim swap', 'latest sim swap', 'sim was swapped']);
add('new_device', 'last', ['DEVICE_CHANGE'], customer, null, ['new device in the last device change', 'new device from latest device change'], { value: 'new_device_id' });
add('out_cnt_60m', 'count', outgoing, account, 60, ['outgoing payments']);
for (const minutes of [10, 15, 20, 25, 30]) {
  add('out_count_' + minutes + 'm', 'count', outgoing, account, minutes, ['outgoing payments']);
}
add('out_new_sum_90m', 'sum', transfer, account, 90, ['sum of transfers to new payees', 'total transferred to new payees'], { filter: event => event.counterparty?.first_seen == null });
add('out_sum_30m_inc', 'sum', outgoing, account, 30, ['sum of outgoing payments including this one'], { includeCurrent: true });
for (const minutes of [15, 30, 60, 90]) {
  add('out_sum_' + minutes + 'm', 'sum', outgoing, account, minutes, ['sum of outgoing payments', 'total outgoing amount']);
}
add('payers_60m', 'distinct', transfer, payee, 60, ['earlier different sending accounts', 'earlier distinct senders'], { value: account });
add('senders_15m', 'distinct', transfer, payee, 15, ['different sending accounts', 'distinct senders'], { value: account, includeCurrent: true });
add('senders_to_cp_60m', 'distinct', transfer, payee, 60, ['different sending accounts including this one', 'distinct senders including this one'], { value: account, includeCurrent: true });
add('small_card_10m', 'count', card, 'card_id', 10, ['card payments of at most 100', 'small card payments'], { filter: event => event.amount <= 100 });
add('tr_max_60m', 'max', transfer, account, 60, ['largest transfer', 'maximum transfer']);

module.exports = { keywords, features, eventTypes };

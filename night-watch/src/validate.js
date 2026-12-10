'use strict';

const time = require('./timeutil');
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string';
const boolean = value => typeof value === 'boolean';
const integer = Number.isSafeInteger;
const nonnegative = value => integer(value) && value >= 0;
const positive = value => integer(value) && value > 0;
const choices = (...values) => value => values.includes(value);
const timestamp = value => time.parseTimestamp(value) !== null;
const optionalText = value => value == null || string(value);

const reasons = [
  'NONE', 'ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING', 'DORMANT_REACTIVATION',
];
const decisions = ['APPROVE', 'HOLD', 'DECLINE'];
const rules = {
  version: string,
  default: { decision: choices(...decisions), reason: choices(...reasons) },
  rules: [{ id: string, priority: integer, enabled: boolean, text: string }],
};
const customer = {
  id: string,
  segment: choices('STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'),
  age_band: choices('18-25', '26-35', '36-45', '46-59', '60+'),
  account_age_days: nonnegative,
  last_active_days: nonnegative,
  avg_monthly_out: nonnegative,
  home_geo: string,
};
const money = { customer, account_id: string, amount: positive };
const payee = { account_id: string, bank: string, name: string };
const firstSeen = value => value === null || time.parseDate(value) !== null;
const eventFields = {
  SESSION_START: {
    config: {
      night_start: timestamp, night_end: timestamp, hold_capacity_per_hour: nonnegative,
      gap_timeout_ms: nonnegative,
      accounts: [{ account_id: string, customer_id: string, balance: nonnegative }],
      rules,
    },
  },
  RULES_UPDATE: { rules },
  SESSION_END: {},
  ANALYST_VERDICT: { ref_seq: positive, verdict: choices('FRAUD', 'LEGIT') },
  BENEFICIARY_ADD: { customer, beneficiary: payee },
  DEVICE_CHANGE: { customer, old_device_id: string, new_device_id: string },
  LOGIN: { customer, device_id: string, geo: string, success: boolean },
  PASSWORD_RESET: { customer, device_id: string, method: string },
  SIM_SWAP: { customer },
  BILL_PAY: { ...money, biller_category: string },
  CARD_TXN: {
    ...money, card_id: string, merchant: { id: string, category: string, country: string },
    entry_mode: choices('ONLINE', 'POS'),
  },
  MFS_CASHOUT: { ...money, agent_id: string, geo: string, memo: optionalText },
  REMITTANCE_IN: { ...money, source_country: string },
  SALARY_CREDIT: { ...money, source: string },
  TRANSFER: {
    ...money, rail: choices('NPSB', 'BEFTN', 'RTGS', 'INTERNAL'), device_id: string,
    geo: string, counterparty: { ...payee, first_seen: firstSeen }, memo: optionalText,
  },
};
const envelope = { session_id: string, seq: positive, type: string, ts: timestamp, received_at: timestamp };
const moneyIn = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const moneyOut = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

function inspect(value, schema, errors) {
  if (typeof schema === 'function') {
    if (!schema(value)) errors.invalid = true;
    return;
  }
  if (Array.isArray(schema)) {
    if (!Array.isArray(value)) errors.invalid = true;
    else for (const item of value) inspect(item, schema[0], errors);
    return;
  }
  if (!object(value)) {
    errors.invalid = true;
    return;
  }
  for (const [key, check] of Object.entries(schema)) {
    if (check === optionalText && !own(value, key)) continue;
    if (!own(value, key) || (value[key] === null && check !== firstSeen && check !== optionalText)) {
      errors.missing = true;
    } else {
      inspect(value[key], check, errors);
    }
  }
}

function validate(body, session) {
  if (!object(body)) return 'MALFORMED_JSON';
  if (string(body.type) && !own(eventFields, body.type)) return 'UNKNOWN_TYPE';
  if (string(body.type) && body.type !== 'SESSION_START' &&
      string(body.session_id) && !session) return 'UNKNOWN_SESSION';
  const errors = { missing: false, invalid: false };
  inspect(body, { ...envelope, ...(string(body.type) ? eventFields[body.type] : {}) }, errors);
  if (errors.missing) return 'MISSING_FIELD';
  if (errors.invalid) return 'INVALID_FIELD';

  if ((body.seq === 1) !== (body.type === 'SESSION_START') ||
      time.parseTimestamp(body.received_at) < time.parseTimestamp(body.ts)) return 'INVALID_FIELD';
  if (body.type === 'SESSION_START') {
    const { accounts, night_start, night_end } = body.config;
    if (time.parseTimestamp(night_end) < time.parseTimestamp(night_start) ||
        new Set(accounts.map(account => account.account_id)).size !== accounts.length ||
        new Set(accounts.map(account => account.customer_id)).size !== accounts.length) return 'INVALID_FIELD';
  }
  if (moneyIn.has(body.type) || moneyOut.has(body.type)) {
    const account = session.accounts.get(body.account_id);
    if (!account || (body.type === 'TRANSFER' && body.rail === 'INTERNAL' &&
        !session.accounts.has(body.counterparty.account_id))) return 'UNKNOWN_ACCOUNT';
    if (account.customerId !== body.customer.id ||
        (body.type === 'TRANSFER' && body.rail === 'INTERNAL' &&
          body.account_id === body.counterparty.account_id)) return 'INVALID_FIELD';
  }
  return null;
}

function project(value, schema) {
  if (typeof schema === 'function') return value;
  if (Array.isArray(schema)) return value.map(item => project(item, schema[0]));
  const entries = Object.entries(schema).filter(([key]) => own(value, key));
  return Object.fromEntries(entries.map(([key, child]) => [key, project(value[key], child)]));
}

function normalize(body) {
  const event = project(body, { ...envelope, ...eventFields[body.type] });
  // These optional paths are referenced explicitly by the feature table.
  if (body.type === 'MFS_CASHOUT' && string(body.device_id)) event.device_id = body.device_id;
  if (body.type === 'LOGIN' && positive(body.amount)) event.amount = body.amount;
  return event;
}

module.exports = { validate, normalize, eventFields, moneyIn, moneyOut, reasons, decisions, object, own };

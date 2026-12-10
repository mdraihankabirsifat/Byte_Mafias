'use strict';

const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const base = () => (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');

async function send(event, baseUrl = base()) {
  const started = performance.now();
  const response = await fetch(baseUrl + '/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof event === 'string' ? event : JSON.stringify(event),
    signal: AbortSignal.timeout(8000),
  });
  const body = await response.json();
  return { status: response.status, body, ms: performance.now() - started };
}

const input = require('../fixtures/night0.json').deliveries;
const startEvent = input[0].event;
const transfer = input.find(delivery => delivery.event.type === 'TRANSFER').event;
const customer = transfer.customer;

function synthetic(options = {}) {
  const session_id = 'night-watch-' + randomUUID();
  const other = { ...customer, id: 'C-OTHER' };
  const defaultRules = { version: 'demo', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
  const start = {
    ...startEvent, session_id,
    config: {
      ...startEvent.config,
      accounts: [
        { account_id: transfer.account_id, customer_id: customer.id, balance: 100 },
        { account_id: 'A-OTHER', customer_id: other.id, balance: 40 },
      ],
      rules: defaultRules,
      ...options,
    },
  };
  function event(seq, type, fields = {}) {
    const date = new Date(Date.parse(start.ts) + seq * 1000 + 6 * 3600 * 1000);
    const ts = date.toISOString().slice(0, 19) + '+06:00';
    return { session_id, seq, type, ts, received_at: ts, ...fields };
  }
  function payment(seq, fields = {}) {
    const { account_id, rail, device_id, geo, counterparty } = transfer;
    return event(seq, 'TRANSFER', { customer, account_id, rail, device_id, geo, counterparty, amount: 10, ...fields });
  }
  return { start, event, payment, customer, other, defaultRules };
}

module.exports = { send, synthetic };

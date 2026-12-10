'use strict';

const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { validate, normalize, object, own } = require('./validate');
const { parseTimestamp } = require('./timeutil');

const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
const ok = (body = ACK) => ({ status: 200, body });
const error = (status, code) => ({ status, body: { error: code } });
const BUDGET_MS = 7600;

function firstPending(session) {
  let first = Infinity;
  let deadline = Infinity;
  for (const record of session.pending.values()) {
    first = Math.min(first, record.seq);
    deadline = Math.min(deadline, record.deadline);
  }
  return { first, deadline };
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function createSession(config) {
  return {
    config,
    accounts: new Map(config.accounts.map(account => [account.account_id, {
      customerId: account.customer_id, balance: BigInt(account.balance), reserved: 0n, frozen: false,
    }])),
    holds: new Map(),
    holdUsedByHour: new Map(),
    confirmedFraudPayees: new Set(),
    history: [],
    records: new Map(),
    pending: new Map(),
    nextSeq: 1,
    gapTimer: null,
    running: false,
    ruleset: { version: config.rules.version, default: config.rules.default, rules: [] },
  };
}

function createStore({ processEvent = () => ok(), prepare = () => null } = {}) {
  const sessions = new Map();

  function drain(session) {
    if (session.running) return;
    const record = session.pending.get(session.nextSeq);
    if (!record) {
      if (session.gapTimer || session.pending.size === 0) return;
      const { deadline: earliestDeadline } = firstPending(session);
      const wait = Math.max(0, Math.min(session.config.gap_timeout_ms, earliestDeadline - performance.now() - 100));
      const waitingFor = session.nextSeq;
      const timer = setTimeout(() => {
        if (session.gapTimer !== timer) return;
        session.gapTimer = null;
        if (session.nextSeq === waitingFor && !session.pending.has(waitingFor) && session.pending.size) {
          session.nextSeq = firstPending(session).first;
        }
        drain(session);
      }, wait);
      session.gapTimer = timer;
      return;
    }

    clearTimeout(session.gapTimer);
    session.gapTimer = null;
    session.running = true;

    void (async () => {
      let result;
      try {
        if (record.prepared) {
          let timer;
          const remaining = Math.max(0, firstPending(session).deadline - performance.now() - 50);
          try {
            record.compiled = await Promise.race([
              record.prepared,
              new Promise(resolve => { timer = setTimeout(() => resolve(null), remaining); }),
            ]);
          } finally {
            clearTimeout(timer);
            record.prepared = null;
          }
        }
        result = processEvent(session, record);
      } catch {
        result = { status: 500, body: {} };
      }
      record.result = result;
      record.trace.response = result;
      if (result.status === 200 || result.status === 422) session.history.push(record);
      session.pending.delete(record.seq);
      session.nextSeq = record.seq + 1;
      session.running = false;
      record.resolve(result);
      queueMicrotask(() => drain(session));
    })();
  }

  function decide(body) {
    const started = performance.now();
    let session = object(body) && own(body, 'session_id') ? sessions.get(body.session_id) : undefined;
    const existing = session && own(body, 'seq') ? session.records.get(body.seq) : undefined;
    // Statement §8.4 compares any delivery for a recorded identity with its original payload.
    if (!existing) {
      const violation = validate(body, session);
      if (violation) return Promise.resolve(error(400, violation));
      if (session && body.seq < session.nextSeq) return Promise.resolve(error(409, 'STALE_SEQ'));
    }
    const hash = createHash('sha256').update(canonical(body)).digest('hex');
    if (existing) {
      return existing.hash === hash ? existing.promise : Promise.resolve(error(409, 'PAYLOAD_MISMATCH'));
    }

    const event = normalize(body);
    if (!session) {
      session = createSession(event.config);
      sessions.set(event.session_id, session);
    }
    const ts = parseTimestamp(event.ts);
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const prepared = prepare(event);
    const { session_id: sessionId, seq, type } = event;
    const record = {
      event, seq, ts, type, hash, promise, resolve, deadline: started + BUDGET_MS,
      prepared: prepared && Promise.resolve(prepared).catch(() => null),
      trace: {
        sessionId, seq, hash, type, ts, rulesetVersion: null, readKeywords: [],
        computedFacts: {}, matchedRules: [], decision: null, reasonCodes: [],
        holdCapacity: null, freeze: false, ledgerEffects: [], response: null,
      },
    };
    session.records.set(seq, record);
    session.pending.set(seq, record);
    drain(session);
    return promise;
  }

  return { decide, sessions };
}

module.exports = { createStore, canonical, ok, error };

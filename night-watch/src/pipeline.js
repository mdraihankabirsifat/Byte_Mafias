'use strict';

const { compile } = require('./compiler');
const { compute } = require('./features');
const { evaluate, resolveOutcome } = require('./evaluator');
const { moneyIn, moneyOut } = require('./validate');
const { dhakaHourBucket } = require('./timeutil');
const { compactInteger, stringifyExact } = require('./exact-json');
const { ok, error } = require('./session');

function receiverOf(event) {
  return event.type === 'TRANSFER' && event.rail === 'INTERNAL' ? event.counterparty.account_id : null;
}

function plannedAccount(session, changes, accountId) {
  if (!changes.has(accountId)) {
    const original = session.accounts.get(accountId);
    if (!original) throw new Error('Settlement account is missing');
    changes.set(accountId, { ...original });
  }
  return changes.get(accountId);
}

function adjust(session, changes, trace, accountId, balanceDelta, reservedDelta) {
  const account = plannedAccount(session, changes, accountId);
  account.balance += balanceDelta;
  account.reserved += reservedDelta;
  if (account.reserved < 0n || account.balance < account.reserved) {
    throw new Error('Settlement violates the balance invariant');
  }
  trace.ledgerEffects.push({
    accountId, balanceDelta: balanceDelta.toString(), reservedDelta: reservedDelta.toString(),
  });
}

function commitAccounts(session, changes) {
  for (const [accountId, account] of changes) session.accounts.set(accountId, account);
}

function verdict(session, record) {
  const { ref_seq: refSeq, verdict: result } = record.event;
  const prior = session.records.get(refSeq);
  if (refSeq >= record.seq || prior?.result?.status !== 200) return;
  const payee = result === 'FRAUD' && prior.type === 'TRANSFER' ? prior.event.counterparty.account_id : null;
  const hold = session.holds.get(refSeq);
  if (hold?.open) {
    const changes = new Map();
    const capture = result === 'LEGIT';
    adjust(session, changes, record.trace, hold.account, capture ? -hold.amount : 0n, -hold.amount);
    if (capture && hold.receiver !== null) {
      adjust(session, changes, record.trace, hold.receiver, hold.amount, 0n);
    }
    commitAccounts(session, changes);
    session.holds.set(refSeq, { ...hold, open: false });
  }
  if (payee !== null) session.confirmedFraudPayees.add(payee);
}

function moneyResponse(record, account, decision, reasons, matched = [], actions = [], facts) {
  const { trace } = record;
  trace.decision = decision;
  trace.reasonCodes = reasons;
  trace.matchedRules = matched;
  const response = {
    decision, reason_codes: reasons, matched_rules: matched, actions,
    balance_after: compactInteger(account.balance - account.reserved),
    explanation: decision + ' (' + reasons.join(', ') + ')' +
      (matched.length ? ' after applying ' + matched.join(', ') : '') +
      (facts && Object.keys(facts).length ? '. Facts: ' + stringifyExact(facts) : '') + '.',
  };
  if (facts !== undefined) response.facts = facts;
  return response;
}

function run(session, record) {
  const { event, trace } = record;
  const { account_id: source, type } = event;
  const account = session.accounts.get(source);
  const amount = BigInt(event.amount);
  const available = account.balance - account.reserved;
  const changes = new Map();

  if (moneyIn.has(type)) {
    adjust(session, changes, trace, source, amount, 0n);
    const response = moneyResponse(record, changes.get(source), 'APPROVE', ['NONE']);
    commitAccounts(session, changes);
    return response;
  }
  if (account.frozen) return moneyResponse(record, account, 'DECLINE', ['ACCOUNT_FROZEN']);
  if (available < amount) return moneyResponse(record, account, 'DECLINE', ['INSUFFICIENT_FUNDS']);

  const context = { ts: record.ts, available, confirmedFraudPayees: session.confirmedFraudPayees };
  const computed = new Map();
  const resolveFact = name => {
    if (!computed.has(name)) computed.set(name, compute(name, session.history, event, context));
    return computed.get(name);
  };
  const { matched, matchedRules, readKeywords } = evaluate(session.ruleset, resolveFact);
  let { decision, reasonCodes } = resolveOutcome(matchedRules, session.ruleset);
  trace.readKeywords = [...readKeywords];
  for (const name of readKeywords) resolveFact(name);
  trace.computedFacts = Object.fromEntries(computed);
  const facts = Object.fromEntries([...computed].filter(([name]) => !name.startsWith('event.') && !name.startsWith('unknown.')));

  let capacity;
  if (decision === 'HOLD') {
    const hour = dhakaHourBucket(record.ts);
    const used = session.holdUsedByHour.get(hour) ?? 0;
    const limit = session.config.hold_capacity_per_hour;
    const consumed = used < limit;
    trace.holdCapacity = { hour, used, limit, consumed };
    if (consumed) {
      capacity = { hour, used: used + 1 };
    } else {
      decision = 'APPROVE';
      reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
    }
  }

  const actions = [];
  if (decision === 'DECLINE' && matchedRules.some(rule => rule.then.decision === 'DECLINE' && rule.then.freeze)) {
    plannedAccount(session, changes, source).frozen = true;
    trace.freeze = true;
    actions.push({ type: 'FREEZE', account_id: source });
  }

  const receiver = receiverOf(event);
  if (decision === 'APPROVE') {
    adjust(session, changes, trace, source, -amount, 0n);
    if (receiver !== null) adjust(session, changes, trace, receiver, amount, 0n);
  } else if (decision === 'HOLD') {
    adjust(session, changes, trace, source, 0n, amount);
  }

  const response = moneyResponse(record, changes.get(source) ?? account, decision, reasonCodes, matched, actions, facts);
  // Publish the complete settlement only after all accounts and the response are prepared.
  commitAccounts(session, changes);
  if (decision === 'HOLD') {
    session.holdUsedByHour.set(capacity.hour, capacity.used);
    session.holds.set(record.seq, { account: source, amount, receiver, open: true });
  }
  return response;
}

function prepare(event) {
  if (event.type === 'SESSION_START') return compile(event.config.rules);
  if (event.type === 'RULES_UPDATE') return compile(event.rules);
  return null;
}

function processEvent(session, record) {
  record.trace.rulesetVersion = session.ruleset.version;
  if (record.type === 'SESSION_START' || record.type === 'RULES_UPDATE') {
    if (!record.compiled) return error(422, 'COMPILATION_FAILED');
    session.ruleset = record.compiled;
    record.trace.rulesetVersion = session.ruleset.version;
  }
  if (moneyIn.has(record.type) || moneyOut.has(record.type)) return ok(run(session, record));
  if (record.type === 'ANALYST_VERDICT') verdict(session, record);
  record.trace.decision = 'ACK';
  record.trace.reasonCodes = ['NONE'];
  return ok();
}

module.exports = { run, prepare, processEvent };

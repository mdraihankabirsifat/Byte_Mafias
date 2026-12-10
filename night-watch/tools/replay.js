'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const fixture = require('../fixtures/night0.json');
const { send } = require('./http');

function comparable(body, optionalFacts = false) {
  const { explanation, ...graded } = body;
  if (optionalFacts && graded.facts && !Array.isArray(graded.facts) &&
      typeof graded.facts === 'object' && Object.keys(graded.facts).length === 0) delete graded.facts;
  return graded;
}

function skippedRules(entry) {
  return entry.status === 200 && 'balance_after' in entry.body &&
    (['SALARY_CREDIT', 'REMITTANCE_IN'].includes(entry.event?.type) ||
      entry.body.reason_codes?.some(code => code === 'ACCOUNT_FROZEN' || code === 'INSUFFICIENT_FUNDS'));
}

async function replayReport(night = fixture, deliver = send, { verifyDuplicate = true, optionalFacts = false } = {}) {
  const checks = [];
  const deliveredBlocks = new Set();
  const money = night.deliveries.find(entry => 'balance_after' in entry.body);
  let original;

  async function check(entry, duplicate = false) {
    const result = { seq: entry.event?.seq, duplicate, passed: false };
    checks.push(result);
    try {
      if (!duplicate && entry.delay_before_ms) await delay(entry.delay_before_ms);
      const { status, body } = await deliver(entry.event);
      result.status = status;
      if (duplicate) {
        assert.deepEqual({ status, body }, original);
      } else {
        const omitEmptyFacts = optionalFacts && skippedRules(entry);
        assert.deepEqual(
          { status, body: comparable(body, omitEmptyFacts) },
          { status: entry.status, body: comparable(entry.body, omitEmptyFacts) },
        );
        if ('balance_after' in entry.body) assert.equal(typeof body.explanation, 'string');
        if (entry === money) original = { status, body };
      }
      result.passed = true;
    } catch (error) {
      result.error = error.message;
    }
  }

  for (const entry of night.deliveries) {
    if (verifyDuplicate && entry.event?.type === 'SESSION_END' && original) await check(money, true);
    if (entry.wave !== 'ooo') {
      await check(entry);
      continue;
    }
    if (deliveredBlocks.has(entry.block)) continue;
    deliveredBlocks.add(entry.block);
    const wave = night.waves[entry.block];
    const block = new Map(night.deliveries
      .filter(item => item.wave === 'ooo' && item.block === entry.block)
      .map(item => [item.event.seq, item]));
    const requests = [];
    const stagger = Math.min(35, Math.floor(90 / wave.order.length));
    for (const seq of wave.order) {
      if (requests.length && stagger) await delay(stagger);
      requests.push(check(block.get(seq)));
    }
    await Promise.all(requests);
  }
  return {
    night: night.night,
    passed: checks.every(check => check.passed),
    deliveries: checks.filter(check => !check.duplicate).length,
    duplicates: checks.filter(check => check.duplicate).length,
    checks,
  };
}

async function replay(night = fixture, deliver = send) {
  const report = await replayReport(night, deliver);
  if (!report.passed) {
    throw new Error(report.checks.filter(check => !check.passed)
      .map(check => 'seq ' + check.seq + (check.duplicate ? ' duplicate' : '') + ': ' + check.error).join('\n'));
  }
  return report.deliveries;
}

function applyExpectations(nights, changes) {
  for (const [name, entries] of Object.entries(changes)) {
    const night = nights.find(item => item.night === name);
    if (!night) throw new Error('Unknown night in expectations: ' + name);
    for (const [seq, body] of Object.entries(entries)) {
      const matching = night.deliveries.filter(entry => String(entry.event?.seq) === seq);
      if (matching.length !== 1) throw new Error('Expected a unique delivery for ' + name + ' seq ' + seq);
      matching[0].body = { ...matching[0].body, ...body };
    }
  }
}

function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(name + ' needs a file path');
  return value;
}

const readJson = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));

async function main(json) {
  const source = argument('--fixture');
  const expectations = argument('--expectations');
  if (expectations && !source) throw new Error('--expectations requires --fixture');
  const prefix = 'replay-' + randomUUID() + '-';
  const deliver = event => typeof event?.session_id === 'string'
    ? send({ ...event, session_id: prefix + event.session_id })
    : send(event);

  if (!source) {
    if (!json) {
      console.log('Night 0: ' + await replay(fixture, deliver) + ' responses matched.');
      return;
    }
    const report = await replayReport(fixture, deliver);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
    return;
  }

  const nights = [readJson(source)].flat();
  if (expectations) applyExpectations(nights, readJson(expectations));
  const reports = [];
  for (const night of nights) {
    reports.push(await replayReport(night, deliver, {
      verifyDuplicate: false,
      optionalFacts: process.argv.includes('--allow-optional-facts'),
    }));
  }
  const checks = reports.flatMap(report => report.checks);
  const matched = checks.filter(check => check.passed).length;
  if (json) {
    console.log(JSON.stringify({ passed: matched === checks.length, matched, deliveries: checks.length, reports }, null, 2));
  } else {
    for (const report of reports) {
      for (const check of report.checks.filter(item => !item.passed)) {
        console.error(report.night + ' seq ' + check.seq + ': ' + check.error);
      }
    }
    console.log(matched + '/' + checks.length + ' responses matched across ' + reports.length + ' nights.');
  }
  if (matched !== checks.length) process.exitCode = 1;
}

if (require.main === module) {
  const json = process.argv.includes('--json');
  main(json).catch(error => {
    if (json) console.log(JSON.stringify({ passed: false, error: error.message }));
    else console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { applyExpectations, replay, replayReport };

'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const fixture = require('../fixtures/night0.json');
const { send } = require('./http');

function comparable(body) {
  const { explanation, ...graded } = body;
  return graded;
}

async function replayReport(night = fixture, deliver = send) {
  const checks = [];
  const deliveredBlocks = new Set();
  const money = night.deliveries.find(entry => 'balance_after' in entry.body);
  let original;

  async function check(entry, duplicate = false) {
    const result = { seq: entry.event.seq, duplicate, passed: false };
    checks.push(result);
    try {
      const { status, body } = await deliver(entry.event);
      result.status = status;
      if (duplicate) {
        assert.deepEqual({ status, body }, original);
      } else {
        assert.deepEqual(
          { status, body: comparable(body) },
          { status: entry.status, body: comparable(entry.body) },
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
    if (entry.event.type === 'SESSION_END' && original) await check(money, true);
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
    for (const seq of wave.order) {
      if (requests.length) await delay(35);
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

if (require.main === module) {
  const session_id = 'replay-' + randomUUID();
  const deliver = event => send({ ...event, session_id });
  const json = process.argv.includes('--json');
  if (json) {
    replayReport(fixture, deliver).then(report => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exitCode = 1;
    }).catch(error => {
      console.log(JSON.stringify({ passed: false, error: error.message }));
      process.exitCode = 1;
    });
  } else {
    replay(fixture, deliver)
      .then(count => console.log('Night 0: ' + count + ' responses matched.'))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}

module.exports = { replay, replayReport };

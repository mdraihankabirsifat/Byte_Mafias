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

async function replay(night = fixture, deliver = send) {
  let checked = 0;
  const failures = [];
  const deliveredBlocks = new Set();

  async function check(entry) {
    try {
      const { status, body } = await deliver(entry.event);
      assert.deepEqual(
        { status, body: comparable(body) },
        { status: entry.status, body: comparable(entry.body) },
      );
      if ('balance_after' in entry.body) assert.equal(typeof body.explanation, 'string');
    } catch (error) {
      failures.push('seq ' + entry.event.seq + ': ' + error.message);
    }
    checked += 1;
  }

  for (const entry of night.deliveries) {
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
  if (failures.length) throw new Error(failures.join('\n'));
  return checked;
}

if (require.main === module) {
  const session_id = 'replay-' + randomUUID();
  replay(fixture, event => send({ ...event, session_id }))
    .then(count => console.log('Night 0: ' + count + ' responses matched.'))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { replay };

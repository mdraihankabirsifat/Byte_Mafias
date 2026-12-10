'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { createApp } = require('../src/server');
const { send } = require('../tools/http');
const { applyExpectations, replayReport } = require('../tools/replay');

const directory = join(__dirname, '..', 'Edge Cases');
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const suites = [
  { name: 'Curated', fixture: 'Night_Watch_Curated_Executable_Edge_Cases.json' },
  {
    name: 'Deep',
    fixture: 'Night_Watch_Deep_Edge_Cases.json',
    corrections: 'Night_Watch_Deep_Expectation_Corrections.json',
  },
];

for (const { name, fixture, corrections } of suites) {
  const path = join(directory, fixture);
  test(name + ' edge-case fixture', async t => {
    const nights = read(path);
    assert.ok(Array.isArray(nights) && nights.length > 0, 'Expected an array of fixture nights');
    if (corrections) applyExpectations(nights, read(join(directory, corrections)));

    const server = createApp().listen(0, '127.0.0.1');
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    const failures = [];
    let checked = 0;
    for (const night of nights) {
      const report = await replayReport(night, event => send(event, baseUrl), {
        verifyDuplicate: false,
        optionalFacts: true,
      });
      checked += report.deliveries;
      for (const check of report.checks) {
        if (!check.passed) failures.push(night.night + ' seq ' + check.seq + ': ' + check.error);
      }
    }
    assert.equal(checked, nights.reduce((sum, night) => sum + night.deliveries.length, 0));
    assert.equal(failures.length, 0, failures.join('\n'));
    t.diagnostic(checked + ' deliveries matched across ' + nights.length + ' nights');
  });
}

'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const fixture = require('../fixtures/night0.json');
const { createApp } = require('../src/server');

test('the demo server exposes the UI and event inputs without the fixture answer key', async t => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;

  const health = await fetch(url + '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const home = await fetch(url + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Run Night 0 demonstration/);

  for (const asset of ['/styles.css', '/app.js']) {
    const response = await fetch(url + asset);
    assert.equal(response.status, 200, asset);
    await response.arrayBuffer();
  }

  const demo = await fetch(url + '/demo/night0');
  assert.equal(demo.status, 200);
  assert.deepEqual(await demo.json(), {
    night: fixture.night,
    waves: fixture.waves.map(({ kind, order }) => ({ kind, order })),
    deliveries: fixture.deliveries.map(({ event, wave, block }) =>
      block === undefined ? { event, wave } : { event, wave, block }),
  });

  const answerKey = await fetch(url + '/fixtures/night0.json');
  assert.equal(answerKey.status, 404);
  await answerKey.text();
});

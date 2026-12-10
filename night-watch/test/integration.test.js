'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { createApp } = require('../src/server');
const { synthetic } = require('../tools/http');

function post(base, event) {
  return fetch(base + '/decide', {
    method: 'POST',
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(3000),
  });
}

test('health and malformed JSON', async (t) => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  for (const body of ['', '[', '[]', 'null', '1']) {
    const response = await fetch(`${base}/decide`, { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'MALFORMED_JSON' });
  }
});

test('unexpected processing errors return no internal details and trigger a diagnostic', async (t) => {
  let diagnostics = 0;
  const app = createApp({
    processEvent() { throw new Error('private details'); },
    reportInternalError() { diagnostics += 1; },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const result = await post('http://127.0.0.1:' + server.address().port, synthetic().start);
  assert.equal(result.status, 500);
  assert.deepEqual(await result.json(), {});
  assert.equal(diagnostics, 1);
});

async function startProcess(t) {
  const child = spawn(process.execPath, [join(__dirname, '../src/server.js')], {
    env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  // Register cleanup before waiting for readiness.
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  const ready = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const match = /Night Watch listening on (\d+)/.exec(String(ready[0]));
  assert.ok(match, 'HTTP process reported its bound port');
  return { child, exited, base: 'http://127.0.0.1:' + match[1] };
}

test('a restarted HTTP process becomes healthy and starts with fresh session state', async t => {
  const night = synthetic();
  const first = await startProcess(t);
  assert.equal((await post(first.base, night.start)).status, 200);
  assert.equal((await (await post(first.base, night.payment(2))).json()).balance_after, 90);
  first.child.kill();
  await first.exited;

  const restarted = await startProcess(t);
  const health = await fetch(restarted.base + '/health', { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const missing = await post(restarted.base, night.payment(2));
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: 'UNKNOWN_SESSION' });
  assert.equal((await post(restarted.base, night.start)).status, 200);
  assert.equal((await (await post(restarted.base, night.payment(2))).json()).balance_after, 90);
});

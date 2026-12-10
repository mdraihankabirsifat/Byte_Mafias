'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { test } = require('node:test');
const { createApp } = require('../src/server');
const { prepare, processEvent } = require('../src/pipeline');
const { send, synthetic } = require('../tools/http');

function post(base, event, signal = AbortSignal.timeout(3000)) {
  return fetch(base + '/decide', {
    method: 'POST',
    body: JSON.stringify(event),
    signal,
  });
}

test('large aggregate balances and rule facts remain exact JSON integers', async t => {
  const night = synthetic();
  night.start.config.accounts[0].balance = Number.MAX_SAFE_INTEGER;
  night.start.config.rules.rules = [{
    id: 'exact', priority: 1, enabled: true,
    text: 'If the available balance equals the number 9007199254740993, decline it as mule activity and keep checking the rest.',
  }];
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await post(base, night.start)).status, 200);

  const credit = await post(base, night.event(2, 'SALARY_CREDIT', {
    customer: night.customer, account_id: night.start.config.accounts[0].account_id, amount: 2, source: 'E',
  }));
  assert.equal(credit.status, 200);
  assert.match(await credit.text(), /"balance_after":9007199254740993[,}]/);

  const payment = night.payment(3);
  const reply = await post(base, payment);
  const raw = await reply.text();
  assert.equal(reply.status, 200);
  assert.equal(JSON.parse(raw).decision, 'DECLINE');
  assert.match(raw, /"account\.balance":9007199254740993[,}]/);
  assert.match(raw, /"balance_after":9007199254740993[,}]/);
  assert.equal(await (await post(base, payment)).text(), raw);
});

test('retry after the first client disconnects receives the committed decision exactly once', async t => {
  const night = synthetic();
  const controller = new AbortController();
  const app = createApp({
    processEvent(session, record) {
      const result = processEvent(session, record);
      if (record.seq === 2) controller.abort();
      return result;
    },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await post(base, night.start)).status, 200);
  const original = night.payment(2, { amount: 40 });
  await assert.rejects(post(base, original, controller.signal), { name: 'AbortError' });
  assert.equal((await (await post(base, original)).json()).balance_after, 60);
  assert.equal((await (await post(base, night.payment(3))).json()).balance_after, 50);
});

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

test('a gap and a stuck compilation share one HTTP request budget', { timeout: 10000 }, async t => {
  const night = synthetic({ gap_timeout_ms: 1500 });
  const server = createApp({
    prepare(event) {
      return event.type === 'RULES_UPDATE' ? new Promise(() => {}) : prepare(event);
    },
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await send(night.start, base)).status, 200);
  const [update, payment] = await Promise.all([
    send(night.event(3, 'RULES_UPDATE', { rules: night.defaultRules }), base),
    send(night.payment(4), base),
  ]);
  assert.equal(update.status, 422);
  assert.deepEqual(update.body, { error: 'COMPILATION_FAILED' });
  assert.equal(payment.status, 200);
  assert.equal(payment.body.balance_after, 90);
  assert.ok(update.ms < 8000 && payment.ms < 8000);
  assert.deepEqual((await send(night.payment(2), base)).body, { error: 'STALE_SEQ' });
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

'use strict';

const express = require('express');
const { join } = require('node:path');

const { createStore } = require('./session');
const { prepare, processEvent } = require('./pipeline');
const { stringifyExact } = require('./exact-json');
const night0 = require(join(__dirname, '..', 'fixtures', 'night0.json'));

// Publish only event inputs and delivery metadata to the browser.
const demo = {
  night: night0.night,
  waves: night0.waves.map(({ kind, order }) => ({ kind, order })),
  deliveries: night0.deliveries.map(({ event, wave, block }) => ({ event, wave, block })),
};

function createApp(options) {
  const { reportInternalError = () => console.error('Night Watch: internal request failure'), ...storeOptions } = options ?? {};
  const store = createStore({ prepare, processEvent, ...storeOptions });
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/decide', express.text({ type: () => true, limit: '5mb' }), async (req, res) => {
    let body;
    try {
      body = JSON.parse(req.body);
    } catch {
      return res.status(400).json({ error: 'MALFORMED_JSON' });
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'MALFORMED_JSON' });
    }
    const result = await store.decide(body);
    if (result.status >= 500) reportInternalError();
    return res.status(result.status).type('application/json').send(stringifyExact(result.body));
  });
  app.get('/demo/night0', (_req, res) => res.json(demo));
  app.use(express.static(join(__dirname, '..', 'public')));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status >= 400 && error.status < 500) {
      return res.status(400).json({ error: 'MALFORMED_JSON' });
    }
    reportInternalError();
    return res.status(500).json({});
  });
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = createApp().listen(port, '0.0.0.0', error => {
    if (error) {
      console.error('Night Watch: unable to start the HTTP listener');
      process.exitCode = 1;
      return;
    }
    console.log('Night Watch listening on ' + server.address().port);
  });
}

module.exports = { createApp };

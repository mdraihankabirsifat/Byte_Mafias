'use strict';

const express = require('express');

const { createStore } = require('./session');
const { prepare, processEvent } = require('./pipeline');

function createApp(options) {
  const store = createStore({ prepare, processEvent, ...options });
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
    return res.status(result.status).json(result.body);
  });
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status >= 400 && error.status < 500) {
      return res.status(400).json({ error: 'MALFORMED_JSON' });
    }
    return res.status(500).json({});
  });
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, '0.0.0.0', () => console.log(`Night Watch listening on ${port}`));
}

module.exports = { createApp };

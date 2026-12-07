'use strict';
// The Vercel functions in api/ must behave like the local server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dataFile = path.join(__dirname, '..', 'data', 'service-usage.json');

function call(handler, url) {
  return new Promise((resolve) => {
    const res = {
      headers: {},
      statusCode: 200,
      setHeader(k, v) { this.headers[k] = v; },
      end(text) { resolve({ status: this.statusCode, headers: this.headers, body: JSON.parse(text) }); },
    };
    handler({ url }, res);
  });
}

test('vercel functions return the same data as the API', { skip: !fs.existsSync(dataFile) }, async () => {
  const meta = await call(require('../api/meta'), '/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(meta.body.services.length, 8);

  const summary = await call(require('../api/summary'), '/api/summary?service=search');
  assert.equal(summary.status, 200);
  assert.equal(summary.body.services.length, 1);

  const quality = await call(require('../api/data-quality'), '/api/data-quality');
  assert.ok(quality.body.issues.length > 0);

  const usage = await call(require('../api/usage'), '/api/usage?service=search&from=2026-10-01&to=2026-10-03');
  assert.equal(usage.body.count, 3);
});

test('vercel functions return 400 for bad input', { skip: !fs.existsSync(dataFile) }, async () => {
  const bad = await call(require('../api/summary'), '/api/summary?service=nope');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Unknown service/);
});

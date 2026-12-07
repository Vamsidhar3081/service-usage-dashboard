'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('../src/local-server');
const { row, series } = require('../testutil/fixtures');

function start(raw) {
  return new Promise((resolve) => {
    const server = createServer(raw);
    server.listen(0, () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('API serves meta, summary, usage and data-quality; rejects bad input', async (t) => {
  const raw = series(['alpha', 'beta'], 30);
  raw.push({ ...raw[0] }); // exact duplicate
  const { server, base } = await start(raw);
  t.after(() => server.close());

  const meta = await (await fetch(`${base}/api/meta`)).json();
  assert.deepEqual(meta.services, ['alpha', 'beta']);
  assert.equal(meta.maxDate, '2026-10-30');

  const summary = await (await fetch(`${base}/api/summary?service=alpha`)).json();
  assert.equal(summary.services.length, 1);
  assert.equal(summary.period.to, '2026-10-30');

  const usage = await (await fetch(`${base}/api/usage?service=beta&from=2026-10-01&to=2026-10-03`)).json();
  assert.equal(usage.count, 3);

  const quality = await (await fetch(`${base}/api/data-quality`)).json();
  assert.equal(quality.input, 61);
  assert.equal(quality.kept, 60);
  assert.ok(quality.issues.some((g) => g.code === 'duplicate_dropped'));

  assert.equal((await fetch(`${base}/api/summary?service=nope`)).status, 400);
  assert.equal((await fetch(`${base}/api/summary?from=banana`)).status, 400);
  assert.equal((await fetch(`${base}/api/summary?from=2026-10-10&to=2026-10-01`)).status, 400);
  assert.equal((await fetch(`${base}/api/nothing`)).status, 404);
  assert.equal((await fetch(`${base}/api/meta`, { method: 'POST' })).status, 405);
});

test('serves the page and blocks path traversal', async (t) => {
  const { server, base } = await start([row('2026-10-01', 'alpha')]);
  t.after(() => server.close());
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  const evil = await fetch(`${base}/..%2Fpackage.json`);
  assert.notEqual(evil.status, 200);
});

// Runs only when the real dataset is on disk (after the first `npm start`).
const realFile = path.join(__dirname, '..', 'data', 'service-usage.json');
test('real dataset: search is flagged as getting worse', { skip: !fs.existsSync(realFile) }, async (t) => {
  const { server, base } = await start(JSON.parse(fs.readFileSync(realFile, 'utf8')));
  t.after(() => server.close());
  const summary = await (await fetch(`${base}/api/summary`)).json();
  const bad = summary.insights.filter((i) => i.service === 'search' && i.severity === 'high');
  assert.ok(bad.length > 0, 'expected a high-severity insight for search');
  const quality = await (await fetch(`${base}/api/data-quality`)).json();
  assert.ok(quality.issues.some((g) => g.code === 'negative_cost'));
});

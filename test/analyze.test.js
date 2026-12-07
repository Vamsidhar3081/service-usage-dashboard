'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregate, summarize, resolvePeriod } = require('../src/analyze');
const { cleanRecords } = require('../src/clean');
const { row, series } = require('../testutil/fixtures');

test('error rate is weighted by requests, not an average of daily rates', () => {
  const agg = aggregate([
    row('2026-10-01', 'a', { requests: 1000, errors: 100 }),   // 10%
    row('2026-10-02', 'a', { requests: 99000, errors: 0 }),    // 0%
  ]);
  assert.equal(agg.errorRate, 0.001); // 100/100000, not (10% + 0%) / 2
});

test('null p95 and null cost are left out of the maths, not counted as zero', () => {
  const agg = aggregate([
    row('2026-10-01', 'a', { p95_ms: 200, cost_usd: 10 }),
    row('2026-10-02', 'a', { p95_ms: null, cost_usd: null }),
  ]);
  assert.equal(agg.p95, 200);
  assert.equal(agg.cost, 10);
  assert.equal(agg.rowsMissingCost, 1);
  assert.equal(agg.rowsMissingP95, 1);
});

test('default period is the last 7 days of the data, compared with the 7 before', () => {
  const p = resolvePeriod('2026-10-01', '2026-10-30');
  assert.deepEqual([p.from, p.to, p.prevFrom, p.prevTo], ['2026-10-24', '2026-10-30', '2026-10-17', '2026-10-23']);
});

test('a degrading service is flagged, and healthy ones are not', () => {
  const rows = series(['good', 'bad'], 30, (s, i) => {
    if (s === 'bad' && i >= 20) return { errors: 6000, p95_ms: 900 }; // 6% errors, slow
    return { errors: 500, p95_ms: 100 };
  });
  const result = summarize(rows);
  const flagged = result.insights.filter((x) => x.severity !== 'info').map((x) => x.service);
  assert.deepEqual([...new Set(flagged)], ['bad']);
  assert.equal(result.services[0].service, 'bad', 'worst service sorts first');
  assert.equal(result.services.find((s) => s.service === 'good').status, 'ok');
});

test('normal weekend dips do not trigger a warning', () => {
  // Weekend days (Oct 3-4, 10-11, 17-18, 24-25 2026) have half the traffic, same error rate.
  const weekend = new Set(['2026-10-03', '2026-10-04', '2026-10-10', '2026-10-11', '2026-10-17', '2026-10-18', '2026-10-24', '2026-10-25']);
  const rows = series(['a'], 30, (s, i, date) => (weekend.has(date) ? { requests: 50000, errors: 250 } : {}));
  assert.equal(summarize(rows).insights.length, 0);
});

test('a service that is slow in both periods is "watch", not "getting worse"', () => {
  const rows = series(['slow'], 30, () => ({ p95_ms: 950 }));
  const result = summarize(rows);
  assert.equal(result.insights[0].kind, 'chronic_latency');
  assert.equal(result.insights[0].severity, 'info');
  assert.equal(result.services[0].status, 'watch');
});

test('service filter scopes the numbers to that service', () => {
  const rows = series(['a', 'b'], 14, (s) => (s === 'a' ? { requests: 1000, errors: 10 } : { requests: 9000, errors: 90 }));
  const result = summarize(rows, { service: 'a' });
  assert.equal(result.totals.current.requests, 7000);
  assert.equal(result.services.length, 1);
});

test('headline latency for all services is the slowest service, not a traffic-weighted blend', () => {
  const rows = series(['fast-huge', 'slow-small'], 14, (s) => (s === 'fast-huge' ? { requests: 1000000, p95_ms: 40 } : { requests: 5000, p95_ms: 1000 }));
  const { totals } = summarize(rows);
  assert.equal(totals.latency.service, 'slow-small');
  assert.equal(Math.round(totals.latency.value), 1000);
});

test('quarantined and null values flow through cleanRecords -> summarize without NaN', () => {
  const dirty = series(['a'], 14);
  dirty[3].cost_usd = -5;
  dirty[5].p95_ms = null;
  const { rows } = cleanRecords(dirty);
  const text = JSON.stringify(summarize(rows));
  assert.ok(!text.includes('NaN'));
  assert.ok(!text.includes('Infinity'));
});

test('empty input gives an empty summary instead of throwing', () => {
  assert.equal(summarize([]).empty, true);
});

test('a missing day in the previous period does not look like growth in requests or cost', () => {
  // 'b' has no row on one day of the previous period (Oct 20). Traffic is flat otherwise.
  const rows = series(['a', 'b'], 30).filter((r) => !(r.service === 'b' && r.date === '2026-10-20'));
  const result = summarize(rows);
  const b = result.services.find((s) => s.service === 'b');
  assert.equal(b.previous.rows, 6);
  assert.equal(b.change.requests.pct, 0, 'per-day request volume is unchanged');
  assert.equal(b.change.cost.pct, 0);
  assert.equal(result.totals.change.requests.pct, 0);
  assert.equal(result.totals.change.cost.pct, 0);
  assert.deepEqual(result.totals.gaps.map((g) => g.service), ['b']);
});

test('complete data reports no gaps', () => {
  assert.deepEqual(summarize(series(['a', 'b'], 30)).totals.gaps, []);
});

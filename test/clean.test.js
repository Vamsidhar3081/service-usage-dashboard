'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanRecords, groupIssues } = require('../src/clean');
const { row } = require('../testutil/fixtures');

const codes = (issues) => issues.map((i) => i.code);

test('drops an exact duplicate row and says so', () => {
  const dup = row('2026-10-12', 'payments-api');
  const { rows, issues } = cleanRecords([dup, { ...dup }, row('2026-10-12', 'search')]);
  assert.equal(rows.filter((r) => r.service === 'payments-api').length, 1);
  assert.ok(codes(issues).includes('duplicate_dropped'));
});

test('null p95 is kept as null, not 0, and is reported', () => {
  const { rows, issues } = cleanRecords([row('2026-10-05', 'media-resize', { p95_ms: null })]);
  assert.equal(rows[0].p95_ms, null);
  assert.equal(rows[0].requests, 100000); // the rest of the row is still used
  assert.ok(codes(issues).includes('missing_p95'));
});

test('negative cost is excluded (null), not sign-flipped', () => {
  const { rows, issues } = cleanRecords([row('2026-10-09', 'search', { cost_usd: -130.28 })]);
  assert.equal(rows[0].cost_usd, null);
  assert.ok(codes(issues).includes('negative_cost'));
});

test('a differently-cased name that collides with a real row is set aside, not merged', () => {
  const input = [
    row('2026-10-19', 'payments-api', { requests: 95398, errors: 445, p95_ms: 183, cost_usd: 96.98 }),
    row('2026-10-19', 'Payments-API', { requests: 588035, errors: 737, p95_ms: 46, cost_usd: 147.03 }),
    row('2026-10-18', 'web-gateway', { requests: 580000, p95_ms: 45 }),
    row('2026-10-20', 'web-gateway', { requests: 590000, p95_ms: 44 }),
  ];
  const { rows, issues } = cleanRecords(input);
  const payments = rows.filter((r) => r.service === 'payments-api');
  assert.equal(payments.length, 1);
  assert.equal(payments[0].requests, 95398, 'the real payments-api numbers must be untouched');
  assert.ok(codes(issues).includes('mislabeled_row_quarantined'));
  const q = issues.find((i) => i.code === 'mislabeled_row_quarantined');
  assert.match(q.message, /web-gateway/, 'should hint the traffic matches web-gateway');
});

test('a differently-cased name with no collision is normalised', () => {
  const { rows, issues } = cleanRecords([row('2026-10-01', 'Search')]);
  assert.equal(rows[0].service, 'search');
  assert.ok(codes(issues).includes('service_name_normalised'));
});

test('rows are sorted by date then service, and out-of-order input is reported', () => {
  const { rows, issues } = cleanRecords([
    row('2026-10-02', 'b'),
    row('2026-10-02', 'a'),
    row('2026-10-01', 'b'),
    row('2026-10-01', 'a'),
  ]);
  assert.deepEqual(rows.map((r) => `${r.date}/${r.service}`), ['2026-10-01/a', '2026-10-01/b', '2026-10-02/a', '2026-10-02/b']);
  assert.ok(codes(issues).includes('out_of_order'));
});

test('reports a service that is missing a day', () => {
  const { issues } = cleanRecords([
    row('2026-10-01', 'a'), row('2026-10-01', 'b'),
    row('2026-10-02', 'a'),
    row('2026-10-03', 'a'), row('2026-10-03', 'b'),
  ]);
  const missing = issues.filter((i) => i.code === 'missing_row');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].service, 'b');
  assert.equal(missing[0].date, '2026-10-02');
});

test('drops impossible rows instead of crashing', () => {
  const { rows, issues } = cleanRecords([
    row('2026-10-01', 'a'),
    row('not-a-date', 'a'),
    row('2026-10-02', 'a', { errors: 999999999 }),
    row('2026-10-03', 'a', { requests: -5 }),
    null,
  ]);
  assert.equal(rows.length, 1);
  assert.equal(issues.filter((i) => i.code === 'invalid_row').length, 4);
});

test('throws a clear error when the input is not an array', () => {
  assert.throws(() => cleanRecords({ nope: true }), /array/);
});

test('groupIssues groups by code, warnings first', () => {
  const grouped = groupIssues([
    { code: 'missing_p95', severity: 'info', date: 'd', service: 's', message: 'm' },
    { code: 'negative_cost', severity: 'warn', date: 'd', service: 's', message: 'm' },
    { code: 'missing_p95', severity: 'info', date: 'd2', service: 's', message: 'm' },
  ]);
  assert.equal(grouped[0].code, 'negative_cost');
  assert.equal(grouped[1].count, 2);
});

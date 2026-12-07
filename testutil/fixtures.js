'use strict';

/** Build a usage record with sensible defaults. */
function row(date, service, overrides = {}) {
  return {
    date,
    service,
    region: 'ap-south-1',
    requests: 100000,
    errors: 500,
    p95_ms: 100,
    cost_usd: 50,
    ...overrides,
  };
}

/** One row per service per day for `days` days starting 2026-10-01. */
function series(services, days, make) {
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const date = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
    for (const s of services) out.push(row(date, s, make ? make(s, i, date) : {}));
  }
  return out;
}

module.exports = { row, series };

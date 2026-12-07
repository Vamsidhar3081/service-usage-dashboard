'use strict';
/**
 * Turns cleaned rows into the numbers the page shows.
 *
 * Key choices (also explained in the README):
 *  - Error rate = sum(errors) / sum(requests). Never an average of daily rates,
 *    which would let a quiet Sunday count as much as a busy Monday.
 *  - Periods are compared against the immediately preceding period of equal
 *    length. Default is 7 days vs the 7 before, so each period holds every
 *    weekday once and the weekend dip doesn't look like a problem.
 *  - "Today" is the last date in the data, not the system clock.
 *  - p95 can't be averaged exactly; we use a request-weighted average of the
 *    daily p95s and say so. Missing p95s are excluded, never treated as 0.
 */

const DAY_MS = 86400000;
const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d, n) => fromMs(toMs(d) + n * DAY_MS);
const inclusiveDays = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY_MS) + 1;

const THRESHOLDS = {
  minRequests: 1000,       // ignore periods too small to judge
  errorRatio: 1.5,         // error rate must be >= 1.5x the previous period...
  errorAbsPoints: 0.005,   // ...and up by at least 0.5 percentage points
  latencyRatio: 1.3,       // p95 >= 1.3x previous...
  latencyAbsMs: 50,        // ...and up by at least 50 ms
  costPer1kRatio: 1.25,    // cost per 1k requests up 25%+
  costMinDollars: 10,      // ...and at least $10 in the period
  highRatio: 2,            // >= 2x counts as high severity
  chronicP95Ms: 800,       // slow in both periods = "chronic", not "getting worse"
};

function round(n, places = 2) {
  if (n === null || n === undefined) return null;
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

function aggregate(rows) {
  let requests = 0, errors = 0;
  let cost = 0, costRequests = 0, costRows = 0;
  let p95Weighted = 0, p95Requests = 0, p95Max = null, p95Rows = 0;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    if (r.cost_usd !== null) { cost += r.cost_usd; costRequests += r.requests; costRows += 1; }
    if (r.p95_ms !== null) {
      p95Weighted += r.p95_ms * r.requests;
      p95Requests += r.requests;
      p95Max = p95Max === null ? r.p95_ms : Math.max(p95Max, r.p95_ms);
      p95Rows += 1;
    }
  }
  return {
    rows: rows.length,
    requests,
    errors,
    errorRate: requests > 0 ? errors / requests : null,
    p95: p95Requests > 0 ? p95Weighted / p95Requests : null,
    p95Max,
    cost: costRows > 0 ? round(cost) : null,
    costPer1k: costRequests > 0 ? (cost / costRequests) * 1000 : null,
    rowsWithCost: costRows,
    rowsMissingCost: rows.length - costRows,
    rowsMissingP95: rows.length - p95Rows,
  };
}

/** Average per day-with-data, so a missing day doesn't look like a drop. */
const perDay = (total, days) => (total === null || total === undefined || !days ? null : total / days);

function change(cur, prev) {
  if (cur === null || cur === undefined || prev === null || prev === undefined) return { abs: null, pct: null, ratio: null };
  return {
    abs: cur - prev,
    pct: prev !== 0 ? (cur - prev) / prev : null,
    ratio: prev !== 0 ? cur / prev : null,
  };
}

function filterRows(rows, { service, from, to } = {}) {
  return rows.filter((r) => (!service || r.service === service) && (!from || r.date >= from) && (!to || r.date <= to));
}

/** Work out the period being looked at and the equal-length period before it. */
function resolvePeriod(minDate, maxDate, { from, to } = {}, defaultDays = 7) {
  const end = to || maxDate;
  const start = from || addDays(end, -(defaultDays - 1));
  if (start > end) throw new RangeError('"from" must not be after "to"');
  const days = inclusiveDays(start, end);
  const prevTo = addDays(start, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  return { from: start, to: end, days, prevFrom, prevTo, dataMin: minDate, dataMax: maxDate };
}

const pct1 = (x) => `${(x * 100).toFixed(x < 0.01 ? 2 : 1)}%`;
const ms0 = (x) => `${Math.round(x).toLocaleString('en-US')} ms`;

/** Decide what, if anything, is worth pointing out about one service. */
function assess(service, cur, prev) {
  const T = THRESHOLDS;
  const out = [];
  if (cur.requests < T.minRequests || prev.requests < T.minRequests) return out;

  if (cur.errorRate !== null && prev.errorRate !== null) {
    const ratio = prev.errorRate > 0 ? cur.errorRate / prev.errorRate : Infinity;
    const up = cur.errorRate - prev.errorRate;
    if (up >= T.errorAbsPoints && ratio >= T.errorRatio) {
      out.push({
        service, kind: 'errors', severity: ratio >= T.highRatio ? 'high' : 'medium',
        title: `${service} is failing more`,
        detail: `Error rate ${pct1(cur.errorRate)}, up from ${pct1(prev.errorRate)} in the previous period${Number.isFinite(ratio) ? ` (${ratio.toFixed(1)}×)` : ''}.`,
      });
    }
  }

  let latencyFlagged = false;
  if (cur.p95 !== null && prev.p95 !== null) {
    const ratio = cur.p95 / prev.p95;
    if (cur.p95 - prev.p95 >= T.latencyAbsMs && ratio >= T.latencyRatio) {
      latencyFlagged = true;
      out.push({
        service, kind: 'latency', severity: ratio >= T.highRatio ? 'high' : 'medium',
        title: `${service} is slower`,
        detail: `p95 latency ${ms0(cur.p95)}, up from ${ms0(prev.p95)} (${ratio.toFixed(1)}×). Worst single day: ${ms0(cur.p95Max)}.`,
      });
    }
  }

  if (!latencyFlagged && cur.p95 !== null && prev.p95 !== null && cur.p95 >= T.chronicP95Ms && prev.p95 >= T.chronicP95Ms) {
    out.push({
      service, kind: 'chronic_latency', severity: 'info',
      title: `${service} is consistently slow`,
      detail: `p95 latency is ${ms0(cur.p95)} (previous period ${ms0(prev.p95)}). Not getting worse, but slow either way.`,
    });
  }

  if (cur.costPer1k !== null && prev.costPer1k !== null && prev.costPer1k > 0) {
    const ratio = cur.costPer1k / prev.costPer1k;
    if (ratio >= T.costPer1kRatio && (cur.cost ?? 0) >= T.costMinDollars) {
      out.push({
        service, kind: 'cost', severity: 'medium',
        title: `${service} costs more per request`,
        detail: `$${cur.costPer1k.toFixed(3)} per 1,000 requests, up from $${prev.costPer1k.toFixed(3)} (${ratio.toFixed(1)}×).`,
      });
    }
  }
  return out;
}

const SEVERITY_RANK = { high: 0, medium: 1, info: 2 };

function dailyErrorRates(rows, from, to) {
  const byDate = new Map();
  for (const r of rows) {
    const e = byDate.get(r.date) || { requests: 0, errors: 0 };
    e.requests += r.requests;
    e.errors += r.errors;
    byDate.set(r.date, e);
  }
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const e = byDate.get(d);
    out.push({ date: d, errorRate: e && e.requests > 0 ? e.errors / e.requests : null });
  }
  return out;
}

/**
 * @param {object[]} allRows cleaned rows
 * @param {{service?: string, from?: string, to?: string}} opts
 */
function summarize(allRows, opts = {}) {
  if (!allRows.length) {
    return { empty: true, period: null, totals: null, services: [], insights: [] };
  }
  const minDate = allRows[0].date;
  const maxDate = allRows[allRows.length - 1].date;
  const period = resolvePeriod(minDate, maxDate, opts);
  const scoped = filterRows(allRows, { service: opts.service });
  const within = (a, b) => scoped.filter((r) => r.date >= a && r.date <= b);

  const curRows = within(period.from, period.to);
  const prevRows = within(period.prevFrom, period.prevTo);

  const names = [...new Set(scoped.map((r) => r.service))].sort();
  const services = [];
  const insights = [];
  for (const name of names) {
    const mine = scoped.filter((r) => r.service === name);
    const cur = aggregate(mine.filter((r) => r.date >= period.from && r.date <= period.to));
    const prev = aggregate(mine.filter((r) => r.date >= period.prevFrom && r.date <= period.prevTo));
    const found = assess(name, cur, prev);
    insights.push(...found);
    const worst = found.length ? found.map((f) => f.severity).sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])[0] : null;
    services.push({
      service: name,
      region: mine[mine.length - 1].region,
      current: cur,
      previous: prev,
      change: {
        errorRate: change(cur.errorRate, prev.errorRate),
        p95: change(cur.p95, prev.p95),
        cost: change(perDay(cur.cost, cur.rowsWithCost), perDay(prev.cost, prev.rowsWithCost)),
        requests: change(perDay(cur.requests, cur.rows), perDay(prev.requests, prev.rows)),
      },
      status: worst === 'high' || worst === 'medium' ? 'attention' : worst === 'info' ? 'watch' : 'ok',
      trend: dailyErrorRates(mine, period.prevFrom, period.to),
    });
  }

  const statusRank = { attention: 0, watch: 1, ok: 2 };
  services.sort((a, b) => statusRank[a.status] - statusRank[b.status] || (b.current.errorRate ?? 0) - (a.current.errorRate ?? 0));
  insights.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.service.localeCompare(b.service));

  const current = aggregate(curRows);
  const previous = aggregate(prevRows);

  // Totals can't be compared raw if a service is missing a day in one period.
  // Compare the summed per-service daily run-rate instead.
  const sumRate = (which, pick, count) =>
    services.reduce((acc, s) => {
      const r = perDay(s[which][pick], s[which][count]);
      return r === null ? acc : acc + r;
    }, 0);
  const haveCost = (which) => services.some((s) => s[which].rowsWithCost > 0);
  const haveRows = (which) => services.some((s) => s[which].rows > 0);
  const rate = (which, pick, count, have) => (have(which) ? sumRate(which, pick, count) : null);
  const prevInData = period.prevFrom >= minDate;
  const gaps = services
    .filter((s) => s.current.rows !== period.days || (prevInData && s.previous.rows !== period.days))
    .map((s) => ({ service: s.service, currentDays: s.current.rows, previousDays: s.previous.rows, expectedDays: period.days }));

  // Headline latency: one service -> its own p95. All services -> the slowest
  // service, because a traffic-weighted blend would just describe web-gateway.
  let latency;
  if (names.length === 1) {
    latency = { service: names[0], value: current.p95, previous: previous.p95, scope: 'service' };
  } else {
    const slowest = services.filter((s) => s.current.p95 !== null).sort((a, b) => b.current.p95 - a.current.p95)[0];
    latency = slowest
      ? { service: slowest.service, value: slowest.current.p95, previous: slowest.previous.p95, scope: 'slowest' }
      : { service: null, value: null, previous: null, scope: 'slowest' };
  }

  return {
    empty: false,
    scope: opts.service || 'all',
    period,
    totals: {
      current,
      previous,
      change: {
        errorRate: change(current.errorRate, previous.errorRate),
        cost: change(rate('current', 'cost', 'rowsWithCost', haveCost), rate('previous', 'cost', 'rowsWithCost', haveCost)),
        costPer1k: change(current.costPer1k, previous.costPer1k),
        requests: change(rate('current', 'requests', 'rows', haveRows), rate('previous', 'requests', 'rows', haveRows)),
      },
      gaps,
      latency: { ...latency, change: change(latency.value, latency.previous) },
    },
    services,
    insights,
  };
}

module.exports = { aggregate, change, filterRows, resolvePeriod, assess, summarize, addDays, THRESHOLDS };

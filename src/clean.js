'use strict';
/**
 * Data cleaning. Pure functions, no I/O, so they are easy to test.
 *
 * Philosophy: never silently invent or merge data. Every fix is either
 * (a) lossless (drop an exact duplicate, sort rows), or
 * (b) conservative (turn an untrustworthy value into null so it is left out of
 *     the maths) -- and every fix is recorded as an "issue" the page can show.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALUE_FIELDS = ['region', 'requests', 'errors', 'p95_ms', 'cost_usd'];

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const sameValues = (a, b) => VALUE_FIELDS.every((k) => a[k] === b[k]);

function allDates(min, max) {
  const out = [];
  for (let t = Date.parse(`${min}T00:00:00Z`); t <= Date.parse(`${max}T00:00:00Z`); t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * @param {unknown} raw parsed JSON (expected: array of usage records)
 * @returns {{rows: object[], issues: object[], stats: {input: number, kept: number}}}
 */
function cleanRecords(raw) {
  if (!Array.isArray(raw)) throw new TypeError('Expected an array of usage records');

  const issues = [];
  const note = (code, severity, date, service, message) =>
    issues.push({ code, severity, date: date ?? null, service: service ?? null, message });

  // ---- Pass 1: structural validation + out-of-order detection -------------
  const candidates = [];
  let latestSeen = '';
  raw.forEach((r, i) => {
    if (r === null || typeof r !== 'object' || Array.isArray(r)) {
      note('invalid_row', 'warn', null, null, `Row ${i} is not an object, so it was dropped.`);
      return;
    }
    const name = typeof r.service === 'string' ? r.service.trim() : '';
    if (!isValidDate(r.date) || !name) {
      note('invalid_row', 'warn', r.date, r.service, `Row ${i} has a missing or invalid date/service, so it was dropped.`);
      return;
    }
    if (!isCount(r.requests) || !isCount(r.errors) || r.errors > r.requests) {
      note('invalid_row', 'warn', r.date, name, `Row ${i} has impossible request/error counts, so it was dropped.`);
      return;
    }
    if (r.date < latestSeen) {
      note('out_of_order', 'info', r.date, name, `Row appeared after later dates in the file; rows are sorted before use.`);
    } else {
      latestSeen = r.date;
    }
    candidates.push({ ...r, service: name });
  });

  // ---- Pass 2: duplicates and service-name variants -----------------------
  // Rows whose name is already lower-case are the "canonical" ones. A row such
  // as "Payments-API" is a *variant*: we only fold it into the canonical name
  // when that cannot collide with an existing row. If it does collide (same
  // date + service, different numbers) we do NOT merge -- we set it aside.
  const byKey = new Map(); // "date|service" -> row
  const accepted = [];
  const quarantined = [];

  const place = (row, canonicalName, isVariant) => {
    const key = `${row.date}|${canonicalName}`;
    const existing = byKey.get(key);
    if (!existing) {
      const normalised = { ...row, service: canonicalName };
      byKey.set(key, normalised);
      accepted.push(normalised);
      if (isVariant) {
        note('service_name_normalised', 'info', row.date, canonicalName,
          `"${row.service}" was treated as "${canonicalName}" (no conflicting row existed).`);
      }
      return;
    }
    if (sameValues(existing, row)) {
      note('duplicate_dropped', 'info', row.date, canonicalName,
        `Exact duplicate of another ${canonicalName} row; one copy was dropped.`);
    } else if (isVariant) {
      quarantined.push(row);
    } else {
      note('conflicting_duplicate', 'warn', row.date, canonicalName,
        `Two ${canonicalName} rows for the same day disagree; kept the first and dropped the second.`);
    }
  };

  candidates.filter((r) => r.service === r.service.toLowerCase()).forEach((r) => place(r, r.service, false));
  candidates.filter((r) => r.service !== r.service.toLowerCase()).forEach((r) => place(r, r.service.toLowerCase(), true));

  // ---- Pass 3: per-value cleaning (keep the row, null the bad value) ------
  const rows = accepted.map((r) => {
    let p95 = r.p95_ms;
    if (p95 === null || p95 === undefined) {
      note('missing_p95', 'info', r.date, r.service, 'p95 latency is missing; left out of latency figures (not treated as 0).');
      p95 = null;
    } else if (!isNumber(p95) || p95 < 0) {
      note('invalid_p95', 'warn', r.date, r.service, `p95 latency (${p95}) is not valid; left out of latency figures.`);
      p95 = null;
    }

    let cost = r.cost_usd;
    if (cost === null || cost === undefined || !isNumber(cost)) {
      note('missing_cost', 'warn', r.date, r.service, 'Cost is missing or not a number; left out of cost totals.');
      cost = null;
    } else if (cost < 0) {
      note('negative_cost', 'warn', r.date, r.service,
        `Cost is negative (${cost}); likely a sign error. Left out of cost totals rather than guessing a fix.`);
      cost = null;
    }

    return {
      date: r.date,
      service: r.service,
      region: typeof r.region === 'string' ? r.region : null,
      requests: r.requests,
      errors: r.errors,
      p95_ms: p95,
      cost_usd: cost,
    };
  });

  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service < b.service ? -1 : a.service > b.service ? 1 : 0));

  // ---- Pass 4: gaps (every service should have a row every day) -----------
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const present = new Set(rows.map((r) => `${r.date}|${r.service}`));
  const days = rows.length ? allDates(rows[0].date, rows[rows.length - 1].date) : [];
  const missing = [];
  for (const service of services) {
    for (const date of days) {
      if (!present.has(`${date}|${service}`)) missing.push({ date, service });
    }
  }

  // Now explain quarantined rows, and hint at which missing row they might be.
  const typicalRequests = new Map(services.map((s) => [s, median(rows.filter((r) => r.service === s).map((r) => r.requests))]));
  for (const q of quarantined) {
    const lower = q.service.toLowerCase();
    const candidatesForSlot = missing
      .filter((m) => m.date === q.date)
      .filter((m) => {
        const t = typicalRequests.get(m.service);
        return t > 0 && q.requests / t > 0.8 && q.requests / t < 1.25;
      });
    const hint = candidatesForSlot.length === 1
      ? ` Its traffic level matches ${candidatesForSlot[0].service}, which has no row that day, so it may be a mislabeled ${candidatesForSlot[0].service} row. That is a guess; please check the source.`
      : ' Please check the source.';
    note('mislabeled_row_quarantined', 'warn', q.date, q.service,
      `"${q.service}" on ${q.date} collides with an existing ${lower} row but has different numbers, so it was set aside instead of being merged.${hint}`);
  }

  for (const m of missing) {
    note('missing_row', 'warn', m.date, m.service, `No row for ${m.service} on ${m.date}; that day is simply absent from its totals.`);
  }

  return { rows, issues, stats: { input: raw.length, kept: rows.length } };
}

const TITLES = {
  mislabeled_row_quarantined: 'Row set aside (looks mislabeled)',
  missing_row: 'Missing day for a service',
  negative_cost: 'Negative cost excluded',
  missing_cost: 'Missing cost excluded',
  missing_p95: 'Missing p95 latency',
  invalid_p95: 'Invalid p95 latency',
  duplicate_dropped: 'Exact duplicate dropped',
  conflicting_duplicate: 'Conflicting duplicate dropped',
  service_name_normalised: 'Service name normalised',
  out_of_order: 'Rows out of date order',
  invalid_row: 'Invalid row dropped',
};

/** Group flat issues by code for display, most serious first. */
function groupIssues(issues) {
  const groups = new Map();
  for (const issue of issues) {
    if (!groups.has(issue.code)) {
      groups.set(issue.code, { code: issue.code, severity: issue.severity, title: TITLES[issue.code] || issue.code, count: 0, items: [] });
    }
    const g = groups.get(issue.code);
    g.count += 1;
    g.items.push({ date: issue.date, service: issue.service, message: issue.message });
  }
  const rank = { warn: 0, info: 1 };
  return [...groups.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || b.count - a.count);
}

module.exports = { cleanRecords, groupIssues, isValidDate };

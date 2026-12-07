'use strict';
/**
 * Transport-independent API. Given a path and query string it returns
 * { status, body }. Used by both the local Node server (src/server.js)
 * and the Vercel serverless functions (api/*.js), so behaviour is identical.
 */

const { cleanRecords, groupIssues, isValidDate } = require('./clean');
const { summarize, filterRows } = require('./analyze');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {unknown} raw parsed dataset (array of records) */
function createApi(raw) {
  const { rows, issues, stats } = cleanRecords(raw);
  const quality = { input: stats.input, kept: stats.kept, issues: groupIssues(issues) };
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const meta = {
    services,
    minDate: rows.length ? rows[0].date : null,
    maxDate: rows.length ? rows[rows.length - 1].date : null,
  };

  function parseQuery(params) {
    const service = params.get('service') || '';
    const from = params.get('from') || '';
    const to = params.get('to') || '';
    if (service && !services.includes(service)) throw new HttpError(400, `Unknown service "${service}"`);
    if (from && !isValidDate(from)) throw new HttpError(400, '"from" must be a date like 2026-10-01');
    if (to && !isValidDate(to)) throw new HttpError(400, '"to" must be a date like 2026-10-30');
    if (from && to && from > to) throw new HttpError(400, '"from" must not be after "to"');
    return { service: service || undefined, from: from || undefined, to: to || undefined };
  }

  /** @returns {{status: number, body: object}} */
  function handle(pathname, params = new URLSearchParams()) {
    try {
      switch (pathname) {
        case '/api/meta':
          return { status: 200, body: meta };
        case '/api/usage': {
          const data = filterRows(rows, parseQuery(params));
          return { status: 200, body: { count: data.length, rows: data } };
        }
        case '/api/summary':
          return { status: 200, body: { ...summarize(rows, parseQuery(params)), meta } };
        case '/api/data-quality':
          return { status: 200, body: quality };
        default:
          throw new HttpError(404, 'Not found');
      }
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, body: { error: err.message } };
      if (err instanceof RangeError) return { status: 400, body: { error: err.message } };
      console.error(err);
      return { status: 500, body: { error: 'Internal error' } };
    }
  }

  return { handle, meta };
}

module.exports = { createApi };

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { cleanRecords, groupIssues, isValidDate } = require('./clean');
const { summarize, filterRows } = require('./analyze');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_DATA_FILE = path.join(__dirname, '..', 'data', 'service-usage.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

/**
 * @param {unknown} raw parsed dataset (array of records)
 * @returns {http.Server}
 */
function createServer(raw) {
  const { rows, issues, stats } = cleanRecords(raw);
  const quality = { input: stats.input, kept: stats.kept, issues: groupIssues(issues) };
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const meta = {
    services,
    minDate: rows.length ? rows[0].date : null,
    maxDate: rows.length ? rows[rows.length - 1].date : null,
  };

  function parseQuery(url) {
    const service = url.searchParams.get('service') || '';
    const from = url.searchParams.get('from') || '';
    const to = url.searchParams.get('to') || '';
    if (service && !services.includes(service)) throw new HttpError(400, `Unknown service "${service}"`);
    if (from && !isValidDate(from)) throw new HttpError(400, '"from" must be a date like 2026-10-01');
    if (to && !isValidDate(to)) throw new HttpError(400, '"to" must be a date like 2026-10-30');
    if (from && to && from > to) throw new HttpError(400, '"from" must not be after "to"');
    return { service: service || undefined, from: from || undefined, to: to || undefined };
  }

  function handleApi(url, res) {
    switch (url.pathname) {
      case '/api/meta':
        return sendJson(res, 200, meta);
      case '/api/usage': {
        const q = parseQuery(url);
        const data = filterRows(rows, q);
        return sendJson(res, 200, { count: data.length, rows: data });
      }
      case '/api/summary':
        return sendJson(res, 200, { ...summarize(rows, parseQuery(url)), meta });
      case '/api/data-quality':
        return sendJson(res, 200, quality);
      default:
        throw new HttpError(404, 'Not found');
    }
  }

  function handleStatic(url, req, res) {
    const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) return sendJson(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : buf);
    });
  }

  return http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return handleApi(url, res);
      return handleStatic(url, req, res);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      if (err instanceof RangeError) return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Internal error' });
    }
  });
}

function loadRaw(file = process.env.DATA_FILE || DEFAULT_DATA_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

if (require.main === module) {
  let raw;
  try {
    raw = loadRaw();
  } catch (err) {
    console.error(`Could not read the dataset: ${err.message}`);
    process.exit(1);
  }
  const port = Number(process.env.PORT) || 3000;
  createServer(raw).listen(port, () => console.log(`Dashboard running at http://localhost:${port}`));
}

module.exports = { createServer, loadRaw };

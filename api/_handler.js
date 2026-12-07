'use strict';
// Shared by the Vercel functions in this folder (files starting with "_" are not endpoints).
// The dataset is required (not read at runtime) so Vercel bundles it with the function.
const { createApi } = require('../src/api');
const raw = require('../data/service-usage.json');

const api = createApi(raw);

module.exports = (pathname) => (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { status, body } = api.handle(pathname, url.searchParams);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

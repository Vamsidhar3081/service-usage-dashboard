# Notes for AI coding agents

Take-home project: a single-page dashboard over `data/service-usage.json` (30 days, 8 services).

- Run: `npm start` (port 3000). Test: `npm test`. Node 18+, **zero dependencies**; keep it that way.
- `src/clean.js` and `src/analyze.js` are pure; put logic there, not in `server.js`.
- Cleaning rule: never silently invent or merge data. Fix losslessly, or null the bad value, and record an issue.
- Every behaviour change needs a test in `test/`. Run `npm test` before finishing.
- Frontend is plain JS in `public/`. Escape all dynamic strings with `esc()`.
- Don't commit secrets. The README's "Process" section is for the human author to fill in.

Possible next steps: free-text search over services, per-service thresholds, a larger trend chart.

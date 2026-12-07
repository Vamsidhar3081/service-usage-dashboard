# Service health: morning dashboard

One page an operations lead can open first thing and decide from in a couple of minutes.
It serves 30 days of usage data for 8 services through a small API, cleans the data,
and answers three questions: **is anything failing more, is anything slower, is cost drifting?**

## Run it

```bash
npm start        # http://localhost:3000
npm test         # 25 tests, built-in node:test runner
```

Needs Node 18+. **No dependencies, so there is no `npm install` step.**
The dataset from the brief is included at `data/service-usage.json`. If it is ever missing, `npm start` downloads it once from the URL in the brief. Options: `PORT=4000 npm start`, `DATA_FILE=/path/file.json npm start`.

## Deploy (Vercel)

The same code runs on Vercel with no build step: `public/` is served as static files and each file in `api/` is a serverless function that calls the shared logic in `src/api.js`. Import the repo in Vercel and deploy with the default settings (`vercel.json` already sets the output folder). Locally, `npm start` runs the same API through a plain Node server.

## What the page shows

- **Needs attention** (top of the page): plain-language flags such as "search is failing more: error rate 3.7%, up from 1.2% (3.0×)". A service that is slow but stable (`reports`, about 940 ms every week) is shown as *Watch*, not as getting worse, because those need different responses.
- **Three numbers**, each compared with the previous period of equal length:
  1. **Error rate**: total errors / total requests.
  2. **p95 latency**: for "all services", the *slowest* service (a traffic-weighted blend would just describe web-gateway); for one service, its own.
  3. **Cost**, with cost per 1,000 requests.
- **By service** table with a 14-day error-rate sparkline. Click a service name to filter.
- **Filters:** service, plus a date range. The URL keeps the state, so a filtered view can be shared.
- **Data notes** (collapsed at the bottom): everything the cleaner changed, so nothing is silent.

"Today" is the last date in the dataset (2026-10-30), not the system clock. Default comparison is the last 7 days against the 7 before.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/meta` | service names, first and last date |
| `GET /api/summary?service=&from=&to=` | everything the page renders (totals, per-service, insights) |
| `GET /api/usage?service=&from=&to=` | cleaned daily rows |
| `GET /api/data-quality` | what the cleaner found and did, grouped |

Bad input (unknown service, malformed or reversed dates) returns `400` with a message.

## The data problems I found and what I did

| Problem | What I did | Why |
|---|---|---|
| `payments-api` on 10-12 appears twice, identical | Dropped one copy | Lossless |
| `p95_ms` is `null` (media-resize 10-05, auth-api 10-15) | Kept the row; left the value out of latency maths | Treating it as 0 ms would flatter the service |
| `search` 10-09 has `cost_usd: -130.28` | Left out of cost totals and flagged. **Did not flip the sign.** | Probably a sign error (neighbours are about 130), but guessing a fix is a decision for the data owner. |
| `"Payments-API"` on 10-19 (588k requests, p95 46 ms) | **Set aside, not merged into `payments-api`.** Flagged with a hint. | It collides with the real `payments-api` row for that day, and its numbers look like `web-gateway`, which has no row that day. A case-insensitive merge would double-count payments-api with the wrong numbers. It is only a guess that it is web-gateway. |
| `ledger` 10-25 appears after the 10-26 rows | Sort by date | Lossless |
| `web-gateway` has no 10-19 row (consequence of the above) | Reported as a missing day. Request and cost changes are compared as **per-day averages** and the page says so. | Otherwise web-gateway looked like it grew 19% week over week. I caught this in the first screenshot, and a test covers it. |
| Weekends have about half the traffic | Compare whole 7-day windows, never day against previous day | A normal Sunday would otherwise look like an outage |

Other choices worth knowing:
- Error rate is `sum(errors)/sum(requests)`, never an average of daily rates.
- p95 can't be averaged exactly. I use a request-weighted average of daily p95s and say so on the page.
- A service is only flagged if it moved enough in both relative and absolute terms (for example error rate at least 1.5× *and* at least 0.5 points higher), so tiny numbers don't cause alarms. All thresholds are in `THRESHOLDS` at the top of `src/analyze.js`.

## Tests

`npm test` covers the data handling (`test/clean.test.js`), the maths and flagging (`test/analyze.test.js`), and the API (`test/server.test.js`). The last file includes one check against the real dataset that runs automatically once `data/service-usage.json` exists.

## What I did not do

- No free-text search.
- No charts beyond the sparklines.
- Thresholds are hand-picked from this one 30-day sample. They have not been tuned against any longer history.

## One thing I'd change

The alert thresholds are constants I chose by eye. I'd make them per-service and learn them from history, so that `reports` (always slow) and `web-gateway` (very large) are judged against their own normal rather than one global rule.

## Process

I used Codex to help me get from the brief to a working first version: a small Node API, the data-cleaning and summary logic, and a plain JavaScript dashboard. I asked it to keep the page focused on the questions an operations lead would ask first thing in the morning, rather than just showing the raw data.

As I worked through it, I made a couple of choices that mattered to me. I did not want the app to guess when the source data looked wrong, so bad or ambiguous values are called out in the data notes instead of being silently changed. I also wanted the comparisons to be fair, so the default view looks at the latest seven days alongside the previous seven days. That avoids treating normal day-to-day changes as a problem. I kept the implementation intentionally simple as well: no dependencies, framework, or charting library.

Before finishing, I ran the app locally, tried the service and date filters, and checked that the page draws attention to the `search` regression in the latest data. I also ran `npm test` to check the data handling, calculations, alert logic, and API behaviour.

## Layout

```
src/clean.js      data cleaning, pure functions, no I/O
src/analyze.js    aggregation, period comparison, flagging
src/api.js        the API itself: path + query in, status + JSON out (no HTTP details)
src/server.js     local server: calls src/api.js and serves public/ (node:http)
api/              Vercel serverless functions: thin wrappers around src/api.js
public/           the page (index.html, app.js, styles.css)
scripts/          ensure-data.js (one-time download)
test/             node:test suites
```

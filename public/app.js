(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- formatting ----------
  const fmtInt = (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));
  const fmtPct = (x) => (x == null ? '–' : `${(x * 100).toFixed(x < 0.01 ? 2 : 1)}%`);
  const fmtMs = (n) => (n == null ? '–' : `${Math.round(n).toLocaleString('en-US')} ms`);
  const fmtMoney = (n) => (n == null ? '–' : `$${Math.round(n).toLocaleString('en-US')}`);
  const fmtMoney3 = (n) => (n == null ? '–' : `$${n.toFixed(3)}`);
  const day = (d, withYear) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });

  // ---------- change indicators ----------
  // kind: 'rate' (percentage points), 'ms', 'money'. Higher is worse for rate/ms.
  function delta(kind, ch) {
    if (!ch || ch.abs == null) return { cls: 'na', text: 'no earlier period to compare' };
    const flat = ch.pct != null && Math.abs(ch.pct) < 0.05;
    if (flat) return { cls: 'flat', text: 'about the same' };
    const up = ch.abs > 0;
    const arrow = up ? '▲' : '▼';
    const sign = up ? '+' : '−';
    const mag = Math.abs(ch.abs);
    const ratio = ch.ratio != null && (ch.ratio >= 1.5 || ch.ratio <= 0.67) ? ` (${ch.ratio.toFixed(1)}×)` : '';
    let text;
    let cls;
    if (kind === 'rate') {
      text = `${sign}${(mag * 100).toFixed(mag < 0.001 ? 2 : 1)} pts${ratio}`;
      cls = up ? 'bad' : 'good';
    } else if (kind === 'ms') {
      text = `${sign}${Math.round(mag).toLocaleString('en-US')} ms${ratio}`;
      cls = up ? 'bad' : 'good';
    } else {
      text = `${sign}$${Math.round(mag).toLocaleString('en-US')} (${sign}${Math.abs(ch.pct * 100).toFixed(0)}%)`;
      cls = up && ch.pct >= 0.25 ? 'bad' : 'flat';
    }
    return { cls, text: `<span aria-hidden="true">${arrow}</span> ${esc(text)}`, raw: true };
  }
  const deltaHtml = (kind, ch, suffix = '') => {
    const d = delta(kind, ch);
    return `<span class="delta ${d.cls}">${d.raw ? d.text : esc(d.text)}${suffix}</span>`;
  };

  const pctChange = (ch) => {
    if (ch.pct == null) return '';
    const n = Math.round(Math.abs(ch.pct * 100));
    return `<span class="delta flat">${n === 0 ? '' : ch.pct >= 0 ? '+' : '−'}${n}%</span>`;
  };

  // ---------- state ----------
  const state = { service: '', from: '', to: '' };
  let meta = null;
  let requestId = 0;

  function readUrl() {
    const p = new URLSearchParams(location.search);
    state.service = p.get('service') || '';
    state.from = p.get('from') || '';
    state.to = p.get('to') || '';
  }
  function writeUrl() {
    const p = new URLSearchParams();
    for (const k of ['service', 'from', 'to']) if (state[k]) p.set(k, state[k]);
    const qs = p.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  }
  function syncControls() {
    $('service').value = state.service;
    $('from').value = state.from;
    $('to').value = state.to;
  }

  // ---------- rendering ----------
  function showError(msg) {
    const el = $('error');
    el.hidden = !msg;
    el.textContent = msg || '';
  }

  function renderPeriod(s) {
    const p = s.period;
    let text = `${day(p.from)} to ${day(p.to, true)}, compared with ${day(p.prevFrom)} to ${day(p.prevTo)}.`;
    if (p.prevFrom < p.dataMin) text += ' Part of the comparison period is before the data starts.';
    if (p.days % 7 !== 0) text += ' This range is not a whole number of weeks, so weekend dips can look like changes.';
    const gaps = s.totals.gaps || [];
    if (gaps.length) {
      const names = gaps.map((g) => g.service).join(', ');
      text += ` Missing days for ${names}, so request and cost changes compare per-day averages.`;
    }
    $('period').textContent = text;
  }

  function renderInsights(s) {
    const ul = $('insights');
    if (!s.insights.length) {
      ul.innerHTML = '<li class="quiet">Nothing unusual compared with the previous period.</li>';
      return;
    }
    const tags = { high: 'Getting worse', medium: 'Worth a look', info: 'Watch' };
    ul.innerHTML = s.insights
      .map(
        (i) => `<li class="insight ${i.severity}">
          <div class="title"><span class="tag">${tags[i.severity]}</span>${esc(i.title)}</div>
          <div class="detail">${esc(i.detail)}</div>
          ${s.scope === 'all' ? `<button type="button" class="plain focus" data-service="${esc(i.service)}">Show ${esc(i.service)} only</button>` : ''}
        </li>`
      )
      .join('');
  }

  function renderKpis(s) {
    const t = s.totals;
    const lat = t.latency;
    const latLabel = lat.scope === 'slowest' ? `Slowest service p95${lat.service ? ` (${lat.service})` : ''}` : `p95 latency (${lat.service})`;
    const costNote = t.current.rowsMissingCost ? ` Excludes ${t.current.rowsMissingCost} row(s) with a missing or invalid cost.` : '';
    const p95Note = t.current.rowsMissingP95 ? ` ${t.current.rowsMissingP95} day(s) had no p95 and are left out.` : '';
    const kpis = [
      {
        label: 'Error rate',
        value: fmtPct(t.current.errorRate),
        delta: deltaHtml('rate', t.change.errorRate, ' vs previous'),
        foot: `${fmtInt(t.current.errors)} failed of ${fmtInt(t.current.requests)} requests.`,
      },
      {
        label: latLabel,
        value: fmtMs(lat.value),
        delta: deltaHtml('ms', lat.change, ' vs previous'),
        foot: `Request-weighted average of daily p95 values.${p95Note}`,
      },
      {
        label: 'Cost',
        value: fmtMoney(t.current.cost),
        delta: deltaHtml('money', t.change.cost, ' vs previous'),
        foot: `${fmtMoney3(t.current.costPer1k)} per 1,000 requests.${costNote}`,
      },
    ];
    $('kpis').innerHTML = kpis
      .map((k) => `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="value">${esc(k.value)}</div>${k.delta}<div class="foot">${esc(k.foot)}</div></div>`)
      .join('');
  }

  function spark(svc, periodFrom) {
    const vals = svc.trend.map((t) => t.errorRate);
    const known = vals.filter((v) => v != null);
    if (known.length < 2) return '<span class="region">not enough data</span>';
    const W = 100, H = 28, pad = 3;
    const max = Math.max(...known, 0.0001);
    const n = vals.length;
    const x = (i) => pad + (i * (W - 2 * pad)) / (n - 1 || 1);
    const y = (v) => H - pad - (v / max) * (H - 2 * pad);
    const pts = vals.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
    const split = svc.trend.findIndex((t) => t.date >= periodFrom);
    const last = pts[pts.length - 1];
    const label = `Daily error rate for ${svc.service}, ${day(svc.trend[0].date)} to ${day(svc.trend[n - 1].date)}. Dashed line marks the start of the current period.`;
    return `<svg class="spark ${svc.status}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
      ${split > 0 ? `<line x1="${x(split).toFixed(1)}" y1="2" x2="${x(split).toFixed(1)}" y2="${H - 2}"/>` : ''}
      <polyline points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}"/>
      <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.4"/>
    </svg>`;
  }

  function renderTable(s) {
    const statusText = { attention: 'Needs attention', watch: 'Watch', ok: 'OK' };
    $('services-table').querySelector('tbody').innerHTML = s.services
      .map((v) => {
        const c = v.current;
        return `<tr>
          <th scope="row"><button type="button" class="link" data-service="${esc(v.service)}" title="Show ${esc(v.service)} only">${esc(v.service)}</button><span class="region">${esc(v.region || '')}</span></th>
          <td class="num">${fmtInt(c.requests)}<span class="sub">${pctChange(v.change.requests)}</span></td>
          <td class="num">${fmtPct(c.errorRate)}<span class="sub">${deltaHtml('rate', v.change.errorRate)}</span></td>
          <td class="num">${fmtMs(c.p95)}<span class="sub">${deltaHtml('ms', v.change.p95)}</span></td>
          <td class="num">${fmtMoney(c.cost)}<span class="sub">${deltaHtml('money', v.change.cost)}</span></td>
          <td>${spark(v, s.period.from)}</td>
          <td><span class="status ${v.status}">${statusText[v.status]}</span></td>
        </tr>`;
      })
      .join('');
  }

  function render(s) {
    showError('');
    if (s.empty) {
      showError('There is no usable data to show.');
      return;
    }
    renderPeriod(s);
    renderInsights(s);
    renderKpis(s);
    renderTable(s);
  }

  function renderNotes(q) {
    const warn = q.issues.filter((g) => g.severity === 'warn').length;
    $('notes-summary').textContent =
      `Data notes: ${q.issues.length} kind${q.issues.length === 1 ? '' : 's'} of problem found, ${q.kept} of ${q.input} rows used${warn ? ` (${warn} worth checking at the source)` : ''}`;
    $('notes-body').innerHTML = q.issues
      .map((g) => {
        const shown = g.items.slice(0, 5);
        const rest = g.items.length - shown.length;
        return `<div class="group">
          <h3><span class="sev ${g.severity}">${g.severity === 'warn' ? 'Check' : 'Handled'}</span>${esc(g.title)} (${g.count})</h3>
          <ul>
            ${shown.map((i) => `<li>${i.date && !i.message.includes(i.date) ? `${esc(i.date)}, ${esc(i.service || '')}: ` : ''}${esc(i.message)}</li>`).join('')}
            ${rest > 0 ? `<li class="more">and ${rest} more</li>` : ''}
          </ul>
        </div>`;
      })
      .join('');
  }

  // ---------- data loading ----------
  async function getJson(url) {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }

  async function load() {
    const id = ++requestId;
    const qs = new URLSearchParams();
    for (const k of ['service', 'from', 'to']) if (state[k]) qs.set(k, state[k]);
    try {
      const data = await getJson(`/api/summary?${qs}`);
      if (id === requestId) render(data); // ignore out-of-date responses
    } catch (err) {
      if (id === requestId) showError(`Could not load the summary: ${err.message}`);
    }
  }

  function setState(patch) {
    Object.assign(state, patch);
    writeUrl();
    syncControls();
    load();
  }

  async function init() {
    readUrl();
    try {
      meta = await getJson('/api/meta');
    } catch (err) {
      showError(`Could not reach the API: ${err.message}`);
      return;
    }
    $('service').insertAdjacentHTML('beforeend', meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    for (const id of ['from', 'to']) {
      $(id).min = meta.minDate;
      $(id).max = meta.maxDate;
    }
    syncControls();

    $('service').addEventListener('change', (e) => setState({ service: e.target.value }));
    $('from').addEventListener('change', (e) => setState({ from: e.target.value }));
    $('to').addEventListener('change', (e) => setState({ to: e.target.value }));
    $('reset').addEventListener('click', () => setState({ service: '', from: '', to: '' }));
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-service]');
      if (btn) setState({ service: state.service === btn.dataset.service ? '' : btn.dataset.service });
    });

    getJson('/api/data-quality').then(renderNotes).catch(() => {});
    load();
  }

  init();
})();

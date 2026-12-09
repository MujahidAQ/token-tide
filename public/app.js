/* Token Tide — dashboard client. Plain JS, charts drawn by hand in SVG. */
(() => {
  'use strict';

  // ---------- Constants & helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const TYPES = [
    { key: 'input', label: 'Input', col: 6 },
    { key: 'output', label: 'Output', col: 7 },
    { key: 'cacheWrite', label: 'Cache write', col: 8 },
    { key: 'cacheRead', label: 'Cache read', col: 9 },
  ];
  const C = { S: 0, D: 1, H: 2, M: 3, P: 4, CLOUD: 5, RESP: 10, LAST: 11, F: 12, FIRST: 13, SUB: 14 };
  const NF = new Intl.NumberFormat('en-US');
  const CF = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const fmt = (n) => NF.format(Math.round(n));
  const compact = (n) => CF.format(n);
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : 0);
  const fmtPct = (p) => (p === 0 ? '0%' : p < 0.1 ? '<0.1%' : p < 10 ? p.toFixed(1) + '%' : Math.round(p) + '%');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STORE_KEY = 'token-tide.filters.v1';

  const pad = (n) => String(n).padStart(2, '0');
  const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return dayStr(d); };
  const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
  const dayList = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
  const fmtDay = (s, opts = { month: 'short', day: 'numeric' }) => parseDay(s).toLocaleDateString('en-US', opts);
  const fmtDayLong = (s) => parseDay(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  /** Show home-relative paths as ~ (display only). */
  const tilde = (p) => String(p).replace(/^\/Users\/[^/]+|^\/home\/[^/]+|^[A-Za-z]:\\Users\\[^\\]+/, '~');
  function relDay(ts) {
    const d = dayStr(new Date(ts)), today = dayStr(new Date());
    if (d === today) return 'Today';
    if (d === addDays(today, -1)) return 'Yesterday';
    const sameYear = d.slice(0, 4) === today.slice(0, 4);
    return fmtDay(d, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // Allow ?theme=dark|light for checking themes.
  const qp = new URLSearchParams(location.search);
  if (['dark', 'light'].includes(qp.get('theme'))) document.documentElement.dataset.theme = qp.get('theme');

  // ---------- State ----------
  const defaultFilters = () => ({
    range: 'today', from: null, to: null, project: 'all', model: 'all', source: 'all',
    types: { input: true, output: true, cacheWrite: true, cacheRead: true },
  });
  function loadFilters() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY));
      if (s && typeof s === 'object') { const d = defaultFilters(); return { ...d, ...s, types: { ...d.types, ...(s.types || {}) } }; }
    } catch { /* storage unavailable */ }
    return defaultFilters();
  }
  const saveFilters = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* ignore */ } };

  let state = loadFilters();
  let data = null;
  let rowDay = [];
  let fetchError = null;
  let showTable = false;
  let showAllSessions = false;
  let showMixTable = false;
  let modelSlot = []; // model index -> color slot 1..5 (0 = Other), by all-time tokens
  let modelKeys = [];
  let lastRefresh = 0;
  let current = null; // last computed view, for the tooltip & dialogs

  const enabledTypes = () => TYPES.filter((t) => state.types[t.key]);
  const val = (r, types = enabledTypes()) => { let s = 0; for (const t of types) s += r[t.col]; return s; };

  // ---------- API ----------
  async function api(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { 'X-Token-Tide': '1', ...(opts.headers || {}) } });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res.json();
  }

  function setData(payload) {
    data = payload;
    rowDay = data.rows.map((r) => data.days[r[C.D]]);
    // Model colors follow the model, not the current filter: rank by all-time tokens.
    const mt = new Array(data.models.length).fill(0);
    for (const r of data.rows) mt[r[C.M]] += r[6] + r[7] + r[8] + r[9];
    const ranked = mt.map((v, i) => [v, i]).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0]).slice(0, 5);
    modelSlot = new Array(data.models.length).fill(0);
    ranked.forEach(([, i], k) => { modelSlot[i] = k + 1; });
    modelKeys = ranked.map(([, i], k) => ({ key: 'm' + (k + 1), label: data.models[i], color: `var(--m-${k + 1})` }))
      .concat({ key: 'other', label: 'Other models', color: 'var(--m-other)' });
    fetchError = null;
    lastRefresh = Date.now();
    $('#dataDir').textContent = '~/.token-tide';
    buildSelects();
    render();
  }

  async function refresh() {
    const btn = $('#refreshBtn');
    btn.classList.add('spinning');
    try { setData(await api('/api/refresh', { method: 'POST' })); }
    catch (e) { fetchError = e.message || 'Network error'; renderBanners(); }
    finally { btn.classList.remove('spinning'); }
  }

  // ---------- Range ----------
  function rangeInfo() {
    const today = dayStr(new Date());
    let from, to, words, cmp;
    switch (state.range) {
      case 'yesterday': from = to = addDays(today, -1); words = 'yesterday'; cmp = 'vs the day before'; break;
      case '7d': from = addDays(today, -6); to = today; words = 'in the last 7 days'; cmp = 'vs previous 7 days'; break;
      case '30d': from = addDays(today, -29); to = today; words = 'in the last 30 days'; cmp = 'vs previous 30 days'; break;
      case 'month': {
        from = today.slice(0, 8) + '01'; to = today;
        words = 'in ' + parseDay(today).toLocaleDateString('en-US', { month: 'long' });
        const n = daysBetween(from, to) + 1;
        cmp = n === 1 ? 'vs the day before' : `vs previous ${n} days`;
        break;
      }
      case 'all': {
        const first = data && data.days.length ? data.days.reduce((a, b) => (a < b ? a : b)) : today;
        from = first < today ? first : today; to = today; words = 'all time'; cmp = null; break;
      }
      case 'custom': {
        from = state.from || today; to = state.to || from;
        if (from > to) [from, to] = [to, from];
        const n = daysBetween(from, to) + 1;
        words = from === to ? `on ${fmtDay(from)}` : `from ${fmtDay(from)} to ${fmtDay(to)}`;
        cmp = n === 1 ? 'vs the day before' : `vs previous ${n} days`;
        break;
      }
      default: from = to = today; words = 'today'; cmp = 'vs yesterday';
    }
    const len = daysBetween(from, to) + 1;
    return { from, to, len, words, cmp, prevFrom: addDays(from, -len), prevTo: addDays(from, -1), today };
  }

  /** Row indexes matching the filters. opts: from, to, project (override), ignoreProject */
  function pick({ from, to, project = state.project, ignoreProject = false } = {}) {
    const out = [];
    if (!data) return out;
    let pIdx = -2, mIdx = -2;
    if (!ignoreProject && project !== 'all') pIdx = data.projects.findIndex((p) => p.id === project);
    if (state.model !== 'all') mIdx = data.models.indexOf(state.model);
    const src = state.source;
    for (let i = 0; i < data.rows.length; i++) {
      const r = data.rows[i];
      const d = rowDay[i];
      if (from && d < from) continue;
      if (to && d > to) continue;
      if (pIdx !== -2 && r[C.P] !== pIdx) continue;
      if (mIdx !== -2 && r[C.M] !== mIdx) continue;
      if (src === 'cloud' && !r[C.CLOUD]) continue;
      if (src === 'local' && r[C.CLOUD]) continue;
      out.push(i);
    }
    return out;
  }

  function sumTypes(idxs) {
    const s = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, responses: 0 };
    for (const i of idxs) { const r = data.rows[i]; for (const t of TYPES) s[t.key] += r[t.col]; s.responses += r[C.RESP]; }
    s.total = enabledTypes().reduce((a, t) => a + s[t.key], 0);
    return s;
  }

  // ---------- Filters UI ----------
  function buildTypeChips() {
    const g = $('#typeGroup');
    g.innerHTML = TYPES.map((t) => `<button type="button" class="chip type-chip" data-type="${t.key}" style="--c: var(--t-${t.key})"><span class="sw" aria-hidden="true"></span>${t.label}</button>`).join('');
  }

  function buildSelects() {
    const ps = $('#projectSelect'), ms = $('#modelSelect');
    const projs = data.projects.map((p, i) => ({ p, i })).sort((a, b) => (a.p.special - b.p.special) || a.p.name.localeCompare(b.p.name));
    if (state.project !== 'all' && !data.projects.some((p) => p.id === state.project)) state.project = 'all';
    if (state.model !== 'all' && !data.models.includes(state.model)) state.model = 'all';
    ps.innerHTML = '<option value="all">All projects</option>' + projs.map(({ p }) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    ps.value = state.project;
    const models = [...data.models].sort();
    ms.innerHTML = '<option value="all">All models</option>' + models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    ms.value = state.model;
  }

  function syncFilterUI() {
    $$('#rangeGroup [data-range]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === state.range)));
    $$('#sourceGroup [data-source]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.source === state.source)));
    $$('#typeGroup [data-type]').forEach((b) => b.setAttribute('aria-pressed', String(!!state.types[b.dataset.type])));
    const custom = state.range === 'custom';
    $('#customDates').hidden = !custom;
    if (custom) {
      const r = rangeInfo();
      $('#fromDate').value = r.from; $('#toDate').value = r.to;
    }
  }

  function bindFilters() {
    $('#rangeGroup').addEventListener('click', (e) => {
      const b = e.target.closest('[data-range]'); if (!b) return;
      state.range = b.dataset.range;
      if (state.range === 'custom' && !state.from) { const t = dayStr(new Date()); state.from = addDays(t, -6); state.to = t; }
      changed();
    });
    $('#fromDate').addEventListener('change', (e) => { if (e.target.value) { state.from = e.target.value; changed(); } });
    $('#toDate').addEventListener('change', (e) => { if (e.target.value) { state.to = e.target.value; changed(); } });
    $('#projectSelect').addEventListener('change', (e) => { state.project = e.target.value; changed(); });
    $('#modelSelect').addEventListener('change', (e) => { state.model = e.target.value; changed(); });
    $('#sourceGroup').addEventListener('click', (e) => {
      const b = e.target.closest('[data-source]'); if (!b) return;
      state.source = b.dataset.source; changed();
    });
    $('#typeGroup').addEventListener('click', (e) => {
      const b = e.target.closest('[data-type]'); if (!b) return;
      const k = b.dataset.type;
      state.types[k] = !state.types[k];
      if (!Object.values(state.types).some(Boolean)) state.types[k] = true; // keep at least one
      changed();
    });
  }
  function changed() { showAllSessions = false; saveFilters(); render(); }

  // ---------- Render ----------
  function render() {
    syncFilterUI();
    renderBanners();
    if (!data) return;
    const r = rangeInfo();
    const cur = pick(r);
    const prev = r.cmp ? pick({ from: r.prevFrom, to: r.prevTo }) : null;
    const curSum = sumTypes(cur);
    const prevSum = prev ? sumTypes(prev) : null;
    current = { r, cur, curSum };
    renderHeadline(r, cur, curSum);
    renderTiles(r, curSum, prevSum);
    renderMainChart(r);
    renderCalendar(r);
    renderModels(cur, $('#models'));
    renderEfficiency(r, cur);
    renderDistribution(r);
    renderTrends(r);
    renderProjects(r, cur);
    renderSessions(cur);
  }

  function activeFilterText() {
    const parts = [];
    if (state.project !== 'all') { const p = data.projects.find((x) => x.id === state.project); if (p) parts.push(p.name); }
    if (state.model !== 'all') parts.push(state.model);
    if (state.source === 'local') parts.push('This computer'); else if (state.source === 'cloud') parts.push('Cloud');
    const on = enabledTypes();
    if (on.length < TYPES.length) parts.push(on.map((t) => t.label).join(' + ') + ' only');
    return parts.length ? 'Filtered: ' + parts.join(', ') : 'All projects, models and sources';
  }

  function updatedText() {
    if (!data) return '';
    const s = Math.round((Date.now() - data.generatedAt) / 1000);
    if (s < 45) return 'Updated just now';
    if (s < 3600) return `Updated ${Math.round(s / 60)} min ago`;
    return `Updated at ${fmtTime(data.generatedAt)}`;
  }

  function renderHeadline(r, cur, sum) {
    const sessions = new Set(cur.map((i) => data.rows[i][C.S])).size;
    $('#headline').innerHTML = `<strong>${fmt(sum.total)}</strong> tokens ${esc(r.words)}`;
    $('#subline').innerHTML = [
      `${fmt(sessions)} session${sessions === 1 ? '' : 's'}`,
      `${fmt(sum.responses)} response${sum.responses === 1 ? '' : 's'}`,
      esc(activeFilterText()),
      ...(data.scan.demo ? ['Demo data'] : []),
      `<span id="updated">${updatedText()}</span>`,
    ].join('<span class="dot" aria-hidden="true">·</span>');
    $('#stamp').textContent = rangeStamp(r);
    document.title = `${compact(sum.total)} ${r.words} · Token Tide`;
  }

  /** The dates the headline covers: one long date, or "Nov 28 – Dec 4 · 7 days". */
  function rangeStamp(r) {
    const thisYear = r.today.slice(0, 4);
    if (r.from === r.to) {
      const opts = { weekday: 'long', month: 'long', day: 'numeric' };
      if (r.from.slice(0, 4) !== thisYear) opts.year = 'numeric';
      return parseDay(r.from).toLocaleDateString('en-US', opts);
    }
    const crossYear = r.from.slice(0, 4) !== r.to.slice(0, 4);
    const day = (d, withYear) => fmtDay(d, withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
    return `${day(r.from, crossYear)} – ${day(r.to, crossYear || r.to.slice(0, 4) !== thisYear)} · ${fmt(r.len)} days`;
  }

  function deltaText(curV, prevV, cmp) {
    if (!cmp) return '<span>No earlier period to compare</span>';
    if (prevV === 0 && curV === 0) return `<span>No change ${esc(cmp)}</span>`;
    if (prevV === 0) return `<b>▲ New</b> ${esc(cmp)}`;
    const p = ((curV - prevV) / prevV) * 100;
    const arrow = p > 0 ? '▲' : p < 0 ? '▼' : '';
    const n = Math.abs(p) >= 10 ? Math.round(Math.abs(p)) : Math.abs(p).toFixed(1).replace(/\.0$/, '');
    const word = p > 0 ? 'up' : p < 0 ? 'down' : 'no change';
    return `<b aria-label="${word} ${n}%">${arrow} ${n}%</b> ${esc(cmp)}`;
  }

  function renderTiles(r, sum, prev) {
    const prevTotal = prev ? prev.total : 0;
    let html = `<article class="tile total"><div class="label"><svg class="ico"><use href="#i-sun"/></svg>Total</div>
      <div class="value">${fmt(sum.total)}</div><div class="delta">${deltaText(sum.total, prevTotal, r.cmp)}</div></article>`;
    for (const t of TYPES) {
      const on = state.types[t.key];
      html += `<article class="tile ${on ? '' : 'off'}" style="--c: var(--t-${t.key})">
        <div class="label"><span class="sw" aria-hidden="true"></span>${t.label}${on ? '' : ' <span class="sr-only">(hidden from total)</span>'}</div>
        <div class="value">${fmt(sum[t.key])}</div>
        <div class="delta">${deltaText(sum[t.key], prev ? prev[t.key] : 0, r.cmp)}</div></article>`;
    }
    $('#tiles').innerHTML = html;
  }

  // ---------- Stacked column chart ----------
  /** Days the "by day" charts cover: single-day ranges widen to the 30 days ending on that day. */
  function chartRange(r) {
    if (r.len > 1) return { from: r.from, to: r.to, len: r.len, focus: null };
    return { from: addDays(r.to, -29), to: r.to, len: 30, focus: r.to };
  }
  const typeKeys = () => enabledTypes().map((t) => ({ key: t.key, label: t.label, color: `var(--t-${t.key})` }));
  const legendItem = (k) => `<span style="--c: ${k.color}"><i aria-hidden="true"></i>${esc(k.label)}</span>`;

  function seriesFor(idxs, r) {
    const types = enabledTypes();
    const days = dayList(r.from, r.to);
    const map = new Map(days.map((d) => [d, { key: d, label: fmtDay(d), title: fmtDayLong(d), v: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, total: 0, focus: d === r.focus }]));
    for (const i of idxs) { const c = map.get(rowDay[i]); if (!c) continue; const row = data.rows[i]; for (const t of TYPES) c.v[t.key] += row[t.col]; }
    const cols = [...map.values()];
    for (const c of cols) c.total = types.reduce((a, t) => a + c.v[t.key], 0);
    return { cols, unit: 'day' };
  }

  function niceTicks(max, count = 4) {
    if (max <= 0) return [0, 1];
    const raw = max / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const top = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
    return ticks;
  }

  function roundedTop(x, yTop, w, h, rad) {
    const r = Math.min(rad, w / 2, h);
    const yb = yTop + h;
    return `M${x},${yb}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yb}Z`;
  }

  /** Stacked columns. keys: [{key, label, color}]; percent: each column scaled to 100%. */
  function drawStacked(el, series, { height = 260, keys = typeKeys(), percent = false, label = 'Daily tokens' } = {}) {
    const { cols } = series;
    const top = (c) => (percent ? (c.total > 0 ? 100 : 0) : c.total);
    const max = Math.max(0, ...cols.map(top));
    if (max === 0) { el.innerHTML = '<div class="empty">No tokens in this range yet. The tide is out.</div>'; return; }
    const W = Math.max(280, el.clientWidth || 600), H = height;
    const m = { t: 26, r: 6, b: 28, l: 48 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const ticks = percent ? [0, 25, 50, 75, 100] : niceTicks(max);
    const yMax = ticks[ticks.length - 1];
    const y = (v) => m.t + ih - (v / yMax) * ih;
    const step = iw / cols.length;
    const bw = Math.max(2, Math.min(40, step * 0.64));
    const GAP = bw >= 6 ? 2 : 0;
    const peakIdx = cols.reduce((bi, c, i) => (c.total > cols[bi].total ? i : bi), 0);
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" tabindex="0" aria-label="${esc(label)}${percent ? ', as shares of each column' : `, peak ${fmt(max)}`}. Use arrow keys to read each ${series.unit}.">`;
    s += '<g class="grid axis">';
    for (const t of ticks) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${percent ? t + '%' : t === 0 ? '0' : compact(t)}</text>`;
    s += '</g>';
    const every = Math.max(1, Math.ceil(52 / step));
    s += '<g class="axis">';
    cols.forEach((c, i) => {
      if (i % every === 0) s += `<text x="${m.l + i * step + step / 2}" y="${H - 8}" text-anchor="middle">${esc(c.label)}</text>`;
    });
    s += '</g>';
    cols.forEach((c, i) => {
      const x = m.l + i * step + (step - bw) / 2;
      s += `<g class="col${c.focus ? ' focus' : ''}" data-i="${i}"><rect class="hl" x="${m.l + i * step}" y="${m.t}" width="${step}" height="${ih}" rx="8"/>`;
      const scale = percent ? (c.total > 0 ? 100 / c.total : 0) : 1;
      let base = 0;
      const segs = keys.filter((k) => c.v[k.key] > 0);
      segs.forEach((k, j) => {
        const v = c.v[k.key] * scale;
        const y0 = y(base), y1 = y(base + v);
        base += v;
        let h = y0 - y1;
        const isTop = j === segs.length - 1;
        if (!isTop && h > GAP + 0.5) h -= GAP;
        h = Math.max(h, 1);
        if (isTop) s += `<path class="seg" fill="${k.color}" d="${roundedTop(x, y0 - h, bw, h, 4)}"/>`;
        else s += `<rect class="seg" fill="${k.color}" x="${x}" y="${y0 - h}" width="${bw}" height="${h}"/>`;
      });
      if (c.spike) {
        const cx = m.l + i * step + step / 2, yt = y(top(c)) - 4;
        s += `<path class="spike" d="M${cx - 5},${yt - 8}L${cx + 5},${yt - 8}L${cx},${yt}Z"/>`;
      }
      s += `<rect class="hit" x="${m.l + i * step}" y="${m.t - 10}" width="${step}" height="${ih + 10}"/></g>`;
    });
    if (!percent) {
      const pc = cols[peakIdx];
      const px = m.l + peakIdx * step + step / 2;
      const anchor = px < m.l + 30 ? 'start' : px > W - 30 ? 'end' : 'middle';
      s += `<text class="peak" x="${px}" y="${y(pc.total) - (pc.spike ? 18 : 8)}" text-anchor="${anchor}">Peak ${compact(pc.total)}</text>`;
    }
    s += '</svg>';
    el.innerHTML = s;
    bindChartHover(el, cols, m, step, (c) => stackTipHTML(c, keys, percent));
  }

  function stackTipHTML(c, keys, percent) {
    return `<div class="pc-title"><span>${esc(c.title)}</span></div>` +
      keys.map((k) => `<div class="pc-row" style="--c: ${k.color}"><span><i></i>${esc(k.label)}</span><b>${fmt(c.v[k.key])}${percent ? `<small>${fmtPct(pct(c.v[k.key], c.total))}</small>` : ''}</b></div>`).join('') +
      `<div class="pc-row pc-total"><span>Total</span><b>${fmt(c.total)}</b></div>` +
      (c.spike ? `<div class="pc-note">▼ Spike: ${c.spike.toFixed(1)}× a typical active day</div>` : '');
  }

  function bindChartHover(el, cols, m, step, tipHTML) {
    const svg = el.querySelector('svg');
    let active = -1;
    const setActive = (i, anchor) => {
      $$('.col.active', svg).forEach((g) => g.classList.remove('active'));
      active = i;
      if (i < 0) { hideTip(); return; }
      const g = svg.querySelector(`.col[data-i="${i}"]`);
      g.classList.add('active');
      showTip(tipHTML(cols[i]), anchor || g.getBoundingClientRect());
    };
    svg.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const scale = rect.width / svg.viewBox.baseVal.width;
      const i = Math.floor(((e.clientX - rect.left) / scale - m.l) / step);
      if (i < 0 || i >= cols.length) { setActive(-1); return; }
      if (i !== active) setActive(i, { x: e.clientX, y: e.clientY });
      else moveTip({ x: e.clientX, y: e.clientY });
    });
    svg.addEventListener('pointerleave', () => setActive(-1));
    svg.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      let i = active < 0 ? cols.length - 1 : active;
      if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
      if (e.key === 'ArrowRight') i = Math.min(cols.length - 1, i + 1);
      if (e.key === 'Home') i = 0;
      if (e.key === 'End') i = cols.length - 1;
      setActive(i);
    });
    svg.addEventListener('blur', () => setActive(-1));
  }

  // ---------- Line / scatter chart ----------
  /**
   * points: [{x, y}] (y null = gap in a line). mode: 'line' | 'dots'.
   * xLog/yLog: log10 scales. xTicks/yTicks + xFmt/yFmt label the axes. tip(point) -> tooltip HTML.
   */
  function drawXY(el, o) {
    const pts = o.points.filter((p) => p.y != null);
    if (!pts.length) { el.innerHTML = `<div class="empty">${esc(o.empty || 'Not enough data in this range yet.')}</div>`; return; }
    const W = Math.max(260, el.clientWidth || 600), H = o.height || 220;
    const m = { t: 16, r: 16, b: 30, l: 52 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const fx = o.xLog ? (v) => Math.log10(Math.max(v, 1e-9)) : (v) => v;
    const fy = o.yLog ? (v) => Math.log10(Math.max(v, 1e-9)) : (v) => v;
    const yTicks = o.yTicks || niceTicks(Math.max(...pts.map((p) => p.y)));
    let [x0, x1] = (o.xDomain || [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))]).map(fx);
    let [y0, y1] = (o.yDomain || [yTicks[0], yTicks[yTicks.length - 1]]).map(fy);
    if (x1 - x0 < 1e-9) { x0 -= 0.5; x1 += 0.5; }
    if (y1 - y0 < 1e-9) y1 = y0 + 1;
    const X = (v) => m.l + ((fx(v) - x0) / (x1 - x0)) * iw;
    const Y = (v) => m.t + ih - ((fy(v) - y0) / (y1 - y0)) * ih;
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" tabindex="0" aria-label="${esc(o.label)}. Use arrow keys to read each point.">`;
    s += '<g class="grid axis">';
    for (const t of yTicks) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${m.l - 8}" y="${Y(t) + 4}" text-anchor="end">${esc(o.yFmt(t))}</text>`;
    s += '</g><g class="axis">';
    for (const t of o.xTicks || []) s += `<text x="${X(t)}" y="${H - 8}" text-anchor="middle">${esc(o.xFmt(t))}</text>`;
    s += '</g>';
    if (o.ref) s += `<line class="ref" x1="${X(o.ref[0][0])}" y1="${Y(o.ref[0][1])}" x2="${X(o.ref[1][0])}" y2="${Y(o.ref[1][1])}"/>`;
    if (o.mode === 'line') {
      const segs = [];
      let run = [];
      for (const p of o.points) { if (p.y == null) { if (run.length) segs.push(run); run = []; } else run.push(p); }
      if (run.length) segs.push(run);
      const base = m.t + ih;
      for (const sg of segs) {
        const line = 'M' + sg.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('L');
        if (o.area) s += `<path class="area" d="${line}L${X(sg[sg.length - 1].x).toFixed(1)},${base}L${X(sg[0].x).toFixed(1)},${base}Z"/>`;
        s += `<path class="line" d="${line}"/>`;
        if (sg.length === 1) s += `<circle class="pt" cx="${X(sg[0].x)}" cy="${Y(sg[0].y)}" r="3"/>`;
      }
    } else {
      for (const p of pts) s += `<circle class="dot" cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="4"/>`;
    }
    s += `<line class="xhair" y1="${m.t}" y2="${m.t + ih}" style="display:none"/><circle class="cursor" r="5" style="display:none"/>`;
    s += '</svg>';
    el.innerHTML = s;

    const svg = el.querySelector('svg');
    const cursor = svg.querySelector('.cursor'), xh = svg.querySelector('.xhair');
    const xy = pts.map((p) => [X(p.x), Y(p.y)]);
    const order = pts.map((p, k) => k).sort((a, b) => pts[a].x - pts[b].x || pts[a].y - pts[b].y);
    let active = -1;
    const set = (k, anchor) => {
      active = k;
      if (k < 0) { cursor.style.display = 'none'; xh.style.display = 'none'; hideTip(); return; }
      const [cx, cy] = xy[k];
      cursor.setAttribute('cx', cx); cursor.setAttribute('cy', cy); cursor.style.display = '';
      if (o.mode === 'line') { xh.setAttribute('x1', cx); xh.setAttribute('x2', cx); xh.style.display = ''; }
      const rect = svg.getBoundingClientRect(), sc = rect.width / W;
      showTip(o.tip(pts[k]), anchor || { x: rect.left + cx * sc, y: rect.top + cy * sc });
    };
    svg.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect(), sc = rect.width / W;
      const mx = (e.clientX - rect.left) / sc, my = (e.clientY - rect.top) / sc;
      let best = -1, bd = Infinity;
      xy.forEach(([px, py], k) => { const d = o.mode === 'line' ? Math.abs(px - mx) : Math.hypot(px - mx, py - my); if (d < bd) { bd = d; best = k; } });
      if (o.mode !== 'line' && bd > 24) best = -1;
      if (best !== active) set(best, { x: e.clientX, y: e.clientY });
      else if (best >= 0) moveTip({ x: e.clientX, y: e.clientY });
    });
    svg.addEventListener('pointerleave', () => set(-1));
    svg.addEventListener('blur', () => set(-1));
    svg.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      let pos = active < 0 ? order.length - 1 : order.indexOf(active);
      if (e.key === 'ArrowLeft') pos = Math.max(0, pos - 1);
      if (e.key === 'ArrowRight') pos = Math.min(order.length - 1, pos + 1);
      if (e.key === 'Home') pos = 0;
      if (e.key === 'End') pos = order.length - 1;
      set(order[pos]);
    });
  }

  // ---------- Tooltip ----------
  const tip = () => $('#tooltip');
  let tipAnchor = null;
  function showTip(html, anchor) { const t = tip(); t.innerHTML = html; t.hidden = false; moveTip(anchor); }
  function moveTip(anchor) {
    const t = tip(); tipAnchor = anchor;
    const w = t.offsetWidth, h = t.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let x, y;
    if ('x' in anchor && !('width' in anchor)) { x = anchor.x + 16; y = anchor.y - h - 12; if (x + w > vw - 8) x = anchor.x - w - 16; }
    else { x = anchor.left + anchor.width / 2 - w / 2; y = anchor.top - h - 10; }
    if (y < 8) y = (anchor.bottom || anchor.y) + 14;
    x = Math.max(8, Math.min(vw - w - 8, x));
    y = Math.max(8, Math.min(vh - h - 8, y));
    t.style.left = x + 'px'; t.style.top = y + 'px';
  }
  function hideTip() { tip().hidden = true; tipAnchor = null; }

  // ---------- Main chart + table ----------
  function renderMainChart(r) {
    const cr = chartRange(r);
    const series = seriesFor(pick(cr), cr);
    const spikes = detectSpikes(cr.from, cr.to);
    for (const c of series.cols) if (spikes.has(c.key)) c.spike = spikes.get(c.key);
    $('#legend').innerHTML = typeKeys().map(legendItem).join('') +
      (spikes.size ? '<span><b class="spike-key" aria-hidden="true">▼</b>Spike day</span>' : '');
    const tbtn = $('#tableToggle');
    tbtn.setAttribute('aria-pressed', String(showTable));
    tbtn.textContent = showTable ? 'Show as chart' : 'Show as table';
    $('#chart').hidden = showTable;
    $('#chartTable').hidden = !showTable;
    if (showTable) $('#chartTable').innerHTML = seriesTable(series);
    else drawStacked($('#chart'), series);
  }

  function seriesTable(series, keys = typeKeys(), first = 'Day') {
    const head = `<tr><th>${esc(first)}</th>${keys.map((k) => `<th class="n">${esc(k.label)}</th>`).join('')}<th class="n">Total</th></tr>`;
    const rows = series.cols.map((c) => `<tr><td class="first">${esc(c.title)}${c.spike ? ` <span class="badge">▼ Spike ${c.spike.toFixed(1)}×</span>` : ''}</td>${keys.map((k) => `<td class="n" data-label="${esc(k.label)}">${fmt(c.v[k.key])}</td>`).join('')}<td class="n" data-label="Total"><b>${fmt(c.total)}</b></td></tr>`).join('');
    return `<table class="stack"><caption class="sr-only">Tokens by ${series.unit}</caption><thead>${head}</thead><tbody>${rows}</tbody></table>`;
  }

  // ---------- Tide calendar ----------
  function renderCalendar(r) {
    let from = r.from, to = r.to;
    if (r.len <= 1) from = addDays(to, -29);
    if (daysBetween(from, to) > 370) from = addDays(to, -370);
    const idxs = pick({ from, to });
    const totals = new Map();
    for (const i of idxs) totals.set(rowDay[i], (totals.get(rowDay[i]) || 0) + val(data.rows[i]));
    const days = dayList(from, to);
    const max = Math.max(0, ...totals.values());
    const level = (v) => (v <= 0 || max <= 0 ? 0 : Math.max(1, Math.min(5, Math.ceil(Math.sqrt(v / max) * 5))));
    const wd = (d) => (parseDay(d).getDay() + 6) % 7; // Monday = 0
    const el = $('#calendar');
    const compactLayout = days.length <= 62;
    el.classList.toggle('compact', compactLayout);
    let s;
    if (compactLayout) {
      const cell = 30, gap = 6, left = 52, top = 22;
      const rows = Math.ceil((wd(days[0]) + days.length) / 7);
      const W = left + 7 * (cell + gap), H = top + rows * (cell + gap);
      s = `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Daily totals calendar">`;
      'MTWTFSS'.split('').forEach((l, k) => { s += `<text x="${left + k * (cell + gap) + cell / 2}" y="14" text-anchor="middle">${l}</text>`; });
      days.forEach((d, n) => {
        const pos = wd(days[0]) + n, row = Math.floor(pos / 7), col = pos % 7;
        const x = left + col * (cell + gap), yy = top + row * (cell + gap);
        if (col === 0 || n === 0) s += `<text x="${left - 8}" y="${yy + cell / 2 + 4}" text-anchor="end">${esc(fmtDay(d))}</text>`;
        const v = totals.get(d) || 0;
        s += `<rect class="day" tabindex="0" data-day="${d}" x="${x}" y="${yy}" width="${cell}" height="${cell}" rx="7" fill="var(--cal-${level(v)})" aria-label="${esc(fmtDayLong(d))}: ${fmt(v)} tokens"/>`;
      });
    } else {
      const cell = 13, gap = 3, left = 24, top = 18;
      const cols = Math.ceil((wd(days[0]) + days.length) / 7);
      const W = left + cols * (cell + gap), H = top + 7 * (cell + gap);
      s = `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Daily totals calendar">`;
      ['M', '', 'W', '', 'F', '', ''].forEach((l, k) => { if (l) s += `<text x="${left - 6}" y="${top + k * (cell + gap) + cell - 2}" text-anchor="end">${l}</text>`; });
      let lastMonth = '';
      days.forEach((d, n) => {
        const pos = wd(days[0]) + n, col = Math.floor(pos / 7), row = pos % 7;
        const x = left + col * (cell + gap), yy = top + row * (cell + gap);
        const mon = d.slice(0, 7);
        if (mon !== lastMonth && row <= 3) { s += `<text x="${x}" y="12">${esc(fmtDay(d, { month: 'short' }))}</text>`; lastMonth = mon; }
        const v = totals.get(d) || 0;
        s += `<rect class="day" data-day="${d}" x="${x}" y="${yy}" width="${cell}" height="${cell}" rx="3.5" fill="var(--cal-${level(v)})" aria-label="${esc(fmtDayLong(d))}: ${fmt(v)} tokens"/>`;
      });
    }
    s += '</svg>';
    el.innerHTML = s;
    $('#calLegend').innerHTML = 'Low ' + [0, 1, 2, 3, 4, 5].map((k) => `<i style="background: var(--cal-${k})"></i>`).join('') + ' High';
    const show = (rect, anchor) => {
      const d = rect.dataset.day; const v = totals.get(d) || 0;
      showTip(`<div class="pc-title"><span>${esc(fmtDayLong(d))}</span></div><div class="pc-row pc-total"><span>Total</span><b>${fmt(v)}</b></div>`, anchor || rect.getBoundingClientRect());
    };
    el.onpointerover = (e) => { const rect = e.target.closest('rect.day'); if (rect) show(rect); };
    el.onpointerout = (e) => { if (e.target.closest('rect.day')) hideTip(); };
    el.onfocusin = (e) => { const rect = e.target.closest('rect.day'); if (rect) show(rect); };
    el.onfocusout = hideTip;
  }

  // ---------- Stats helpers ----------
  function quantile(a, q) {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y), p = (s.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
    return s[lo] + (s[hi] - s[lo]) * (p - lo);
  }
  const median = (a) => quantile(a, 0.5);
  const weekday = (d) => (parseDay(d).getDay() + 6) % 7; // Monday = 0
  const ctxOf = (row) => row[6] + row[8] + row[9]; // input + cache write + cache read
  const capFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  /** Words for the analysis window: single days widen to 30 days (see chartRange). */
  const windowWords = (r) => (r.len > 1 ? r.words : `in the 30 days to ${fmtDay(r.to)}`);

  function fmtDur(ms) {
    const min = Math.round(ms / 60000);
    if (min < 1) return '<1 min';
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h}h ${pad(min % 60)}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }

  function dailyTotals(from, to) {
    const m = new Map();
    for (const i of pick({ from, to })) m.set(rowDay[i], (m.get(rowDay[i]) || 0) + val(data.rows[i]));
    return m;
  }

  /**
   * Spike days: total above median + 3 robust SDs (1.4826 × MAD) of the active days in the
   * previous 28 days, and at least 1.5× that median. Needs 5+ active days of history.
   * Returns Map(day -> ratio to the typical active day).
   */
  function detectSpikes(from, to) {
    const tot = dailyTotals(addDays(from, -28), to);
    const out = new Map();
    for (const d of dayList(from, to)) {
      const v = tot.get(d) || 0;
      if (!v) continue;
      const prior = [];
      for (let k = 1; k <= 28; k++) { const x = tot.get(addDays(d, -k)); if (x > 0) prior.push(x); }
      if (prior.length < 5) continue;
      const med = median(prior);
      const sigma = 1.4826 * median(prior.map((x) => Math.abs(x - med)));
      if (v > med + 3 * sigma && v > 1.5 * med) out.set(d, v / med);
    }
    return out;
  }

  // ---------- Efficiency ----------
  function effStats(idxs) {
    const s = sumTypes(idxs);
    const ctx = s.input + s.cacheWrite + s.cacheRead;
    const div = (a, b) => (b > 0 ? a / b : null);
    return { hit: div(s.cacheRead, ctx), reuse: div(s.cacheRead, s.cacheWrite), perResp: div(ctx, s.responses), perOut: div(ctx, s.output), outShare: div(s.output, ctx + s.output) };
  }
  const KPIS = [
    { key: 'hit', label: 'Cache hit rate', help: 'Share of context served from cache', show: (v) => fmtPct(v * 100), delta: 'pts' },
    { key: 'reuse', label: 'Cache reuse', help: 'Cache tokens read per token written', show: (v) => (v >= 100 ? fmt(v) : v.toFixed(1)) + '×', delta: 'rel' },
    { key: 'perResp', label: 'Context per response', help: 'Average tokens sent with each reply', show: compact, delta: 'rel' },
    { key: 'perOut', label: 'Context per output token', help: 'Tokens read for each token written', show: (v) => fmt(v) + ' : 1', delta: 'rel' },
    { key: 'outShare', label: 'Output share', help: 'Output as a share of all tokens', show: (v) => fmtPct(v * 100), delta: 'pts' },
  ];
  function kpiDelta(k, cur, prev, cmp) {
    if (!cmp) return '';
    if (cur == null || prev == null) return `<span>No data ${esc(cmp)}</span>`;
    if (k.delta === 'rel') return deltaText(cur, prev, cmp);
    const d = (cur - prev) * 100;
    if (Math.abs(d) < 0.05) return `<span>No change ${esc(cmp)}</span>`;
    const n = Math.abs(d) < 10 ? Math.abs(d).toFixed(1) : Math.round(Math.abs(d));
    return `<b aria-label="${d > 0 ? 'up' : 'down'} ${n} points">${d > 0 ? '▲' : '▼'} ${n} pts</b> ${esc(cmp)}`;
  }

  function renderEfficiency(r, cur) {
    const now = effStats(cur);
    const prev = r.cmp ? effStats(pick({ from: r.prevFrom, to: r.prevTo })) : null;
    $('#effHint').textContent = `${capFirst(r.words)} · counts all four token types, whatever the type filter`;
    $('#kpis').innerHTML = KPIS.map((k) => `<article class="kpi"><div class="label">${k.label}</div>
      <div class="value">${now[k.key] == null ? '—' : k.show(now[k.key])}</div>
      <div class="help">${k.help}</div><div class="delta">${kpiDelta(k, now[k.key], prev && prev[k.key], r.cmp)}</div></article>`).join('');

    const cr = chartRange(r);
    const per = new Map();
    for (const i of pick(cr)) {
      const row = data.rows[i], d = rowDay[i];
      const p = per.get(d) || { ctx: 0, n: 0 };
      p.ctx += ctxOf(row); p.n += row[C.RESP];
      per.set(d, p);
    }
    const days = dayList(cr.from, cr.to);
    const every = Math.max(1, Math.ceil(days.length / 7));
    drawXY($('#ctxChart'), {
      mode: 'line', area: true, height: 200, label: 'Average context per response by day',
      points: days.map((d, i) => { const p = per.get(d); return { x: i, y: p && p.n ? p.ctx / p.n : null, d, n: p ? p.n : 0 }; }),
      xDomain: [-0.5, days.length - 0.5], xTicks: days.map((d, i) => i).filter((i) => i % every === 0), xFmt: (i) => fmtDay(days[i]), yFmt: (v) => (v === 0 ? '0' : compact(v)),
      tip: (p) => `<div class="pc-title"><span>${esc(fmtDayLong(p.d))}</span></div><div class="pc-row"><span>Context per response</span><b>${fmt(p.y)}</b></div><div class="pc-row"><span>Responses</span><b>${fmt(p.n)}</b></div>`,
    });
  }

  // ---------- Distribution ----------
  function renderDistribution(r) {
    const ar = chartRange(r);
    const list = sessionAgg(pick(ar)).filter((s) => s.tokens > 0).sort((a, b) => b.tokens - a.tokens);
    const n = list.length, total = list.reduce((a, s) => a + s.tokens, 0);
    $('#distHint').textContent = `${capFirst(windowWords(r))} · ${fmt(n)} session${n === 1 ? '' : 's'}`;
    const cum = [0];
    for (const s of list) cum.push(cum[cum.length - 1] + s.tokens);
    const topShare = (q) => (n ? cum[Math.max(1, Math.ceil(q * n))] / total : 0);
    const toks = list.map((s) => s.tokens);
    $('#distStats').innerHTML = [
      ['Top 10% of sessions', n >= 5 ? fmtPct(topShare(0.1) * 100) : '—', n >= 5 ? `of tokens (${fmt(Math.ceil(0.1 * n))} session${Math.ceil(0.1 * n) === 1 ? '' : 's'})` : 'Needs 5+ sessions'],
      ['Top 20% of sessions', n >= 5 ? fmtPct(topShare(0.2) * 100) : '—', n >= 5 ? 'of tokens' : 'Needs 5+ sessions'],
      ['Median session', n ? compact(median(toks)) : '—', 'tokens'],
      ['90th percentile session', n ? compact(quantile(toks, 0.9)) : '—', 'tokens'],
    ].map(([l, v, sub]) => `<article class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="delta">${sub}</div></article>`).join('');

    // Concentration (Lorenz-style) curve: top x% of sessions -> y% of tokens.
    const pts = [];
    if (n >= 5) {
      const stepK = Math.max(1, Math.floor(n / 200));
      for (let k = 0; k <= n; k += stepK) pts.push({ x: (k / n) * 100, y: (cum[k] / total) * 100, k });
      if (pts[pts.length - 1].k !== n) pts.push({ x: 100, y: 100, k: n });
    }
    const pctTicks = [0, 25, 50, 75, 100];
    drawXY($('#paretoChart'), {
      mode: 'line', area: true, height: 220, label: 'Share of tokens used by the largest sessions', empty: 'Needs at least 5 sessions.',
      points: pts, xDomain: [0, 100], yDomain: [0, 100], xTicks: pctTicks, yTicks: pctTicks, xFmt: (v) => v + '%', yFmt: (v) => v + '%', ref: [[0, 0], [100, 100]],
      tip: (p) => `<div class="pc-title"><span>Largest ${fmt(p.k)} session${p.k === 1 ? '' : 's'}</span></div><div class="pc-row"><span>Share of sessions</span><b>${fmtPct(p.x)}</b></div><div class="pc-row"><span>Share of tokens</span><b>${fmtPct(p.y)}</b></div>`,
    });

    // Session size vs length, log-log.
    const sp = list.map((s) => ({ x: Math.max(1, (s.last - s.first) / 60000), y: Math.max(1, s.tokens), s }));
    const DUR = [[1, '1m'], [5, '5m'], [15, '15m'], [60, '1h'], [240, '4h'], [1440, '1d'], [10080, '1w']];
    const maxX = Math.max(60, ...sp.map((p) => p.x));
    const lo = Math.floor(Math.log10(Math.min(...sp.map((p) => p.y), 1e9)));
    const hi = Math.max(lo + 1, Math.ceil(Math.log10(Math.max(...sp.map((p) => p.y), 10))));
    const yTicks = [];
    for (let e = lo; e <= hi; e++) yTicks.push(Math.pow(10, e));
    drawXY($('#scatterChart'), {
      mode: 'dots', height: 220, label: 'Sessions by length and tokens', empty: 'No sessions in this window.',
      points: sp, xLog: true, yLog: true, xDomain: [1, maxX * 1.15], yTicks, xTicks: DUR.filter(([v]) => v <= maxX * 1.15).map(([v]) => v),
      xFmt: (v) => DUR.find(([d]) => d === v)[1], yFmt: compact,
      tip: (p) => { const s = p.s; return `<div class="pc-title"><span>${esc(data.projects[s.project].name)}</span></div><div class="pc-row"><span>Length</span><b>${fmtDur(s.last - s.first)}</b></div><div class="pc-row"><span>Tokens</span><b>${fmt(s.tokens)}</b></div><div class="pc-row"><span>Responses</span><b>${fmt(s.responses)}</b></div><div class="pc-row"><span>Last active</span><b>${esc(relDay(s.last))}</b></div>`; },
    });

    // Per-project session sizes.
    const byP = new Map();
    for (const s of list) {
      let g = byP.get(s.project);
      if (!g) { g = { p: s.project, tok: [], resp: [], dur: [], sum: 0 }; byP.set(s.project, g); }
      g.tok.push(s.tokens); g.resp.push(s.responses); g.dur.push(s.last - s.first); g.sum += s.tokens;
    }
    const groups = [...byP.values()].sort((a, b) => b.sum - a.sum).slice(0, 8);
    $('#projDist').innerHTML = groups.length ? `<table class="stack"><thead><tr><th>Project</th><th class="n">Sessions</th><th class="n">Median tokens</th><th class="n">p90 tokens</th><th class="n">Median replies</th><th class="n">Median length</th></tr></thead><tbody>${groups.map((g) => `<tr>
      <td class="first">${esc(data.projects[g.p].name)}</td>
      <td class="n" data-label="Sessions">${fmt(g.tok.length)}</td>
      <td class="n" data-label="Median tokens">${compact(median(g.tok))}</td>
      <td class="n" data-label="p90 tokens">${compact(quantile(g.tok, 0.9))}</td>
      <td class="n" data-label="Median replies">${fmt(median(g.resp))}</td>
      <td class="n" data-label="Median length">${fmtDur(median(g.dur))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No sessions in this window.</div>';

    // Spike days.
    const spikes = [...detectSpikes(ar.from, ar.to).entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
    const tot = dailyTotals(ar.from, ar.to);
    $('#spikeList').innerHTML = spikes.length ? `<ul class="spike-list">${spikes.slice(0, 8).map(([d, x]) => `<li><button type="button" data-spike-day="${d}" title="Show this day">
      <span>${esc(fmtDayLong(d))}</span><span class="n">${compact(tot.get(d) || 0)}</span><span class="x">${x.toFixed(1)}× typical</span></button></li>`).join('')}</ul>`
      : '<div class="empty small">No unusual days in this window.</div>';
  }

  // ---------- Trends ----------
  function renderTrends(r) {
    const ar = chartRange(r);
    const idxs = pick(ar);
    $('#trendHint').textContent = capFirst(windowWords(r));

    // Model mix: shares per day / week / month.
    const gran = ar.len <= 45 ? 'day' : ar.len <= 400 ? 'week' : 'month';
    const periodOf = (d) => (gran === 'day' ? d : gran === 'week' ? addDays(d, -weekday(d)) : d.slice(0, 7));
    const multiYear = ar.from.slice(0, 4) !== ar.to.slice(0, 4);
    const cols = new Map();
    for (const d of dayList(ar.from, ar.to)) {
      const p = periodOf(d);
      if (cols.has(p)) continue;
      const v = {}; for (const k of modelKeys) v[k.key] = 0;
      const label = gran === 'month' ? parseDay(p + '-01').toLocaleDateString('en-US', multiYear ? { month: 'short', year: '2-digit' } : { month: 'short' }) : fmtDay(p);
      const title = gran === 'day' ? fmtDayLong(p) : gran === 'week' ? 'Week of ' + fmtDayLong(p) : parseDay(p + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      cols.set(p, { key: p, label, title, v, total: 0 });
    }
    const used = new Set();
    let subT = 0, allT = 0, subR = 0, allR = 0;
    for (const i of idxs) {
      const row = data.rows[i], v = val(row);
      const k = modelSlot[row[C.M]] ? 'm' + modelSlot[row[C.M]] : 'other';
      const c = cols.get(periodOf(rowDay[i]));
      c.v[k] += v; c.total += v;
      if (v > 0) used.add(k);
      allT += v; allR += row[C.RESP];
      if (row[C.SUB]) { subT += v; subR += row[C.RESP]; }
    }
    const keys = modelKeys.filter((k) => used.has(k.key));
    const series = { cols: [...cols.values()], unit: gran };
    $('#mixLegend').innerHTML = keys.map(legendItem).join('');
    const tb = $('#mixToggle');
    tb.setAttribute('aria-pressed', String(showMixTable));
    tb.textContent = showMixTable ? 'Show as chart' : 'Show as table';
    $('#mixChart').hidden = showMixTable;
    $('#mixTable').hidden = !showMixTable;
    if (showMixTable) $('#mixTable').innerHTML = seriesTable(series, keys, capFirst(gran));
    else drawStacked($('#mixChart'), series, { keys, percent: true, height: 220, label: `Model share by ${gran}` });

    // Subagents.
    const mainT = allT - subT;
    $('#subStat').innerHTML = allT ? `<div class="big-stat">${fmtPct(pct(subT, allT))}<small>of tokens came from subagents</small></div>
      <div class="bars-list">
        <div class="bar-row"><span class="name">Main conversation</span><span class="val">${fmt(mainT)}<small>${fmt(allR - subR)} replies</small></span><div class="track-bar" aria-hidden="true"><span style="width:${pct(mainT, allT)}%"></span></div></div>
        <div class="bar-row"><span class="name">Subagents</span><span class="val">${fmt(subT)}<small>${fmt(subR)} replies</small></span><div class="track-bar" aria-hidden="true"><span style="width:${pct(subT, allT)}%"></span></div></div>
      </div>` : '<div class="empty small">No tokens in this window.</div>';

    // Project movers: last 7 days vs the 7 before, ending on the range end.
    const lastF = addDays(r.to, -6), prevF = addDays(r.to, -13), prevT = addDays(r.to, -7);
    const mv = new Map();
    for (const i of pick({ from: prevF, to: r.to })) {
      const row = data.rows[i], p = row[C.P];
      const g = mv.get(p) || { p, last: 0, prev: 0 };
      if (rowDay[i] >= lastF) g.last += val(row); else g.prev += val(row);
      mv.set(p, g);
    }
    $('#moverHint').textContent = `${fmtDay(lastF)}–${fmtDay(r.to)} vs ${fmtDay(prevF)}–${fmtDay(prevT)}`;
    const movers = [...mv.values()].filter((g) => g.last + g.prev > 0).sort((a, b) => Math.max(b.last, b.prev) - Math.max(a.last, a.prev)).slice(0, 8);
    const trend = (g) => {
      if (!g.prev) return '▲ New';
      if (!g.last) return '▼ Gone quiet';
      const ch = (g.last - g.prev) / g.prev;
      return ch >= 0.25 ? '▲ Rising' : ch <= -0.25 ? '▼ Falling' : '→ Steady';
    };
    const change = (g) => (!g.prev ? '—' : `${g.last >= g.prev ? '+' : '−'}${fmtPct(Math.abs(pct(g.last - g.prev, g.prev)))}`);
    $('#movers').innerHTML = movers.length ? `<table class="stack"><thead><tr><th>Project</th><th class="n">Last 7 days</th><th class="n">7 days before</th><th class="n">Change</th><th>Trend</th></tr></thead><tbody>${movers.map((g) => `<tr>
      <td class="first">${esc(data.projects[g.p].name)}</td>
      <td class="n" data-label="Last 7 days">${compact(g.last)}</td>
      <td class="n" data-label="7 days before">${compact(g.prev)}</td>
      <td class="n" data-label="Change">${change(g)}</td>
      <td data-label="Trend"><span class="trend">${trend(g)}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty small">No project use in these two weeks.</div>';
  }

  // ---------- Models ----------
  function renderModels(idxs, el) {
    const map = new Map();
    let total = 0;
    for (const i of idxs) { const r = data.rows[i]; const v = val(r); total += v; map.set(r[C.M], (map.get(r[C.M]) || 0) + v); }
    const list = [...map.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (!list.length) { el.innerHTML = '<div class="empty">No model usage in this range.</div>'; return; }
    const top = list[0][1];
    el.innerHTML = list.map(([m, v]) => `<div class="bar-row"><span class="name">${esc(data.models[m])}</span>
      <span class="val">${fmt(v)}<small>${fmtPct(pct(v, total))}</small></span>
      <div class="track-bar" aria-hidden="true"><span style="width:${(v / top) * 100}%"></span></div></div>`).join('');
  }

  // ---------- Projects ----------
  function sparkline(values) {
    const w = 120, h = 30, max = Math.max(...values), n = values.length;
    const pts = values.map((v, i) => [(i / (n - 1)) * (w - 4) + 2, max > 0 ? h - 3 - (v / max) * (h - 8) : h - 3]);
    const line = 'M' + pts.map((p) => p.map((q) => q.toFixed(1)).join(',')).join('L');
    const area = line + `L${pts[n - 1][0].toFixed(1)},${h}L${pts[0][0].toFixed(1)},${h}Z`;
    return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="area" d="${area}"/><path class="line" d="${line}"/></svg>`;
  }

  function renderProjects(r, cur) {
    const P = data.projects.length;
    const tok = new Array(P).fill(0);
    const folders = data.projects.map(() => new Map());
    let total = 0;
    for (const i of cur) { const row = data.rows[i]; const v = val(row); tok[row[C.P]] += v; total += v; if (row[C.F] >= 0) { const f = folders[row[C.P]]; f.set(row[C.F], (f.get(row[C.F]) || 0) + v); } }
    // Last active ever (all dates) and 14-day sparkline, both respecting model/source/type filters.
    const lastEver = new Array(P).fill(0);
    const sparkFrom = addDays(r.to, -13);
    const sparkDays = dayList(sparkFrom, r.to);
    const sparkIdx = new Map(sparkDays.map((d, k) => [d, k]));
    const spark = data.projects.map(() => new Array(14).fill(0));
    for (const i of pick({ ignoreProject: true })) {
      const row = data.rows[i];
      if (row[C.LAST] > lastEver[row[C.P]]) lastEver[row[C.P]] = row[C.LAST];
      const k = sparkIdx.get(rowDay[i]);
      if (k !== undefined) spark[row[C.P]][k] += val(row);
    }
    const everUsed = new Array(P).fill(false);
    for (const row of data.rows) everUsed[row[C.P]] = true;

    let list = data.projects.map((p, i) => ({ p, i, v: tok[i] }));
    if (state.project !== 'all') list = list.filter((x) => x.p.id === state.project);
    list = list.filter((x) => x.v > 0 || !x.p.special || everUsed[x.i]);
    const used = list.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
    const idle = list.filter((x) => x.v === 0).sort((a, b) => (lastEver[b.i] - lastEver[a.i]) || a.p.name.localeCompare(b.p.name));
    const multiRoot = new Set(data.projects.filter((p) => p.root).map((p) => p.root)).size > 1;

    const row = (x, muted) => {
      const p = x.p;
      let sub = '';
      if (p.id === '__outside__') {
        const names = [...folders[x.i].entries()].sort((a, b) => b[1] - a[1]).map(([f]) => data.folders[f]);
        sub = names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3} more` : '') : 'Folders outside your project roots';
      } else if (multiRoot && p.root) sub = p.root.split('/').slice(-2).join('/');
      else if (!p.folder && !p.special) sub = 'Folder no longer found';
      const share = pct(x.v, total);
      const tokText = x.v > 0 ? fmt(x.v) : everUsed[x.i] ? 'No use in this range' : 'No Claude Code use yet';
      return `<button type="button" class="proj ${muted ? 'muted' : ''}" data-pid="${esc(p.id)}" aria-label="${esc(p.name)}: ${esc(tokText)}${x.v > 0 ? ' tokens' : ''}. Open details.">
        <span class="pname">${esc(p.name)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</span>
        <span class="spark">${sparkline(spark[x.i])}</span>
        <span class="share"><span class="track-bar"><span style="width:${share}%"></span></span><small>${x.v > 0 ? fmtPct(share) + ' of tokens' : '—'}</small></span>
        <span class="last">${lastEver[x.i] ? 'Last active ' + esc(relDay(lastEver[x.i])) : 'Never active'}</span>
        <span class="tok">${esc(tokText)}</span></button>`;
    };
    let html = used.map((x) => row(x, false)).join('');
    if (idle.length) html += (used.length ? `<p class="proj-sep">Quiet in this range</p>` : '') + idle.map((x) => row(x, true)).join('');
    if (!html) html = '<div class="empty">No projects found. Check your project roots in Settings.</div>';
    $('#projects').innerHTML = html;
    const live = (data.roots || []).filter((x) => x.exists);
    const parents = live.filter((x) => x.mode !== 'project').map((x) => tilde(x.path));
    const singles = live.length - parents.length;
    $('#projHint').textContent = [parents.length ? `Folders in ${parents.join(', ')}` : '', singles ? `${singles} single project folder${singles === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  }

  // ---------- Sessions ----------
  function sessionAgg(idxs) {
    const map = new Map();
    for (const i of idxs) {
      const r = data.rows[i];
      let s = map.get(r[C.S]);
      if (!s) { s = { sid: r[C.S], tokens: 0, ctx: 0, responses: 0, first: Infinity, last: 0, models: new Map(), projects: new Map(), folder: -1, cloud: false }; map.set(r[C.S], s); }
      const v = val(r);
      s.tokens += v; s.ctx += ctxOf(r); s.responses += r[C.RESP];
      if (r[C.LAST] > s.last) s.last = r[C.LAST];
      if (r[C.FIRST] < s.first) s.first = r[C.FIRST];
      s.models.set(r[C.M], (s.models.get(r[C.M]) || 0) + v + 1e-9);
      s.projects.set(r[C.P], (s.projects.get(r[C.P]) || 0) + v + 1e-9);
      if (r[C.F] >= 0) s.folder = r[C.F];
      if (r[C.CLOUD]) s.cloud = true;
    }
    const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
    return [...map.values()].map((s) => ({ ...s, model: top(s.models), project: top(s.projects)[0] })).sort((a, b) => b.last - a.last);
  }

  function sessionTable(list, { limit = Infinity, toggles = true } = {}) {
    const rows = list.slice(0, limit).map((s) => {
      const sid = data.sessions[s.sid];
      const p = data.projects[s.project];
      const sub = p.id === '__outside__' && s.folder >= 0 ? data.folders[s.folder] : 'Session ' + sid.replace(/^file:/, '').slice(0, 8);
      const models = s.model.map((m) => data.models[m]);
      const modelText = models[0] + (models.length > 1 ? ` +${models.length - 1}` : '');
      const uploaded = data.sessionOrigin && data.sessionOrigin[s.sid] === 'cloud';
      const d = dayStr(new Date(s.last));
      const lastTxt = `${relDay(s.last)}, ${fmtTime(s.last)}`;
      return `<tr>
        <td class="first"><span>${esc(lastTxt)}</span><time class="sr-only" datetime="${d}"></time></td>
        <td data-label="Project"><span>${esc(p.name)}<span class="sub">${esc(sub)}</span></span></td>
        <td data-label="Model"><span title="${esc(models.join(', '))}">${esc(modelText)}</span></td>
        <td data-label="Source">${s.cloud ? '<span class="badge cloud"><svg class="ico"><use href="#i-cloud"/></svg>Cloud</span>' : '<span class="badge">This computer</span>'}</td>
        <td class="n" data-label="Length">${fmtDur(s.last - s.first)}</td>
        <td class="n" data-label="Responses">${fmt(s.responses)}</td>
        <td class="n" data-label="Avg context">${s.responses ? compact(s.ctx / s.responses) : '—'}</td>
        <td class="n" data-label="Tokens"><b>${fmt(s.tokens)}</b></td>
        ${toggles ? `<td data-label="Cloud"><label class="switch" title="${uploaded ? 'Added from cloud logs' : 'Tag as cloud session'}"><input type="checkbox" data-sid="${esc(sid)}" ${s.cloud ? 'checked' : ''} ${uploaded ? 'disabled' : ''}><span class="track"></span><span class="sr-only">Cloud session</span></label></td>` : ''}
      </tr>`;
    }).join('');
    return `<table class="stack"><thead><tr><th>Last active</th><th>Project</th><th>Model</th><th>Source</th><th class="n">Length</th><th class="n">Responses</th><th class="n" title="Average context (input + cache) per response">Avg context</th><th class="n">Tokens</th>${toggles ? '<th>Cloud</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function renderSessions(cur) {
    const list = sessionAgg(cur);
    const el = $('#sessions');
    if (!list.length) { el.innerHTML = '<div class="empty">No sessions in this range.</div>'; return; }
    const limit = showAllSessions ? Infinity : 20;
    el.innerHTML = sessionTable(list, { limit }) +
      (list.length > 20 ? `<div class="more-row"><button type="button" class="chip" id="moreSessions">${showAllSessions ? 'Show fewer' : `Show all ${fmt(list.length)}`}</button></div>` : '');
  }

  // ---------- Project detail ----------
  function openProject(pid) {
    const pi = data.projects.findIndex((p) => p.id === pid);
    if (pi < 0) return;
    const p = data.projects[pi];
    const r = rangeInfo();
    const idxs = pick({ from: r.from, to: r.to, project: pid });
    const allIdx = pick({ from: r.from, to: r.to, ignoreProject: true });
    const sum = sumTypes(idxs);
    const all = sumTypes(allIdx);
    let lastEver = 0;
    for (const i of pick({ project: pid })) lastEver = Math.max(lastEver, data.rows[i][C.LAST]);
    const sessions = sessionAgg(idxs);
    $('#pdTitle').textContent = p.name;
    $('#pdSub').textContent = p.special ? (p.id === '__outside__' ? 'Folders outside your project roots' : 'Logs without a known folder') : (p.root ? `${p.root}/${p.name}` : '');
    $('#pdStats').innerHTML = `
      <div><small>Tokens ${esc(r.words)}</small><b>${fmt(sum.total)}</b></div>
      <div><small>Share of all tokens</small><b>${fmtPct(pct(sum.total, all.total))}</b></div>
      <div><small>Last active</small><b>${lastEver ? esc(relDay(lastEver)) : 'Never'}</b></div>
      <div><small>Sessions</small><b>${fmt(sessions.length)}</b></div>`;
    const dlg = $('#projectDialog');
    if (!dlg.open) dlg.showModal();
    const cr = chartRange(r);
    drawStacked($('#pdChart'), seriesFor(pick({ from: cr.from, to: cr.to, project: pid }), cr), { height: 210 });
    renderModels(idxs, $('#pdModels'));
    $('#pdSessions').innerHTML = sessions.length ? sessionTable(sessions, { limit: 10, toggles: false }) : '<div class="empty">No sessions in this range.</div>';
    dlg.dataset.pid = pid;
  }

  // ---------- Banners ----------
  function renderBanners() {
    const out = [];
    if (fetchError) out.push(`<div class="banner warn"><h3>Can't reach Token Tide</h3><p>${esc(fetchError)}. Is the server still running? Start it with <code>npm start</code>.</p></div>`);
    if (data) {
      const sc = data.scan;
      if (sc.noLogs && data.rows.length === 0) {
        out.push(`<div class="banner"><h3>No Claude Code logs found</h3><p>Token Tide looked in:</p><ul>${sc.pathsChecked.map((x) => `<li><code>${esc(x.path)}</code> ${x.exists ? '' : '<span class="gone">(not found)</span>'}</li>`).join('')}</ul><p>Use Claude Code once, then press Refresh.</p></div>`);
      }
      if (data.rootsSetting === null) {
        const where = (data.roots || []).filter((x) => x.exists).map((x) => tilde(x.path)).join(', ');
        out.push(`<div class="banner"><h3>Where do you keep your projects?</h3>
          <p>Token Tide groups usage by project folder. ${where ? `For now it treats every folder in <code>${esc(where)}</code> as a project.` : 'No project folders are set yet, so everything is under Other folders.'}
          Choose a folder that holds your projects, or single project folders anywhere on this computer.</p>
          <div class="row-btns"><button type="button" class="chip primary" data-open-settings>Choose folders</button>${where ? `<button type="button" class="chip" data-keep-default>Keep ${esc(where)}</button>` : ''}</div></div>`);
      }
      const missing = (data.roots || []).filter((x) => !x.exists);
      if (missing.length) out.push(`<div class="banner warn"><h3>Project folder not found</h3><p>${missing.map((x) => `<code>${esc(x.path)}</code>`).join(', ')} doesn't exist. <button type="button" class="link-btn" data-open-settings>Change it in Settings</button></p></div>`);
      if (sc.failedFiles > 0) out.push(`<div class="banner warn"><h3>${fmt(sc.failedFiles)} log file${sc.failedFiles === 1 ? '' : 's'} couldn't be read</h3><p>They were skipped. Everything else is counted.</p></div>`);
    }
    $('#banners').innerHTML = out.join('');
  }

  // ---------- Settings ----------
  let settingsCache = null;
  const MODES = [['parent', 'Contains projects'], ['project', 'Is one project']];
  function rootRow(root = { path: '', mode: 'parent' }) {
    return `<div class="root-row">
      <input type="text" value="${esc(root.path)}" aria-label="Folder" placeholder="Folder path" spellcheck="false" autocomplete="off">
      <select aria-label="Folder type">${MODES.map(([v, t]) => `<option value="${v}"${root.mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <button type="button" class="chip" data-browse>Browse…</button>
      <button type="button" class="icon-btn only" data-remove aria-label="Remove folder"><svg class="ico"><use href="#i-close"/></svg></button></div>`;
  }
  const defaultRootList = () => settingsCache.defaultRoots.map((p) => ({ path: p, mode: 'parent' }));
  function claudeRow(p = '') {
    return `<div class="root-row claude-row">
      <input type="text" value="${esc(p)}" aria-label="Claude folder" placeholder="e.g. ~/.claude-work" spellcheck="false" autocomplete="off">
      <button type="button" class="chip" data-browse>Browse…</button>
      <button type="button" class="icon-btn only" data-remove aria-label="Remove folder"><svg class="ico"><use href="#i-close"/></svg></button></div>`;
  }
  // Show the Claude folder, not its projects/ log folder.
  const claudeLabel = (p) => p.replace(/[\\/]projects$/, '');
  function renderScanned(dirs) {
    const found = dirs.filter((d) => d.exists);
    $('#scannedList').innerHTML = found.length
      ? found.map((d) => `<li><code>${esc(claudeLabel(d.path))}</code><span class="count">${fmt(d.files)} log file${d.files === 1 ? '' : 's'}</span></li>`).join('')
      : '<li class="hint">No Claude folders found yet.</li>';
  }
  async function openSettings() {
    try { settingsCache = await api('/api/settings'); } catch (e) { toast('Could not load settings'); return; }
    $('#rootList').innerHTML = (settingsCache.roots || defaultRootList()).map(rootRow).join('');
    $('#defaultRootsHint').textContent = 'Default: ' + settingsCache.defaultRoots.join(', ') + ' (contains projects)';
    renderScanned(settingsCache.logDirs || []);
    $('#claudeDirList').innerHTML = (settingsCache.claudeDirs || []).map(claudeRow).join('');
    $('#settingsDialog').showModal();
  }
  const readRoots = () => $$('#rootList .root-row').map((row) => ({ path: $('input', row).value.trim(), mode: $('select', row).value })).filter((r) => r.path);
  async function saveRoots(roots) {
    await api('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roots: roots.length ? roots : null }) });
    await refresh();
  }
  const readClaudeDirs = () => $$('#claudeDirList .root-row').map((row) => $('input', row).value.trim()).filter(Boolean);
  async function saveSettings() {
    const roots = readRoots();
    try {
      await api('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roots: roots.length ? roots : null, claudeDirs: readClaudeDirs() }) });
      await refresh();
      $('#settingsDialog').close(); toast('Settings saved');
    }
    catch (e) { toast('Could not save: ' + e.message); }
  }

  // ---------- Folder picker ----------
  // Browsers can't reveal real folder paths, so the local server lists folders for us.
  let picker = null; // { row: settings row being edited, or null to add one; path: current folder }
  // kind 'claude': choosing a Claude folder (hidden folders shown, no project mode).
  async function openPicker(row, kind = 'root') {
    picker = { row, path: null, kind };
    $('#pickModeSet').hidden = kind === 'claude';
    $('#pickTitle').textContent = kind === 'claude' ? 'Choose a Claude folder' : 'Choose a folder';
    const dlg = $('#pickerDialog');
    if (!dlg.open) dlg.showModal();
    await browseTo(row ? $('input', row).value.trim() : '', true);
  }
  async function browseTo(p, fallbackHome = false) {
    let res;
    try { res = await api('/api/browse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p, showHidden: picker.kind === 'claude' }) }); }
    catch (e) {
      if (fallbackHome && p) return browseTo('');
      // Clear the previous listing so it can't be mistaken for the folder typed in.
      picker.path = null;
      $('#pickChoose').disabled = true;
      $('#pickList').innerHTML = `<p class="hint pick-empty">${esc(e.message)}. Check the path, or pick a shortcut above.</p>`;
      $('#pickInfo').textContent = e.message;
      return;
    }
    picker.path = res.path;
    $('#pickChoose').disabled = false;
    $('#pickPath').value = res.path;
    const chips = (list) => list.map((s) => `<button type="button" class="chip" data-go="${esc(s.path)}" title="${esc(s.path)}">${esc(s.label)}</button>`).join('');
    $('#pickShortcuts').innerHTML = chips(res.shortcuts);
    $('#pickRecent').innerHTML = res.recent.length ? `<p class="hint small">Recently used with Claude Code</p><div class="chips">${chips(res.recent)}</div>` : '';
    $('#pickList').innerHTML = (res.parent ? `<button type="button" class="pick-item up" data-go="${esc(res.parent)}">↑ Up one level</button>` : '') +
      (res.folders.length ? res.folders.map((f) => `<button type="button" class="pick-item" data-go="${esc(f.path)}"><svg class="ico"><use href="#i-folder"/></svg>${esc(f.name)}</button>`).join('') : '<p class="hint pick-empty">No folders inside.</p>');
    $('#pickList').scrollTop = 0;
    const n = res.folders.length;
    $('#pickInfo').textContent = `${fmt(n)}${res.truncated ? '+' : ''} folder${n === 1 ? '' : 's'} inside` + (res.looksLikeProject ? ' · looks like a single project' : '');
    const guess = res.looksLikeProject ? 'project' : 'parent';
    $$('#pickerDialog input[name="pickMode"]').forEach((i) => { i.checked = i.value === guess; });
  }
  function choosePicked() {
    if (!picker || !picker.path) return;
    if (picker.kind === 'claude') {
      let row = picker.row;
      if (!row || !row.isConnected) { $('#claudeDirList').insertAdjacentHTML('beforeend', claudeRow()); row = $('#claudeDirList .root-row:last-child'); }
      $('input', row).value = picker.path;
      $('#pickerDialog').close();
      return;
    }
    const mode = ($('#pickerDialog input[name="pickMode"]:checked') || { value: 'parent' }).value;
    let row = picker.row;
    if (!row || !row.isConnected) { $('#rootList').insertAdjacentHTML('beforeend', rootRow()); row = $('#rootList .root-row:last-child'); }
    $('input', row).value = picker.path;
    $('select', row).value = mode;
    $('#pickerDialog').close();
  }

  // ---------- Cloud ----------
  async function uploadCloud(files) {
    let kept = 0, n = 0;
    for (const f of files) {
      if (!f.name.endsWith('.jsonl')) { toast(`${f.name} is not a .jsonl file`); continue; }
      try {
        const res = await api('/api/cloud?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        kept += res.kept; n++;
      } catch (e) { toast(`Could not add ${f.name}: ${e.message}`); }
    }
    if (n) { await refresh(); toast(`Added ${n} cloud log${n === 1 ? '' : 's'} · ${fmt(kept)} usage lines`); }
  }
  async function tagSession(sessionId, cloud) {
    try { setData(await api('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, cloud }) })); toast(cloud ? 'Tagged as cloud' : 'Tagged as this computer'); }
    catch (e) { toast('Could not update: ' + e.message); render(); }
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  // ---------- Sky ----------
  function phaseFor(d = new Date()) {
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 5 && h < 10) return 'morning';
    if (h >= 10 && h < 16.5) return 'midday';
    if (h >= 16.5 && h < 19.5) return 'golden';
    return 'night';
  }
  function wavePath(baseY, amp, wl) {
    let d = `M0,220L0,${baseY}`;
    let x = 0;
    for (; x < 2200; x += wl) d += `Q${x + wl / 4},${baseY - amp} ${x + wl / 2},${baseY}Q${x + (3 * wl) / 4},${baseY + amp} ${x + wl},${baseY}`;
    return d + `L${x},220Z`;
  }
  function layoutScene() {
    const hero = $('#hero');
    const phase = qp.get('phase') || phaseFor();
    hero.dataset.phase = phase;
    const W = hero.clientWidth, H = hero.clientHeight;
    const scale = Math.max(W / 1440, H / 220);
    const vw = Math.min(1440, W / scale);
    const left = 1440 - vw; // xMaxYMax slice keeps the right edge
    const narrow = W < 640;
    let sx, sy, ss = 1;
    if (narrow) { sx = 1440 - 52; sy = 36; ss = 0.75; }
    else {
      const f = { morning: [0.70, 112], midday: [0.76, 62], golden: [0.93, 124], night: [0.74, 54] }[phase];
      sx = left + vw * f[0]; sy = f[1];
    }
    $('#sun').setAttribute('transform', `translate(${sx.toFixed(1)} ${sy}) scale(${ss})`);
    const palm = $('.palm');
    palm.style.display = narrow ? 'none' : '';
    palm.setAttribute('transform', `translate(${(left + vw * 0.86).toFixed(1)} 200)`);
  }
  function initScene() {
    $('#wave1').setAttribute('d', wavePath(170, 5, 360));
    $('#wave2').setAttribute('d', wavePath(181, 4, 240));
    $('#wave3').setAttribute('d', wavePath(191, 3.5, 180));
    layoutScene();
  }

  // ---------- Events & timers ----------
  function bindEvents() {
    bindFilters();
    $('#refreshBtn').addEventListener('click', refresh);
    $('#tableToggle').addEventListener('click', () => { showTable = !showTable; render(); });
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#cloudInput').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) uploadCloud(files); });
    document.addEventListener('click', (e) => {
      const proj = e.target.closest('.proj'); if (proj) { openProject(proj.dataset.pid); return; }
      if (e.target.closest('#moreSessions')) { showAllSessions = !showAllSessions; renderSessions(current.cur); return; }
      if (e.target.closest('#mixToggle')) { showMixTable = !showMixTable; renderTrends(current.r); return; }
      const spike = e.target.closest('[data-spike-day]');
      if (spike) { state.range = 'custom'; state.from = state.to = spike.dataset.spikeDay; changed(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      if (e.target.closest('[data-open-settings]')) { openSettings(); return; }
      const close = e.target.closest('[data-close]'); if (close) { close.closest('dialog').close(); return; }
      if (e.target.closest('[data-remove]')) { e.target.closest('.root-row').remove(); return; }
      if (e.target.closest('#addRoot')) { openPicker(null); return; }
      if (e.target.closest('#addClaudeDir')) { openPicker(null, 'claude'); return; }
      if (e.target.closest('#resetRoots')) { $('#rootList').innerHTML = defaultRootList().map(rootRow).join(''); return; }
      const browseBtn = e.target.closest('[data-browse]');
      if (browseBtn) { const row = browseBtn.closest('.root-row'); openPicker(row, row.classList.contains('claude-row') ? 'claude' : 'root'); return; }
      const go = e.target.closest('[data-go]'); if (go) { browseTo(go.dataset.go); return; }
      if (e.target.closest('#pickChoose')) { choosePicked(); return; }
      if (e.target.closest('[data-keep-default]')) {
        saveRoots((data.roots || []).map((x) => ({ path: x.path, mode: x.mode }))).then(() => toast('Project folders saved'), (err) => toast('Could not save: ' + err.message));
        return;
      }
      if (e.target.tagName === 'DIALOG') e.target.close(); // click on backdrop
    });
    document.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-sid]'); if (cb) tagSession(cb.dataset.sid, cb.checked);
    });
    $('#settingsForm').addEventListener('submit', (e) => { e.preventDefault(); saveSettings(); });
    $('#pickForm').addEventListener('submit', (e) => { e.preventDefault(); browseTo($('#pickPath').value.trim()); });
    // Escape closes only the picker; browsers may otherwise close Settings underneath too.
    $('#pickerDialog').addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      $('#pickerDialog').close();
    });
    $('#projectDialog').addEventListener('close', hideTip);
    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { layoutScene(); if (data) { render(); const d = $('#projectDialog'); if (d.open) openProject(d.dataset.pid); } }, 150); });
    window.addEventListener('scroll', () => { if (!tip().hidden) hideTip(); }, { passive: true });
    window.addEventListener('focus', () => { if (Date.now() - lastRefresh > 5000) refresh(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastRefresh > 5000) refresh(); });
    setInterval(refresh, 60_000);
    setInterval(() => { const u = $('#updated'); if (u) u.textContent = updatedText(); layoutScene(); }, 20_000);
    scheduleMidnight();
  }
  function scheduleMidnight() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
    setTimeout(() => { refresh(); scheduleMidnight(); }, next - now);
  }

  // ---------- Boot ----------
  async function boot() {
    buildTypeChips();
    initScene();
    bindEvents();
    syncFilterUI();
    try { setData(await api('/api/refresh', { method: 'POST' })); }
    catch (e) { fetchError = e.message || 'Network error'; renderBanners(); $('#subline').textContent = 'Could not load data.'; }
  }
  boot();
})();

/* The 2022 view: "money left on the table" (GET /api/events/2022).

   One timeline, month by month (Jun 2021 to Dec 2022):
   - shaded months: the model's pick was Europe
   - bars: Europe's share of US LNG cargoes (DOE, by volume)
   - line: how much more a cargo earned in Europe than in Asia ($/MMBtu, the model's netback gap)
   Press play and a counter adds up, month by month, what cargoes that went elsewhere gave up
   versus Europe. Everything here is an estimate, and the page says so. */
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const label = m => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const bn = v => `$${(v / 1e9).toFixed(1)}bn`;
  const EVENT_NOTES = { '2022-02': 'Russia invades Ukraine' };

  const root = document.getElementById('history');
  const side = document.getElementById('historySide');
  let ev = null, cursor = 0, timer = null;

  /* ---------- mode switch: Live / 2022 ---------- */
  function setMode(mode) {
    const on = mode === '2022';
    document.body.classList.toggle('mode-2022', on);
    document.querySelectorAll('.modetoggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    document.querySelector('.bar .mode').textContent = on ? '2022' : 'Live';
    root.hidden = !on; side.hidden = !on;
    if (on && !ev) load();
    if (!on) stop();
  }
  document.querySelectorAll('.modetoggle button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

  async function load() {
    root.innerHTML = '<p class="h-loading">Loading 2022…</p>';
    try {
      ev = await API.event('2022');
    } catch (e) {
      root.innerHTML = `<p class="h-loading">Couldn't load the 2022 history (${esc(e.message)}). It needs data/prices_monthly.csv on the machine running the API.</p>`;
      return;
    }
    if (!ev || !ev.months || !ev.months.length) { root.innerHTML = '<p class="h-loading">No 2022 data yet.</p>'; return; }
    cursor = ev.months.length - 1;
    render();
    renderSide();
  }

  /* ---------- the timeline ---------- */
  const W = 1000, H = 300, L = 54, R = 58, T = 34, B = 40;
  function chart() {
    const ms = ev.months, n = ms.length, cw = (W - L - R) / n;
    const x = i => L + i * cw;
    const gaps = ms.map(m => m.gap_eu_asia).filter(g => g != null);
    const gMax = Math.max(4, ...gaps.map(Math.abs));
    const yShare = s => T + (1 - s) * (H - T - B);
    const yGap = g => T + (1 - (g + gMax) / (2 * gMax)) * (H - T - B);
    let svg = '';
    // months the model picked Europe
    ms.forEach((m, i) => { if (m.model_best === 'Europe') svg += `<rect class="h-pick" x="${x(i)}" y="${T}" width="${cw}" height="${H - T - B}"/>`; });
    // gridlines and left axis (share)
    [0, .25, .5, .75, 1].forEach(s => { svg += `<line class="h-grid" x1="${L}" x2="${W - R}" y1="${yShare(s)}" y2="${yShare(s)}"/><text class="h-ax" x="${L - 8}" y="${yShare(s) + 4}" text-anchor="end">${s * 100}%</text>`; });
    // right axis (gap)
    [-gMax, 0, gMax].forEach(g => { svg += `<text class="h-ax gap" x="${W - R + 8}" y="${yGap(g) + 4}">${g > 0 ? '+' : g < 0 ? '−' : ''}$${Math.abs(g).toFixed(0)}</text>`; });
    svg += `<line class="h-zero" x1="${L}" x2="${W - R}" y1="${yGap(0)}" y2="${yGap(0)}"/>`;
    // bars: Europe's share of US cargoes
    ms.forEach((m, i) => {
      const s = m.flows ? (m.flows.Europe || 0) : null;
      if (s == null) return;
      const future = i > cursor;
      svg += `<rect class="h-bar${future ? ' future' : ''}" x="${x(i) + cw * 0.2}" y="${yShare(s)}" width="${cw * 0.6}" height="${H - B - yShare(s)}"><title>${label(m.month)}: ${Math.round(s * 100)}% of US cargoes went to Europe</title></rect>`;
    });
    // line: Europe - Asia gap
    const pts = ms.map((m, i) => m.gap_eu_asia == null || i > cursor ? null : `${x(i) + cw / 2},${yGap(m.gap_eu_asia)}`).filter(Boolean);
    if (pts.length > 1) svg += `<polyline class="h-line" points="${pts.join(' ')}"/>`;
    ms.forEach((m, i) => { if (m.gap_eu_asia != null && i <= cursor) svg += `<circle class="h-dot" cx="${x(i) + cw / 2}" cy="${yGap(m.gap_eu_asia)}" r="3.5"><title>${label(m.month)}: Europe paid $${m.gap_eu_asia.toFixed(2)}/MMBtu ${m.gap_eu_asia >= 0 ? 'more' : 'less'} than Asia</title></circle>`; });
    // markers: the gap opening, events
    ms.forEach((m, i) => {
      const note = (m.month === ev.gap_opened ? 'Gap opens' : '') + (EVENT_NOTES[m.month] ? (m.month === ev.gap_opened ? ': ' : '') + EVENT_NOTES[m.month] : '');
      if (!note) return;
      svg += `<line class="h-mark" x1="${x(i) + cw / 2}" x2="${x(i) + cw / 2}" y1="${T - 6}" y2="${H - B}"/><text class="h-note" x="${x(i) + cw / 2 + 5}" y="${T - 12}">${esc(note)}</text>`;
    });
    // cursor
    svg += `<rect class="h-cursor" x="${x(cursor)}" y="${T}" width="${cw}" height="${H - T - B}"/>`;
    // month labels (every 3rd)
    ms.forEach((m, i) => { if (i % 3 === 0 || i === n - 1) svg += `<text class="h-ax" x="${x(i) + cw / 2}" y="${H - B + 18}" text-anchor="middle">${MON[+m.month.slice(5) - 1]} ${m.month.slice(2, 4)}</text>`; });
    return `<svg class="h-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Europe's share of US LNG cargoes and the Europe minus Asia profit gap, month by month">${svg}</svg>`;
  }

  function render() {
    const ms = ev.months, m = ms[cursor];
    const lot = (ev.why && ev.why.left_on_table) || null;
    const sofar = ms.slice(0, cursor + 1).reduce((t, r) => t + (r.left_usd || 0), 0);
    const share = m.flows ? Math.round((m.flows.Europe || 0) * 100) : null;
    const pick = m.model_best;
    root.innerHTML = `
      <div class="h-head">
        <div>
          <h2>2022: Europe paid more, and US cargoes were slow to follow</h2>
          <p class="h-sub">Shaded: months the model said <b class="eu">Europe</b>. Bars: share of US LNG cargoes that went to Europe. Line: how much more a cargo earned in Europe than in Asia.</p>
        </div>
        <div class="h-count" aria-live="polite">
          <span class="h-big">${bn(sofar)}</span>
          <span class="h-cap">left on the table${lot ? ` <span class="muted">of ${bn(lot.usd)} in total</span>` : ''}</span>
        </div>
      </div>
      ${chart()}
      <div class="h-ctrl">
        <button type="button" class="h-play" id="hPlay">${timer ? '❚❚ Pause' : '▶ Play'}</button>
        <input type="range" id="hSlider" min="0" max="${ms.length - 1}" value="${cursor}" aria-label="Month">
        <span class="h-now"><b>${label(m.month)}</b> · model says <b class="${pick === 'Europe' ? 'eu' : 'as'}">${esc(pick || '—')}</b>${share != null ? ` · ${share}% of US cargoes went to Europe` : ''}${m.gap_eu_asia != null ? ` · Europe ${m.gap_eu_asia >= 0 ? '+' : '−'}$${Math.abs(m.gap_eu_asia).toFixed(2)}/MMBtu vs Asia` : ''}</span>
      </div>
      <p class="fine">Estimates: the netback model run on each month's average prices; DOE export data by destination. ${esc(ev.method || '')}</p>`;
    document.getElementById('hPlay').addEventListener('click', () => (timer ? stop() : play()));
    document.getElementById('hSlider').addEventListener('input', e => { stop(); cursor = +e.target.value; render(); });
  }

  function play() {
    if (cursor >= ev.months.length - 1) cursor = 0;
    timer = setInterval(() => {
      if (cursor >= ev.months.length - 1) { stop(); return; }
      cursor++; render();
    }, 650);
    render();
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; if (ev) render(); } }

  /* ---------- side panel: the story in numbers ---------- */
  function renderSide() {
    const w = ev.why || {}, lot = w.left_on_table;
    const stat = (big, cap) => `<div class="h-stat"><b>${big}</b><span>${cap}</span></div>`;
    side.innerHTML = `
      <h2>The out-of-sync cost</h2>
      ${lot ? `<div class="h-stats">
        ${stat(bn(lot.usd), 'left on the table (estimate)')}
        ${stat(lot.cargoes_elsewhere, 'US cargoes went elsewhere while Europe paid more')}
        ${stat(`$${(lot.avg_gap || 0).toFixed(2)}`, 'more per MMBtu in Europe, on average')}
        ${stat(`${Math.round((lot.avg_share_elsewhere || 0) * 100)}%`, `of US cargoes still went elsewhere, ${label(lot.from)} to ${label(lot.to)}`)}
      </div>` : ''}
      <p class="h-story">${ev.gap_opened ? `The model switched to <b class="eu">Europe</b> in <b>${label(ev.gap_opened)}</b>${EVENT_NOTES[ev.gap_opened] ? `, the month ${EVENT_NOTES[ev.gap_opened].replace('invades', 'invaded')}` : ''}.` : ''}
        ${lot ? ` For the next months Europe paid far more, yet about ${Math.round(lot.avg_share_elsewhere * 100)}% of US cargoes kept going elsewhere, mostly on long-term contracts and earlier deals.` : ''}</p>
      <p class="fine">How it's worked out: each month, for cargoes that went to Asia while the model said Europe, the profit gap per MMBtu × a standard cargo × the number of those cargoes. Unpriced destinations are left out. All figures are estimates.</p>
      ${(ev.sources || []).length ? `<p class="fine">Data: ${ev.sources.map(s => esc(s)).join(' · ')}</p>` : ''}`;
  }
})();

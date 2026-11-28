/* The 2022 view: "money left on the table" (GET /api/events/2022), played out on the flat map.

   Month by month (Jun 2021 to Dec 2022):
   - cargoes leave the US Gulf as moving dots, split between Europe and Asia by the real DOE shares
     (one dot ≈ PER cargoes). Dots that went to Asia in a month the model said Europe are red.
   - the two routes thicken and thin with each month's share; each destination shows its price,
     and the model's pick gets a ring.
   - a strip along the bottom: months the model said Europe (shaded), Europe's share of US cargoes
     (bars), and how much more a cargo earned in Europe than in Asia (line).
   - a counter adds up, through each month, what the red cargoes gave up versus Europe.
   It starts playing as soon as the view opens. Everything here is an estimate, and the page says so. */
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const label = m => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const bn = v => v >= 1e9 ? `$${(v / 1e9).toFixed(1)}bn` : `$${Math.round(v / 1e6)}m`;
  const usd = v => `$${v.toFixed(2)}`;
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  // Shown on the map while that month plays. Only well-documented events.
  const EVENTS = {
    '2022-02': { at: [67, -58], text: 'Russia invades Ukraine. The model switches to Europe.' },
    '2022-06': { at: [22, -128], text: 'Fire shuts Freeport LNG (8 Jun), one of the biggest US export plants.' },
  };
  const PER = 2;                 // cargoes per dot
  const SEC_PER_MONTH = 1.4;     // playback speed
  const ROUTES = { eu: 'usg_eu_atlantic', as: 'usg_asia_panama' };   // in 2021-22 every canal was open
  // "Other" in the DOE data: Latin America, the Middle East, Africa and Canada. Mostly Latin America,
  // so its dots head for Brazil (Pecém). The model has no price there, so these cargoes are never counted.
  const OTHER_ROUTE = { id: 'usg_other', distance_nm: 4300,
    waypoints: [[29.73, -93.87], [25.5, -86], [21.5, -75], [15, -60], [6, -45], [-3.5, -38.3]] };
  const OTH = [-3.5, -38.3];   // Pecém, Brazil
  const GULF = [29.73, -93.87], EU = [51.95, 4.05], AS = [35.30, -220.2];   // Tokyo Bay, east of the date line

  const root = document.getElementById('history');
  const side = document.getElementById('historySide');
  let ev = null, t = 0, playing = false, last = null, raf = 0, shownMonth = -1;
  let routes = null, dots = [], layers = null, canvas = null, prevView = 'globe';

  /* ---------- mode switch: Live / 2022 ---------- */
  function setMode(mode) {
    const on = mode === '2022';
    if (on === document.body.classList.contains('mode-2022')) return;
    document.body.classList.toggle('mode-2022', on);
    document.querySelectorAll('.modetoggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    document.querySelector('.bar .mode').textContent = on ? '2022' : 'Live';
    root.hidden = !on; side.hidden = !on;
    const stage = document.querySelector('.stage');
    if (on) {
      prevView = stage.dataset.view || 'globe';
      document.querySelector('.viewtoggle button[data-view="map"]').click();   // the 2022 story is told on the flat map
      Flat.live(false);
      if (!ev) load(); else { mount(); restart(); }
    } else {
      pause(); unmount();
      Flat.live(true);
      Flat.leaflet().fitBounds([[-40, -225], [58, 145]]);
      document.querySelector(`.viewtoggle button[data-view="${prevView}"]`).click();
    }
  }
  document.querySelectorAll('.modetoggle button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));

  async function load() {
    root.innerHTML = '<div class="h-top"><p class="h-loading">Loading 2022…</p></div>';
    try {
      const [e, lines] = await Promise.all([API.event('2022'), API.routeLines()]);
      ev = e;
      routes = {};
      Object.entries(ROUTES).forEach(([k, id]) => { const r = lines.find(l => l.id === id); if (r) routes[k] = prep(r); });
      routes.oth = prep(OTHER_ROUTE);
    } catch (e) {
      root.innerHTML = `<div class="h-top"><p class="h-loading">Couldn't load the 2022 history (${esc(e.message)}). It needs data/prices_monthly.csv on the machine running the API.</p></div>`;
      return;
    }
    if (!ev || !ev.months || !ev.months.length || !routes.eu || !routes.as) { root.innerHTML = '<div class="h-top"><p class="h-loading">No 2022 data yet.</p></div>'; return; }
    buildDots();
    renderSide();
    if (document.body.classList.contains('mode-2022')) { mount(); restart(); }
  }

  /* ---------- routes and cargo dots ---------- */
  function prep(r) {
    const wp = r.waypoints, seg = wp.slice(1).map((p, i) => Math.hypot(p[0] - wp[i][0], p[1] - wp[i][1]));
    const total = seg.reduce((a, b) => a + b, 0);
    // voyage time in months at a typical 17 knots
    return { wp, seg, total, months: r.distance_nm / (17 * 24) / 30.4 };
  }
  function along(r, f) {
    let at = r.total * Math.min(1, Math.max(0, f)), i = 0;
    while (i < r.seg.length - 1 && at > r.seg[i]) { at -= r.seg[i]; i++; }
    const k = r.seg[i] ? at / r.seg[i] : 0, A = r.wp[i], B = r.wp[i + 1];
    return [A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k];
  }
  function buildDots() {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    dots = [];
    ev.months.forEach((m, i) => {
      if (!m.flows || !m.cargoes) return;
      const oth = Math.max(0, 1 - (m.flows.Europe || 0) - (m.flows.Asia || 0));
      [['eu', m.flows.Europe || 0], ['as', m.flows.Asia || 0], ['oth', oth]].forEach(([k, share]) => {
        const n = Math.round(m.cargoes * share / PER);
        for (let j = 0; j < n; j++) {
          dots.push({ k, t0: i + (j + 0.2 + 0.6 * rnd()) / n, dur: routes[k].months * (0.92 + 0.16 * rnd()),
                      red: k === 'as' && (m.left_usd || 0) > 0 });
        }
      });
      // what each red dot gave up versus Europe, shown as it lands
      const reds = dots.filter(d => d.red && Math.floor(d.t0) === i);
      reds.forEach((d, j) => { d.usd = (m.left_usd || 0) / reds.length; d.lane = j % 3; });
    });
  }

  /* ---------- map layers (Leaflet) and the dot canvas ---------- */
  function mount() {
    const map = Flat.leaflet();
    if (layers) return;
    layers = L.layerGroup().addTo(map);
    const c = { eu: css('--eu'), as: css('--as'), oth: '#8a9ea6' };
    layers.lines = {};
    Object.entries(routes).forEach(([k, r]) => {
      L.polyline(r.wp, { color: '#05121a', weight: 3, opacity: 0.5, interactive: false }).addTo(layers);
      layers.lines[k] = L.polyline(r.wp, { color: c[k], weight: 4, opacity: 0.45, lineCap: 'round', interactive: false }).addTo(layers);
    });
    const pin = (at, cls, html) => L.marker(at, { interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'h-pin ' + cls, iconSize: [0, 0], html }) }).addTo(layers);
    layers.gulf = pin(GULF, 'gulf', '<i></i><div class="h-tag"></div>');
    layers.eu = pin(EU, 'eu', '<i></i><div class="h-tag"></div>');
    layers.as = pin(AS, 'as', '<i></i><div class="h-tag"></div>');
    layers.oth = pin(OTH, 'oth', '<i></i><div class="h-tag">Other places<br><small>mostly Latin America · no price in the model</small></div>');
    // a cargo count on each route, updated every month
    layers.counts = {};
    [['eu', 0.55], ['as', 0.5], ['oth', 0.62]].forEach(([k, f]) => { layers.counts[k] = pin(along(routes[k], f), 'count ' + k, '<span></span>'); });
    layers.callouts = Object.entries(EVENTS).map(([month, e]) => ({ month, m: pin(e.at, 'callout', `<div class="h-call">${esc(label(month))}: ${esc(e.text)}</div>`) }));
    map.fitBounds([[-6, -224], [60, 12]], { paddingTopLeft: [20, 150], paddingBottomRight: [20, 290] });

    canvas = document.createElement('canvas');
    canvas.className = 'h-canvas';
    map.getContainer().appendChild(canvas);
    map.on('resize', sizeCanvas);
    map.on('move zoom', draw);
    sizeCanvas();
    frame();
    shownMonth = -1;
  }
  function unmount() {
    const map = Flat.leaflet();
    if (layers) { layers.remove(); layers = null; }
    if (canvas) { canvas.remove(); canvas = null; map.off('resize', sizeCanvas); map.off('move zoom', draw); }
  }
  function sizeCanvas() {
    if (!canvas) return;
    const el = Flat.leaflet().getContainer(), dpr = window.devicePixelRatio || 1;
    canvas.width = el.clientWidth * dpr; canvas.height = el.clientHeight * dpr;
    canvas.style.width = el.clientWidth + 'px'; canvas.style.height = el.clientHeight + 'px';
    draw();
  }

  // Cargoes on a route in month j (DOE share × the month's cargo count).
  function flow(k, j) {
    const m = ev.months[j], f = m.flows || {}, c = m.cargoes || 0;
    if (k === 'eu') return c * (f.Europe || 0);
    if (k === 'as') return c * (f.Asia || 0);
    return c * Math.max(0, 1 - (f.Europe || 0) - (f.Asia || 0));
  }
  let mxCache = 0;
  const maxFlow = () => mxCache || (mxCache = Math.max(1, ...ev.months.flatMap((m, j) => ['eu', 'as', 'oth'].map(k => flow(k, j)))));

  /* ---------- playback ---------- */
  const n = () => ev.months.length;
  const monthAt = tt => Math.min(n() - 1, Math.max(0, Math.floor(tt)));
  const gapIdx = () => ev.months.findIndex(m => m.month === ev.gap_opened);
  function restart() { t = 0; play(); }
  function play() {
    if (t >= n() - 0.001) t = 0;
    playing = true; last = null;
    cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    update();
  }
  function pause() { playing = false; cancelAnimationFrame(raf); if (ev && layers) update(); }
  function tick(now) {
    if (!playing) return;
    if (last != null) {
      const g = gapIdx(), slow = g >= 0 && t > g - 0.4 && t < g + 1.3;   // slow down as the gap opens
      t += (now - last) / 1000 / SEC_PER_MONTH * (slow ? 0.45 : 1);
    }
    last = now;
    if (t >= n()) { t = n(); playing = false; update(); return; }
    update();
    raf = requestAnimationFrame(tick);
  }
  function seek(tt) { t = Math.max(0, Math.min(n(), tt)); update(); }

  /* ---------- drawing each frame ---------- */
  function update() {
    const i = monthAt(t);
    if (i !== shownMonth) { shownMonth = i; renderMonth(i); }
    // counter: whole months so far, plus the share of this month that has played
    const ms = ev.months, frac = Math.min(1, t - i);
    const sofar = ms.slice(0, i).reduce((s, r) => s + (r.left_usd || 0), 0) + (ms[i].left_usd || 0) * frac;
    const big = document.getElementById('hBig'); if (big) big.textContent = bn(sofar);
    // route widths follow the number of cargoes on each route, blended into next month's
    const mx = maxFlow();
    ['eu', 'as', 'oth'].forEach(k => {
      const c = flow(k, i) * (1 - frac) + flow(k, Math.min(n() - 1, i + 1)) * frac;
      layers.lines[k].setStyle({ weight: 1.5 + 26 * c / mx });
    });
    // cursor on the strip
    const cur = document.getElementById('hCursor');
    if (cur) { const x = cx(Math.min(t, n() - 0.0001)); cur.setAttribute('x1', x); cur.setAttribute('x2', x); }
    const btn = document.getElementById('hPlay'); if (btn) btn.textContent = playing ? '❚❚ Pause' : (t >= n() ? '↻ Replay' : '▶ Play');
    draw();
  }

  function draw() {
    if (!canvas || !ev) return;
    const map = Flat.leaflet(), ctx = canvas.getContext('2d'), dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const col = { eu: css('--eu'), as: css('--as'), oth: '#8a9ea6', red: css('--disagree') };
    const pt = ll => map.latLngToContainerPoint(ll);
    dots.forEach(d => {
      const f = (t - d.t0) / d.dur;
      if (f < 0) return;
      const r = routes[d.k], c = d.red ? col.red : col[d.k];
      if (f > 1) {
        // a ring where it lands, for a moment
        const age = (f - 1) * d.dur;
        if (d.red && age < 0.35) {
          // the money it gave up floats up from Tokyo Bay
          const p = pt(AS), a = 1 - age / 0.35;
          ctx.globalAlpha = Math.min(1, a * 1.6); ctx.fillStyle = col.red;
          ctx.font = '700 18px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.textAlign = 'center';
          ctx.fillText(`−${bn(d.usd)}`, p.x + 34 + 58 * d.lane, p.y - 30 - 70 * (1 - a));
          ctx.globalAlpha = 1;
        }
        if (age > 0.12) return;
        const p = pt(d.k === 'eu' ? EU : d.k === 'oth' ? OTH : AS), a = 1 - age / 0.12;
        ctx.strokeStyle = c; ctx.globalAlpha = a * 0.8; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 8 + 22 * (1 - a), 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
        return;
      }
      const head = pt(along(r, f)), tail = pt(along(r, Math.max(0, f - 0.06)));
      const g = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, c);
      ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(head.x, head.y); ctx.stroke();
      ctx.fillStyle = c; ctx.shadowColor = c; ctx.shadowBlur = d.red ? 14 : 6;
      ctx.beginPath(); ctx.arc(head.x, head.y, d.red ? 5.5 : 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    });
  }

  // Things that change once a month: prices on the pins, the model's pick, callouts, the strip, the top card.
  function renderMonth(i) {
    const m = ev.months[i], pick = m.model_best;
    const tag = (pinMarker, html, picked) => {
      const el = pinMarker.getElement(); if (!el) return;
      el.querySelector('.h-tag').innerHTML = html;
      el.classList.toggle('picked', !!picked);
    };
    tag(layers.gulf, `US Gulf<br><b>Henry Hub ${usd(m.hh)}</b>`);
    tag(layers.eu, `${pick === 'Europe' ? '<em>Model pick</em>' : ''}Europe<br><b>TTF ${usd(m.ttf)}</b>`, pick === 'Europe');
    tag(layers.as, `${pick === 'Asia' ? '<em>Model pick</em>' : ''}Asia<br><b>JKM ${usd(m.jkm)}</b>${m.jkm_estimated ? ' <small>est.</small>' : ''}`, pick === 'Asia');
    Object.entries(layers.counts).forEach(([k, mk]) => {
      const el = mk.getElement(); if (!el) return;
      const c = Math.round(flow(k, i));
      el.querySelector('span').textContent = c ? `${c} cargo${c === 1 ? '' : 'es'}` : '';
    });
    layers.callouts.forEach(c => { const el = c.m.getElement(); if (el) el.classList.toggle('on', c.month === m.month); });
    renderTop(i);
  }

  // The overlay's frame is built once; each month only its text and the chart are redrawn,
  // so dragging on the chart keeps working.
  function frame() {
    const lot = ev.why && ev.why.left_on_table;
    root.innerHTML = `
      <div class="h-top">
        <div class="h-when" id="hWhen"></div>
        <div class="h-count" aria-live="off">
          <span class="h-big" id="hBig">$0</span>
          <span class="h-cap">profit missed${lot ? ` <span class="muted">of ${bn(lot.usd)}, estimate</span>` : ''}</span>
        </div>
      </div>
      <div class="h-strip">
        <div class="h-ctrl">
          <button type="button" class="h-play" id="hPlay"></button>
          <span class="h-key"><i class="eu"></i>Europe <i class="as"></i>Asia <i class="red"></i>Asia, while Europe paid more <i class="oth"></i>Other places (mostly Latin America, no price in the model) <span class="muted">· on the map, 1 dot ≈ ${PER} cargoes</span></span>
        </div>
        <div id="hChart"></div>
        <details class="h-how"><summary>How to read this chart</summary>
        <p class="h-read"><b>How to read it:</b> from Feb 2022, whenever Europe paid more (blue in the top row), every US cargo should have gone to Europe. The <b class="red">red</b> slices went to Asia anyway, and the bottom row is the extra profit they missed.</p>
        <p class="h-read"><b>Why is it never 100%?</b> Many cargoes are sold months ahead to buyers in Asia who need the gas at home, and ships are booked before prices move. So only part of the fleet can switch when prices change, and that lag is what our tool shows.</p>
        </details>
      </div>`;
    document.getElementById('hPlay').addEventListener('click', () => (playing ? pause() : play()));
    const box = document.getElementById('hChart');
    let drag = false;
    const toT = e => { const r = box.getBoundingClientRect(); return ((e.clientX - r.left) / r.width * W - LM) / cw(); };
    box.addEventListener('pointerdown', e => { drag = true; pause(); seek(toT(e)); box.setPointerCapture(e.pointerId); });
    box.addEventListener('pointermove', e => { if (drag) seek(toT(e)); });
    box.addEventListener('pointerup', () => { drag = false; });
  }
  function renderTop(i) {
    const m = ev.months[i];
    const share = m.flows ? Math.round((m.flows.Europe || 0) * 100) : null;
    const pick = m.model_best;
    document.getElementById('hWhen').innerHTML = `
          <span class="h-month">${label(m.month)}</span>
          <span class="h-line1">Model says <b class="${pick === 'Europe' ? 'eu' : 'as'}">${esc(pick || '—')}</b>${m.gap_eu_asia != null ? ` · a cargo earned <b>${usd(Math.abs(m.gap_eu_asia))}/MMBtu ${m.gap_eu_asia >= 0 ? 'more' : 'less'}</b> in Europe` : ''}</span>
          <span class="h-line2">${share != null ? `${share}% of US cargoes went to Europe` : ''}${m.cargoes ? ` · ${m.cargoes} cargoes this month` : ''}</span>`;
    document.getElementById('hChart').innerHTML = chart(i);
  }

  /* ---------- the strip chart: three plain rows, one column per month ---------- */
  // 1. Which market paid more (the model's pick)   2. Where US cargoes actually went
  // 3. Profit missed that month
  const W = 1000, H = 206, LM = 200, R = 16;
  const ROW = { pick: [4, 30], went: [40, 124], lost: [134, 180] };
  const cw = () => (W - LM - R) / n();
  const cx = tt => LM + tt * cw();
  function chart(cursor) {
    const ms = ev.months, w = cw(), x = i => LM + i * w, pad = w * 0.12;
    const maxLost = Math.max(1, ...ms.map(m => m.left_usd || 0));
    const rowLabel = (row, l1, l2) => {
      const mid = (ROW[row][0] + ROW[row][1]) / 2;
      return `<text class="h-row" x="${LM - 12}" y="${mid - (l2 ? 3 : -5)}" text-anchor="end">${l1}</text>`
        + (l2 ? `<text class="h-row sub" x="${LM - 12}" y="${mid + 13}" text-anchor="end">${l2}</text>` : '');
    };
    let svg = rowLabel('pick', 'Which paid more?', '') + rowLabel('went', 'Where US cargoes went', 'share of all cargoes')
      + rowLabel('lost', 'Profit missed', 'by not going to Europe (est.)');
    ms.forEach((m, i) => {
      const fut = i > cursor ? ' future' : '', X = x(i) + pad, bw = w - 2 * pad;
      // row 1: the better market
      const eu = m.model_best === 'Europe', [p0, p1] = ROW.pick;
      svg += `<rect class="h-pk ${eu ? 'eu' : 'as'}${fut}" x="${X}" y="${p0}" width="${bw}" height="${p1 - p0}" rx="3"/>`
        + `<text class="h-pkt${fut}" x="${x(i) + w / 2}" y="${p1 - 8}" text-anchor="middle">${eu ? 'EU' : 'ASIA'}</text>`;
      // row 2: where cargoes went, stacked to 100%: Europe at the bottom, then Asia, then other places
      const f = m.flows || {}, [g0, g1] = ROW.went, gh = g1 - g0;
      const e = f.Europe || 0, a = f.Asia || 0, o = Math.max(0, 1 - e - a), wasted = (m.left_usd || 0) > 0;
      let y = g1;
      [[e, 'eu', 'Europe'], [a, wasted ? 'red' : 'as', wasted ? 'Asia, while Europe paid more' : 'Asia'], [o, 'oth', 'other places (not priced)']].forEach(([v, c, nm]) => {
        const hgt = v * gh; y -= hgt;
        if (hgt > 0.3) svg += `<rect class="h-st ${c}${fut}" x="${X}" y="${y}" width="${bw}" height="${hgt}"><title>${label(m.month)}: ${Math.round(v * 100)}% to ${nm}</title></rect>`;
      });
      // row 3: money lost
      const [l0, l1] = ROW.lost, v = m.left_usd || 0;
      if (v > 0) {
        const hgt = Math.max(2, v / maxLost * (l1 - l0 - 12));
        svg += `<rect class="h-lost${fut}" x="${X}" y="${l1 - hgt}" width="${bw}" height="${hgt}"><title>${label(m.month)}: about ${bn(v)} of profit missed</title></rect>`;
        if (!fut) svg += `<text class="h-lostt" x="${x(i) + w / 2}" y="${l1 - hgt - 3}" text-anchor="middle">${bn(v).replace('.0bn', 'bn')}</text>`;
      } else svg += `<line class="h-none${fut}" x1="${X}" x2="${X + bw}" y1="${l1}" y2="${l1}"/>`;
    });
    // the invasion
    const g = ms.findIndex(m => m.month === ev.gap_opened);
    if (g >= 0) svg += `<line class="h-mark" x1="${x(g)}" x2="${x(g)}" y1="0" y2="${ROW.lost[1]}"/>`;
    // months
    ms.forEach((m, i) => { if ((i % 3 === 0 || i === n() - 1 || i === g) && Math.abs(i - g) !== 1) svg += `<text class="h-ax${i === g ? ' mk' : ''}" x="${x(i) + w / 2}" y="${H - 8}" text-anchor="middle">${MON[+m.month.slice(5) - 1]} ${m.month.slice(2, 4)}</text>`; });
    svg += `<line class="h-cursor" id="hCursor" x1="${cx(t)}" x2="${cx(t)}" y1="0" y2="${ROW.lost[1] + 4}"/>`;
    return `<svg class="h-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Month by month: which market paid more, where US LNG cargoes went, and the profit missed">${svg}</svg>`;
  }

  /* ---------- side panel: the story in numbers ---------- */
  function renderSide() {
    const w = ev.why || {}, lot = w.left_on_table;
    const stat = (big, cap) => `<div class="h-stat"><b>${big}</b><span>${cap}</span></div>`;
    side.innerHTML = `
      <h2>The out-of-sync cost</h2>
      ${lot ? `<div class="h-stats">
        ${stat(bn(lot.usd), 'profit missed by not going to Europe (estimate)')}
        ${stat(lot.cargoes_elsewhere, 'US cargoes went to Asia while Europe paid more')}
        ${stat(`$${(lot.avg_gap || 0).toFixed(2)}`, 'more per MMBtu in Europe, on average')}
        ${stat(`${Math.round((lot.avg_share_elsewhere || 0) * 100)}%`, `of US cargoes still went elsewhere, ${label(lot.from)} to ${label(lot.to)}`)}
      </div>` : ''}
      <p class="h-story">${ev.gap_opened ? `The model switched to <b class="eu">Europe</b> in <b>${label(ev.gap_opened)}</b>${EVENTS[ev.gap_opened] ? ', the month Russia invaded Ukraine' : ''}.` : ''}
        ${lot ? ` For the next months Europe paid far more, yet about ${Math.round(lot.avg_share_elsewhere * 100)}% of US cargoes kept going elsewhere, mostly on long-term contracts and earlier deals.` : ''}</p>
      <details class="h-more"><summary>What about other places, and how is it worked out?</summary>
      <div class="h-note2"><b>What about other places?</b> About 8% of US cargoes in 2022 went somewhere else, mostly Latin America (Brazil, Chile, Argentina, Mexico) and a few Middle East and African buyers. They buy through private tenders, so there is no public price to compare. We show them in grey on the map and leave them out of the total, so the $9.3bn is a cautious figure.</div>
      <p class="fine">How it's worked out: each month, for cargoes that went to Asia while the model said Europe, the profit gap per MMBtu × a standard cargo × the number of those cargoes. Unpriced destinations are left out. Prices are monthly averages in $/MMBtu. All figures are estimates.</p>
      </details>
      ${(ev.sources || []).length ? `<p class="fine">Data: ${ev.sources.map(s => esc(s)).join(' · ')}</p>` : ''}`;
  }
})();

/* "LNG Desk: 2022" — a trading game on real 2021-22 prices.
   You run four LNG carriers out of the US Gulf from June 2021 to December 2022. When a ship has
   loaded, pick where it goes (Europe direct, Asia via Panama, Asia via the Cape) and how fast.
   You're paid at the price when it ARRIVES, not today's, so the market can turn under you.
   Divert ships at sea, sign or refuse fixed-price contracts, and ride the 2022 crisis.
   At the end you're compared with our model on autopilot and with what real US cargoes did.

   Economics are a simplified copy of the live model (engine/netback.py): US gas = 1.15 x Henry
   Hub, boil-off 0.1%/day, charter $31k/day for the round trip, ballast fuel $25k/day, port fees
   $0.5m, Panama toll $0.5m + 2 days, Europe regas $0.58/MMBtu. Monthly average prices from the
   2022 event data (TTF, JKM, Henry Hub), interpolated by day. Contract offers are illustrative.
   Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  // ---------- economics ----------
  const P = { cargo: 3.6e6, boil: 0.001, charter: 31000, fuelBallast: 25000, port: 5e5, regas: 0.58, hhMult: 1.15, loadDays: 3, unloadDays: 2, ballastKn: 16 };
  const SPEEDS = { normal: { kn: 17.5, label: 'Normal 17.5 kn', fuel: 0 }, fast: { kn: 19.5, label: 'Fast 19.5 kn', fuel: 40000 } };
  const ROUTES = {
    eu: { dest: 'Europe', name: 'Europe · direct', nm: 5000, wait: 0, toll: 0 },
    pan: { dest: 'Asia', name: 'Asia · via Panama', nm: 9200, wait: 2, toll: 5e5 },
    cape: { dest: 'Asia', name: 'Asia · via the Cape', nm: 16000, wait: 0, toll: 0 },
  };
  const START = Date.UTC(2021, 5, 1), END = Date.UTC(2022, 11, 31), DAY = 864e5;
  const LAST_ORDER = Date.UTC(2022, 10, 30);
  const DAYS_PER_SEC = 3;

  const CONTRACTS = [
    { at: Date.UTC(2021, 10, 10), buyer: 'A Japanese utility', dest: 'Asia', price: 30, cargoes: 3,
      pitch: 'Asian prices are near record highs. Lock in $30/MMBtu delivered for your next 3 cargoes from one ship?' },
    { at: Date.UTC(2022, 0, 20), buyer: 'A German utility', dest: 'Europe', price: 35, cargoes: 3,
      pitch: 'Europe is nervous about Russia. $35/MMBtu delivered for your next 3 cargoes from one ship?' },
  ];
  const EVENTS = [
    { at: Date.UTC(2021, 11, 21), text: 'European gas hits a record high' },
    { at: Date.UTC(2022, 1, 24), text: 'Russia invades Ukraine' },
    { at: Date.UTC(2022, 5, 8), text: 'Fire shuts Freeport LNG in Texas: loading delayed', delay: 10 },
    { at: Date.UTC(2022, 7, 15), text: 'Europe races to fill storage for winter' },
  ];
  const NAMES = ['GULF STAR', 'BAYOU SPIRIT', 'LONE PIONEER', 'SABINE DAWN'];

  // ---------- schematic map (canvas px): Asia appears on both edges, like the flat map ----------
  const W = 1000, H = 460;
  const PT = { us: [420, 250], eu: [770, 135], asiaL: [55, 205], asiaR: [950, 320], mid: [540, 230], panama: [320, 300], cape: [700, 440], cape2: [840, 400] };
  const PATHS = {
    eu: [PT.us, PT.mid, [650, 160], PT.eu],
    pan: [PT.us, PT.panama, [180, 280], PT.asiaL],
    cape: [PT.us, PT.mid, [580, 380], PT.cape, PT.cape2, PT.asiaR],
  };
  const SHARED_NM = 2000;   // Europe and Cape routes share the first stretch across the Atlantic

  // ---------- prices ----------
  let months = [], real = {};
  function price(hub, t) {
    // monthly averages, centred mid-month, linear in between
    const d = new Date(t), y = d.getUTCFullYear(), m = d.getUTCMonth();
    const idx = (y - 2021) * 12 + m - 5 + (d.getUTCDate() - 15) / 30;
    const i = Math.max(0, Math.min(months.length - 1, Math.floor(idx))), j = Math.min(months.length - 1, i + 1);
    const f = Math.max(0, Math.min(1, idx - i));
    return months[i][hub] * (1 - f) + months[j][hub] * f;
  }
  const hubOf = dest => dest === 'Europe' ? 'ttf' : 'jkm';

  function voyage(routeKey, speedKey) {
    const r = ROUTES[routeKey], s = SPEEDS[speedKey];
    const laden = r.nm / (s.kn * 24) + r.wait, ballast = r.nm / (P.ballastKn * 24);
    return { laden, ballast, cost: P.charter * (laden + ballast + P.loadDays + P.unloadDays) + P.fuelBallast * ballast + s.fuel * laden + P.port + r.toll };
  }
  // profit if sold at the price on `priceDay` (today's for an estimate, arrival's for the real thing)
  function profit(dest, ladenDays, cost, loadT, priceT, fixed) {
    const delivered = P.cargo * (1 - P.boil * ladenDays);
    const unit = fixed != null ? fixed : price(hubOf(dest), priceT) - (dest === 'Europe' ? P.regas : 0);
    return delivered * unit - P.cargo * P.hhMult * price('hh', loadT) - cost;
  }

  // ---------- helpers ----------
  const money = v => { const a = Math.abs(v); const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}bn` : a >= 1e6 ? `$${(a / 1e6).toFixed(1)}m` : `$${Math.round(a / 1e3)}k`; return (v < 0 ? '−' : '') + s; };
  const fmtDate = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function pathLen(pts) { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; }
  function along(pts, f) {
    const L = pathLen(pts) * Math.max(0, Math.min(1, f)); let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc + seg >= L) { const k = seg ? (L - acc) / seg : 0; return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]; }
      acc += seg;
    }
    return pts[pts.length - 1];
  }

  // ---------- sound ----------
  let audio = null, muted = false;
  function beep(freq, ms, type = 'sine', vol = 0.07) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = type; o.frequency.value = freq; g.gain.value = vol; o.connect(g); g.connect(audio.destination);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000); o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch { }
  }

  // ---------- DOM ----------
  const el = document.createElement('div');
  el.className = 'intro game desk';
  el.hidden = true;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'LNG Desk 2022');
  el.innerHTML = `
    <div class="intro-card game-card desk-card">
      <button type="button" class="intro-x" aria-label="Close">×</button>
      <div class="d-top">
        <div class="d-date"></div>
        <div class="d-px"></div>
        <div class="d-cash"><span>Profit</span><b>$0</b></div>
        <div class="d-ctl"><button type="button" data-ctl="pause">❚❚</button><button type="button" data-ctl="speed">1×</button><button type="button" data-ctl="mute">♪</button></div>
      </div>
      <div class="d-main">
        <div class="d-stage"><canvas width="${W}" height="${H}"></canvas><div class="d-banner" hidden></div><div class="g-over"></div></div>
        <aside class="d-side"><div class="d-fleet"></div><div class="d-panel"></div></aside>
      </div>
    </div>`;
  document.body.appendChild(el);
  const cv = el.querySelector('canvas'), ctx = cv.getContext('2d');
  const over = el.querySelector('.g-over'), fleetEl = el.querySelector('.d-fleet'), panel = el.querySelector('.d-panel');
  const banner = el.querySelector('.d-banner');

  // ---------- game state ----------
  let g = null, raf = 0, last = 0;

  function newGame() {
    return {
      t: START, speed: 1, paused: false, cash: 0, log: [], pops: [], offers: CONTRACTS.map(c => ({ ...c, state: 'pending' })),
      events: EVENTS.map(e => ({ ...e, fired: false })), selected: null, done: false,
      ships: NAMES.map((name, i) => ({ id: i, name, state: 'loading', until: START + (i * 7 + P.loadDays) * DAY, loadT: START + i * 7 * DAY, voyages: 0, contract: null, delayed: 0 })),
    };
  }

  async function open() {
    el.hidden = false;
    if (!months.length) {
      over.className = 'g-over show'; over.innerHTML = '<p class="g-load">Loading 2021-22 prices…</p>';
      try {
        const e = await API.event('2022');
        months = e.months.filter(m => m.month >= '2021-06' && m.month <= '2022-12');
        months.forEach(m => { real[m.month] = m; });
        while (months.length < 20) months.push(months[months.length - 1]);   // a little room for late arrivals
      } catch (err) { over.innerHTML = `<p class="g-load">Couldn't load prices (${esc(err.message)}).</p>`; return; }
    }
    title();
  }
  function close() { el.hidden = true; cancelAnimationFrame(raf); g = null; }

  function title() {
    cancelAnimationFrame(raf);
    g = newGame(); g.paused = true;
    draw(); renderTop(); renderFleet(); panel.innerHTML = '';
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">Trading game · about 3 minutes</p>
      <h2>LNG Desk: 2022</h2>
      <ul class="d-rules">
        <li>You run <b>4 LNG tankers</b> out of Texas, June 2021 to December 2022. Real prices.</li>
        <li>When a ship has loaded, pick <b>where</b> (Europe, or Asia via Panama or the Cape) and <b>how fast</b>.</li>
        <li>You're paid at the price <b>when it arrives</b>, weeks later. The market can turn while you're at sea.</li>
        <li>Click a ship at sea to <b>divert</b> it. Buyers will offer <b>fixed-price contracts</b>: safe, but locked.</li>
      </ul>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Start trading</button></div>`;
  }

  function start() {
    g = newGame();
    over.className = 'g-over'; over.innerHTML = '';
    last = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
    renderFleet(); renderPanel();
  }

  // ---------- simulation ----------
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!g) return;
    const dt = Math.min(100, now - last); last = now;
    if (!g.paused && !g.done) step(dt / 1000 * DAYS_PER_SEC * g.speed * DAY);
    draw(); renderTop();
  }

  function step(ms) {
    g.t += ms;
    for (const e of g.events) if (!e.fired && g.t >= e.at) {
      e.fired = true; showBanner(e.text); beep(330, 200, 'triangle');
      if (e.delay) g.ships.filter(s => s.state === 'loading').forEach(s => { s.until += e.delay * DAY; s.delayed = e.delay; });
    }
    for (const o of g.offers) if (o.state === 'pending' && g.t >= o.at) { o.state = 'open'; g.paused = true; g.offer = o; beep(520, 120); beep(780, 160); renderPanel(); }
    for (const s of g.ships) advance(s);
    if (g.t > LAST_ORDER && g.ships.every(s => s.state !== 'laden' && s.state !== 'unloading')) finish();
  }

  function advance(s) {
    if (s.state === 'ready' || g.t < s.until) return;
    if (s.state === 'loading') {
      if (g.t > LAST_ORDER) { s.state = 'idle'; renderFleet(); return; }
      s.state = 'ready'; s.loadT = g.t; g.paused = true; g.selected = s.id; beep(880, 80); beep(1100, 80);
      renderFleet(); renderPanel();
    } else if (s.state === 'laden') {
      s.state = 'unloading'; s.until = g.t + P.unloadDays * DAY;
      const v = s.v, p = profit(v.dest, v.laden, v.cost, s.loadT, g.t, v.fixed);
      g.cash += p; s.voyages++;
      g.log.push({ ship: s.name, dest: v.dest, route: v.route, profit: p, est: v.est, fixed: v.fixed, diverted: v.diverted, arrive: g.t });
      const at = v.path[v.path.length - 1];
      g.pops.push({ x: at[0], y: at[1] - 16, text: (p >= 0 ? '+' : '') + money(p), good: p >= 0, at: performance.now() });
      beep(p >= 0 ? 740 : 160, 200, p >= 0 ? 'sine' : 'square');
      if (s.contract) { s.contract.left--; if (s.contract.left <= 0) s.contract = null; }
      renderFleet();
    } else if (s.state === 'unloading') {
      s.state = 'ballast'; s.from = g.t; s.until = g.t + s.v.ballast * DAY; s.backPath = PATHS[s.v.route].slice().reverse();
    } else if (s.state === 'ballast') {
      s.state = 'loading'; s.until = g.t + P.loadDays * DAY; renderFleet();
    }
  }

  function order(s, routeKey, speedKey) {
    const r = ROUTES[routeKey], vy = voyage(routeKey, speedKey);
    const fixed = s.contract ? s.contract.price : null;
    s.v = { route: routeKey, dest: r.dest, speed: speedKey, laden: vy.laden, ballast: vy.ballast, cost: vy.cost, fixed, path: PATHS[routeKey], nm: r.nm,
      est: profit(r.dest, vy.laden, vy.cost, g.t, g.t, fixed), arrive: g.t + vy.laden * DAY };
    s.state = 'laden'; s.from = g.t; s.until = s.v.arrive;
    beep(600, 90);
    const next = g.ships.find(x => x.state === 'ready');
    g.selected = next ? next.id : null;
    if (!next && !g.offer) g.paused = false;
    renderFleet(); renderPanel();
  }

  // divert a laden ship: back-track to where the routes split, then the new route
  function divertPlan(s, routeKey) {
    const v = s.v, k = (g.t - s.from) / (v.arrive - s.from), sailed = k * v.nm;
    const shared = (['eu', 'cape'].includes(v.route) && ['eu', 'cape'].includes(routeKey)) ? SHARED_NM : 0;
    const keep = Math.min(sailed, shared), back = sailed - keep;
    const nm = back + ROUTES[routeKey].nm - keep;
    const kn = SPEEDS[v.speed].kn, left = nm / (kn * 24) + ROUTES[routeKey].wait;
    const ladenSoFar = (g.t - s.from) / DAY;
    const ballast = ROUTES[routeKey].nm / (P.ballastKn * 24);
    const cost = P.charter * (ladenSoFar + left + ballast + P.loadDays + P.unloadDays) + P.fuelBallast * ballast + SPEEDS[v.speed].fuel * (ladenSoFar + left) + P.port + ROUTES[routeKey].toll + (v.route === 'pan' && ladenSoFar > 6 ? 5e5 : 0);
    return { nm, left, laden: ladenSoFar + left, cost, ballast, est: profit(ROUTES[routeKey].dest, ladenSoFar + left, cost, s.loadT, g.t, null) };
  }
  function divert(s, routeKey) {
    const plan = divertPlan(s, routeKey);
    const here = shipPos(s);
    const tail = PATHS[routeKey].slice(['eu', 'cape'].includes(s.v.route) && ['eu', 'cape'].includes(routeKey) ? 1 : 0);
    s.v = { ...s.v, route: routeKey, dest: ROUTES[routeKey].dest, laden: plan.laden, ballast: plan.ballast, cost: plan.cost, path: [here, ...tail], nm: plan.nm, est: plan.est, diverted: true, arrive: g.t + plan.left * DAY };
    s.from = g.t; s.until = s.v.arrive;
    beep(500, 90); beep(700, 90);
    const next = g.ships.find(x => x.state === 'ready');
    g.selected = next ? next.id : null; g.paused = !!next || !!g.offer;
    renderFleet(); renderPanel();
  }

  function shipPos(s) {
    if (s.state === 'laden') return along(s.v.path, (g.t - s.from) / (s.v.arrive - s.from));
    if (s.state === 'unloading') return s.v.path[s.v.path.length - 1];
    if (s.state === 'ballast') return along(s.backPath, (g.t - s.from) / (s.until - s.from));
    return [PT.us[0] - 45 + s.id * 30, PT.us[1] + 52];
  }

  // ---------- autopilots for the score: our model, and the real market ----------
  function autopilot(mode) {
    const ships = NAMES.map((_, i) => ({ t: START + (i * 7 + P.loadDays) * DAY })), total = { profit: 0, n: 0 };
    for (const s of ships) {
      while (s.t <= LAST_ORDER) {
        const opts = ['eu', 'pan', 'cape'].map(k => { const vy = voyage(k, 'normal'); return { k, vy, est: profit(ROUTES[k].dest, vy.laden, vy.cost, s.t, s.t, null), act: profit(ROUTES[k].dest, vy.laden, vy.cost, s.t, s.t + vy.laden * DAY, null) }; });
        const bestOf = d => opts.filter(o => ROUTES[o.k].dest === d).sort((a, b) => b.est - a.est)[0];
        const eu = bestOf('Europe'), as = bestOf('Asia');
        let pick, p;
        if (mode === 'best') { pick = opts.slice().sort((a, b) => (b.act / (b.vy.laden + b.vy.ballast)) - (a.act / (a.vy.laden + a.vy.ballast)))[0]; p = pick.act; }
        else {
          // the real market: split like real US cargoes did that month (Europe vs Asia share)
          const m = real[new Date(s.t).toISOString().slice(0, 7)] || months[months.length - 1];
          const e = m.flows.Europe || 0, a = m.flows.Asia || 0, w = e + a ? e / (e + a) : 0.5;
          p = w * eu.act + (1 - w) * as.act; pick = w >= 0.5 ? eu : as;
        }
        total.profit += p; total.n++;
        s.t += (pick.vy.laden + pick.vy.ballast + P.unloadDays + P.loadDays) * DAY;
      }
    }
    return total;
  }

  function finish() {
    if (g.done) return;
    g.done = true;
    const best = autopilot('best'), mkt = autopilot('market');
    const n = g.log.length, avg = n ? g.cash / n : 0;
    const surprises = g.log.filter(l => l.fixed == null).map(l => ({ ...l, miss: l.profit - l.est })).sort((a, b) => a.miss - b.miss);
    const worst = surprises[0];
    const rank = [{ who: 'You', v: g.cash }, { who: 'Real US cargoes (same fleet, split like the real ones)', v: mkt.profit }].sort((a, b) => b.v - a.v);
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">Desk closed · 31 Dec 2022</p>
      <h2>You made ${money(g.cash)} on ${n} cargoes</h2>
      <ol class="d-rank">${rank.map((r, i) => `<li class="${r.who === 'You' ? 'me' : ''}"><span>${i + 1}</span>${esc(r.who)}<b>${money(r.v)}</b></li>`).join('')}
        <li class="ref"><span>★</span>Perfect hindsight: every cargo to whatever paid most on arrival<b>${money(best.profit)}</b></li></ol>
      <p class="g-res">Left on the table vs perfect hindsight: <b>you ${money(best.profit - g.cash)}</b>, real cargoes ${money(best.profit - mkt.profit)}.</p>
      ${worst && worst.miss < -5e6 ? `<p class="g-res">Your most out-of-sync cargo: <b>${esc(worst.ship)}</b> to ${esc(worst.dest)}, expected ${money(worst.est)} when you sent it, got ${money(worst.profit)} on arrival. Prices moved while it sailed.</p>` : ''}
      <p class="g-res">${g.cash >= mkt.profit ? 'You beat the real market.' : 'The real market beat you this time.'} Every cargo you sent was priced on today's market but paid on arrival: that gap is being out of sync. <b>Our live map shows it for real ships, as it happens.</b></p>
      <p class="g-hint">Same 4-ship fleet and normal speed for the benchmarks. Simplified economics from our model; monthly average prices; contract offers illustrative. Estimates.</p>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Play again</button><button type="button" class="intro-btn alt" data-act="live">See today's ships</button></div>`;
    beep(g.cash >= mkt.profit ? 784 : 220, 500, 'triangle');
    panel.innerHTML = '';
  }

  // ---------- rendering ----------
  function renderTop() {
    if (!g) return;
    el.querySelector('.d-date').textContent = fmtDate(Math.min(g.t, END));
    const hub = (k, n, c) => `<span class="${c}"><i>${n}</i>$${price(k, g.t).toFixed(2)}</span>`;
    el.querySelector('.d-px').innerHTML = hub('ttf', 'Europe TTF', 'eu') + hub('jkm', 'Asia JKM', 'as') + hub('hh', 'US gas HH', 'us');
    const c = el.querySelector('.d-cash b'); c.textContent = money(g.cash); c.classList.toggle('neg', g.cash < 0);
    el.querySelector('[data-ctl=pause]').textContent = g.paused ? '▶' : '❚❚';
    el.querySelector('[data-ctl=speed]').textContent = `${g.speed}×`;
  }

  function status(s) {
    switch (s.state) {
      case 'loading': return `Loading in Texas${s.delayed ? ' (delayed)' : ''}`;
      case 'ready': return '<b class="go">Loaded: needs orders</b>';
      case 'laden': return `To ${s.v.dest} · arrives ${fmtDate(s.v.arrive)}${s.v.fixed != null ? ' · contract' : ''}`;
      case 'unloading': return `Unloading in ${s.v.dest}`;
      case 'ballast': return 'Sailing back empty';
      default: return 'Done for the year';
    }
  }
  function renderFleet() {
    if (!g) return;
    fleetEl.innerHTML = `<h4>Your fleet</h4>` + g.ships.map(s => `
      <button type="button" class="d-ship ${s.state} ${g.selected === s.id ? 'sel' : ''}" data-ship="${s.id}">
        <i style="--c:${shipColor(s)}"></i><span><b>${s.name}</b>${s.contract ? `<em>contract: ${s.contract.left} left</em>` : ''}<small>${status(s)}</small></span>
      </button>`).join('');
  }

  function renderPanel() {
    if (!g || g.done) return;
    if (g.offer) {
      const o = g.offer;
      const free = g.ships.filter(s => !s.contract);
      panel.innerHTML = `
        <div class="d-offer">
          <p class="intro-kicker">Contract offer · illustrative</p>
          <h4>${esc(o.buyer)}</h4>
          <p>${esc(o.pitch)}</p>
          <p class="d-now">Today: ${o.dest === 'Europe' ? 'TTF' : 'JKM'} $${price(hubOf(o.dest), g.t).toFixed(2)}. Fixed: <b>$${o.price.toFixed(2)}</b>, ${o.cargoes} cargoes, ${o.dest} only.</p>
          ${free.length ? `<label>Ship: <select class="d-pick">${free.map(s => `<option value="${s.id}">${s.name}</option>`).join('')}</select></label>
          <div class="d-btns"><button type="button" class="intro-btn" data-offer="yes">Sign</button><button type="button" class="intro-btn alt" data-offer="no">Refuse</button></div>`
          : `<p>All ships are already under contract.</p><div class="d-btns"><button type="button" class="intro-btn alt" data-offer="no">OK</button></div>`}
        </div>`;
      return;
    }
    const s = g.ships.find(x => x.id === g.selected);
    if (!s) {
      const waiting = g.ships.filter(x => x.state === 'ready').length;
      panel.innerHTML = `<p class="d-tip">${waiting ? 'A ship is waiting for orders: click it.' : 'Click a ship at sea to divert it. Space pauses.'}</p>${g.log.length ? `<h4>Last cargoes</h4><ul class="d-log">${g.log.slice(-4).reverse().map(l => `<li><span>${esc(l.ship)} → ${esc(l.dest)}${l.diverted ? ' (diverted)' : ''}${l.fixed != null ? ' (contract)' : ''}</span><b class="${l.profit >= 0 ? 'pos' : 'neg'}">${money(l.profit)}</b><small>expected ${money(l.est)}</small></li>`).join('')}</ul>` : ''}`;
      return;
    }
    if (s.state === 'ready') {
      const speed = panel.dataset.speed || 'normal';
      const opts = Object.keys(ROUTES).filter(k => !s.contract || ROUTES[k].dest === s.contract.dest).map(k => {
        const vy = voyage(k, speed), est = profit(ROUTES[k].dest, vy.laden, vy.cost, g.t, g.t, s.contract ? s.contract.price : null);
        return { k, vy, est };
      });
      const best = Math.max(...opts.map(o => o.est));
      panel.innerHTML = `
        <h4>${s.name}: where to?</h4>
        <p class="d-sub">Estimates use <b>today's</b> prices. You'll be paid at the price on arrival.${s.contract ? ` Under contract: ${s.contract.dest} at $${s.contract.price}.` : ''}</p>
        <div class="d-speed"><button type="button" data-speed="normal" class="${speed === 'normal' ? 'on' : ''}">Normal</button><button type="button" data-speed="fast" class="${speed === 'fast' ? 'on' : ''}">Fast (+$40k/day fuel)</button></div>
        ${opts.map(o => `<button type="button" class="d-route ${ROUTES[o.k].dest === 'Europe' ? 'eu' : 'as'} ${o.est === best ? 'best' : ''}" data-route="${o.k}">
          <span><b>${ROUTES[o.k].name}</b><small>${Math.round(o.vy.laden)} days · arrives ${fmtDate(g.t + o.vy.laden * DAY)}</small></span>
          <em class="${o.est >= 0 ? 'pos' : 'neg'}">${money(o.est)}</em></button>`).join('')}`;
      return;
    }
    if (s.state === 'laden') {
      const others = Object.keys(ROUTES).filter(k => k !== s.v.route && (!s.contract) && !(s.v.fixed != null));
      const stay = profit(s.v.dest, s.v.laden, s.v.cost, s.loadT, g.t, s.v.fixed);
      panel.innerHTML = `
        <h4>${s.name} at sea</h4>
        <p class="d-sub">Heading to ${s.v.dest}, arrives ${fmtDate(s.v.arrive)}. At today's prices this cargo makes <b>${money(stay)}</b>.</p>
        ${s.v.fixed != null ? '<p class="d-sub">Under contract: it can\'t be diverted.</p>' : others.map(k => { const pl = divertPlan(s, k); return `
          <button type="button" class="d-route ${ROUTES[k].dest === 'Europe' ? 'eu' : 'as'} ${pl.est > stay ? 'best' : ''}" data-divert="${k}">
            <span><b>Divert: ${ROUTES[k].name}</b><small>${Math.round(pl.left)} more days</small></span><em class="${pl.est >= 0 ? 'pos' : 'neg'}">${money(pl.est)}</em></button>`; }).join('')}
        <button type="button" class="d-cancel" data-act="deselect">Keep course</button>`;
      return;
    }
    panel.innerHTML = `<h4>${s.name}</h4><p class="d-sub">${status(s)}</p>`;
  }

  function shipColor(s) {
    if (s.state === 'ready') return '#ffffff';
    if (s.state === 'laden' || s.state === 'unloading') return s.v.dest === 'Europe' ? (css('--eu') || '#4fc3f7') : (css('--as') || '#f0b247');
    return '#7f8f99';
  }

  function draw() {
    if (!g) return;
    const eu = css('--eu') || '#4fc3f7', as = css('--as') || '#f0b247', good = css('--agree') || '#34c759', bad = css('--disagree') || '#ff3b30';
    ctx.clearRect(0, 0, W, H);
    // routes
    ctx.setLineDash([5, 7]); ctx.lineWidth = 2;
    for (const [k, pts] of Object.entries(PATHS)) {
      ctx.strokeStyle = k === 'eu' ? 'rgba(79,195,247,.3)' : 'rgba(240,178,71,.3)';
      ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = '600 11px "IBM Plex Sans", sans-serif'; ctx.fillStyle = 'rgba(232,238,242,.45)'; ctx.textAlign = 'center';
    ctx.fillText('Panama', PT.panama[0], PT.panama[1] + 16); ctx.fillText('Cape of Good Hope', PT.cape[0], PT.cape[1] + 16);
    port(PT.us, '#c9a7ff', 'US GULF'); port(PT.eu, eu, 'EUROPE'); port(PT.asiaL, as, 'ASIA'); port(PT.asiaR, as, 'ASIA');
    // live price tags at the ports
    ctx.font = '700 15px "IBM Plex Mono", monospace';
    ctx.fillStyle = eu; ctx.fillText(`$${price('ttf', g.t).toFixed(1)}`, PT.eu[0], PT.eu[1] - 22);
    ctx.fillStyle = as; ctx.fillText(`$${price('jkm', g.t).toFixed(1)}`, PT.asiaL[0], PT.asiaL[1] - 22); ctx.fillText(`$${price('jkm', g.t).toFixed(1)}`, PT.asiaR[0], PT.asiaR[1] - 22);
    // ships
    const tnow = performance.now();
    for (const s of g.ships) {
      const [x, y] = shipPos(s), c = shipColor(s);
      if (s.state === 'ready') {
        ctx.strokeStyle = '#fff'; ctx.globalAlpha = 0.5 + 0.5 * Math.sin(tnow / 150); ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
      }
      if (g.selected === s.id) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 19, 0, Math.PI * 2); ctx.stroke(); }
      ship(x, y, c, s.state === 'ballast' ? 0.8 : 1, s.state === 'ballast');
      ctx.fillStyle = 'rgba(232,238,242,.8)'; ctx.font = '600 10px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center';
      if (s.state === 'laden' || s.state === 'ready') ctx.fillText(s.name, x, y + 20);
    }
    // money pops
    g.pops = g.pops.filter(p => tnow - p.at < 1800);
    for (const p of g.pops) {
      const a = 1 - (tnow - p.at) / 1800;
      ctx.globalAlpha = a; ctx.fillStyle = p.good ? good : bad; ctx.font = '700 24px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(p.text, p.x, p.y - (1 - a) * 46); ctx.globalAlpha = 1;
    }
  }
  function port([x, y], c, name) {
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.3; ctx.strokeStyle = c; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = c; ctx.font = '700 14px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(name, x, y + 30);
  }
  function ship(x, y, c, s, hollow) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.beginPath(); ctx.moveTo(-13, -4); ctx.lineTo(11, -4); ctx.lineTo(15, 0); ctx.lineTo(11, 5); ctx.lineTo(-13, 5); ctx.closePath();
    if (hollow) { ctx.strokeStyle = c; ctx.lineWidth = 1.5; ctx.stroke(); } else { ctx.fillStyle = c; ctx.fill(); ctx.fillStyle = 'rgba(0,0,0,.35)'; [-6, 1, 8].forEach(dx => { ctx.beginPath(); ctx.arc(dx, -4, 3, Math.PI, 0); ctx.fill(); }); }
    ctx.restore();
  }
  let bannerTimer = 0;
  function showBanner(text) {
    banner.hidden = false; banner.textContent = `BREAKING · ${text}`;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { banner.hidden = true; }, 3500);
  }

  // ---------- input ----------
  el.addEventListener('click', e => {
    if (e.target === el) return close();
    const b = e.target.closest('button');
    if (b) {
      if (b.classList.contains('intro-x')) return close();
      if (b.dataset.act === 'start') return start();
      if (b.dataset.act === 'live') { close(); document.querySelector('.modetoggle button[data-mode="live"]').click(); return; }
      if (!g) return;
      if (b.dataset.ctl === 'pause') { if (!g.ships.some(s => s.state === 'ready') && !g.offer) g.paused = !g.paused; return; }
      if (b.dataset.ctl === 'speed') { g.speed = g.speed === 1 ? 2 : g.speed === 2 ? 4 : 1; return; }
      if (b.dataset.ctl === 'mute') { muted = !muted; b.classList.toggle('off', muted); return; }
      if (b.dataset.ship != null) { g.selected = +b.dataset.ship; renderFleet(); renderPanel(); return; }
      if (b.dataset.speed) { panel.dataset.speed = b.dataset.speed; renderPanel(); return; }
      const s = g.ships.find(x => x.id === g.selected);
      if (b.dataset.route && s) { order(s, b.dataset.route, panel.dataset.speed || 'normal'); panel.dataset.speed = 'normal'; return; }
      if (b.dataset.divert && s) return divert(s, b.dataset.divert);
      if (b.dataset.act === 'deselect') { g.selected = null; renderFleet(); renderPanel(); return; }
      if (b.dataset.offer) {
        const o = g.offer;
        if (b.dataset.offer === 'yes') {
          const ship = g.ships.find(x => x.id === +panel.querySelector('.d-pick').value);
          ship.contract = { price: o.price, dest: o.dest, left: o.cargoes, buyer: o.buyer };
          o.state = 'signed'; beep(880, 120);
        } else o.state = 'refused';
        g.offer = null;
        const ready = g.ships.find(x => x.state === 'ready');
        if (ready) g.selected = ready.id; else g.paused = false;
        renderFleet(); renderPanel();
      }
      return;
    }
    // click a ship on the map
    if (e.target === cv && g && !g.done) {
      const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width, y = (e.clientY - r.top) * H / r.height;
      const hit = g.ships.map(s => ({ s, d: Math.hypot(shipPos(s)[0] - x, shipPos(s)[1] - y) })).sort((a, b) => a.d - b.d)[0];
      if (hit && hit.d < 26) { g.selected = hit.s.id; if (hit.s.state === 'laden') g.paused = true; renderFleet(); renderPanel(); }
    }
  });
  document.addEventListener('keydown', e => {
    if (el.hidden) return;
    if (e.key === 'Escape') return close();
    if (e.key === ' ' && g && !g.done && !g.offer && !g.ships.some(s => s.state === 'ready')) { e.preventDefault(); g.paused = !g.paused; }
  });

  // "Play" in the top bar, and on the intro card
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'aboutbtn playbtn'; btn.textContent = 'Play';
  btn.title = 'LNG Desk: 2022, a 3-minute trading game on real prices';
  btn.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  toggle.parentNode.insertBefore(btn, toggle);
  const go = document.querySelector('.intro .intro-go');
  if (go) {
    const b2 = document.createElement('button');
    b2.type = 'button'; b2.className = 'intro-btn alt'; b2.textContent = 'Play the trading game';
    b2.addEventListener('click', () => { document.querySelector('.intro').hidden = true; open(); });
    go.appendChild(b2);
  }
  window.Game = { open, _state: () => g };
})();

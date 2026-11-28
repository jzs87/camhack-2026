/* "Out of Sync": a 60-second game on real 2021-22 prices.
   Time races (one second = about a week), Oct 2021 to Dec 2022. Cargoes pop out of Texas every 1.5 seconds: send each
   one to Europe (→) or Asia (←). The price chart keeps moving while it sails, and you're paid at
   the price on ARRIVAL. When the better market flips, ships heading the wrong way flash
   "OUT OF SYNC" with what turning would gain at today's prices: press Space (or click it) to turn it round.
   About a third of cargoes are on fixed-destination contracts: they sail on their own, and turning one
   costs a $10m break fee (illustrative). No hint says which port pays more: read the chart. Your score is how often you stayed in sync,
   against the real US cargoes in the same months (US government data).

   Economics are a simplified copy of the live model (engine/netback.py): US gas 1.15 x Henry Hub,
   boil-off 0.1%/day, charter $31k/day for the round trip, ballast fuel $25k/day, port fees $0.5m,
   Panama toll $0.5m + 2 days, Europe regas $0.58/MMBtu. Monthly average prices (2022 event data)
   interpolated by day. Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const P = { cargo: 3.6e6, boil: 0.001, charter: 31000, fuel: 25000, port: 5e5, regas: 0.58, hh: 1.15, kn: 17.5, ballastKn: 16 };
  const ROUTE = { Europe: { nm: 5000, wait: 0, toll: 0 }, Asia: { nm: 9200, wait: 2, toll: 5e5 } };
  const START = Date.UTC(2021, 9, 1), END = Date.UTC(2022, 11, 31), DAY = 864e5;
  const DAYS_PER_SEC = 7.6, SPAWN_MS = 1300, DECIDE_MS = 2000;
  const CONTRACT_SHARE = 0.35, CONTRACT_FEE = 10e6;   // illustrative: share of cargoes on fixed-destination contracts, and the cost of breaking one
  const EVENTS = [
    { at: Date.UTC(2021, 11, 21), text: 'European gas hits a record high' },
    { at: Date.UTC(2022, 1, 24), text: 'Russia invades Ukraine' },
    { at: Date.UTC(2022, 5, 8), text: 'Fire shuts Freeport LNG in Texas' },
    { at: Date.UTC(2022, 7, 15), text: 'Europe races to fill storage for winter' },
  ];

  // ---------- prices and economics ----------
  let months = [], real = {};
  function price(hub, t) {
    const d = new Date(t), idx = (d.getUTCFullYear() - 2021) * 12 + d.getUTCMonth() - 5 + (d.getUTCDate() - 15) / 30;
    const i = Math.max(0, Math.min(months.length - 1, Math.floor(idx))), j = Math.min(months.length - 1, i + 1), f = Math.max(0, Math.min(1, idx - i));
    return months[i][hub] * (1 - f) + months[j][hub] * f;
  }
  function voyage(dest) {
    const r = ROUTE[dest], laden = r.nm / (P.kn * 24) + r.wait, ballast = r.nm / (P.ballastKn * 24);
    return { laden, cost: P.charter * (laden + ballast + 5) + P.fuel * ballast + P.port + r.toll };
  }
  // profit of a cargo loaded at loadT, sold at sellT, after `laden` days at sea
  function value(dest, loadT, sellT, laden, cost) {
    const unit = dest === 'Europe' ? price('ttf', sellT) - P.regas : price('jkm', sellT);
    return P.cargo * (1 - P.boil * laden) * unit - P.cargo * P.hh * price('hh', loadT) - cost;
  }
  // which market pays more for a cargo leaving at t (judged at each one's arrival)
  function better(t) {
    const e = voyage('Europe'), a = voyage('Asia');
    return value('Europe', t, t + e.laden * DAY, e.laden, e.cost) >= value('Asia', t, t + a.laden * DAY, a.laden, a.cost) ? 'Europe' : 'Asia';
  }
  // which market pays more right now, for a cargo leaving today, at today's prices (what you'd see)
  function betterNow(t) {
    const e = voyage('Europe'), a = voyage('Asia');
    return value('Europe', t, t, e.laden, e.cost) >= value('Asia', t, t, a.laden, a.cost) ? 'Europe' : 'Asia';
  }

  const money = v => { const a = Math.abs(v); const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}bn` : a >= 1e6 ? `$${Math.round(a / 1e6)}m` : `$${Math.round(a / 1e3)}k`; return (v < 0 ? '−' : '+') + s; };
  const fmt = t => new Date(t).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;

  // ---------- sound ----------
  let audio = null, muted = false;
  function beep(f, ms, type = 'sine', vol = 0.06) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = type; o.frequency.value = f; g.gain.value = vol; o.connect(g); g.connect(audio.destination);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000); o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch { }
  }

  // ---------- DOM ----------
  const W = 1000, H = 560, CH = 170;   // canvas, with the price chart in the top CH px
  const PT = { us: [500, 470], Europe: [900, 300], Asia: [100, 300] };
  const el = document.createElement('div');
  el.className = 'intro game sync';
  el.hidden = true;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Out of Sync game');
  el.innerHTML = `
    <div class="intro-card game-card sync-card">
      <button type="button" class="intro-x" aria-label="Close">×</button>
      <button type="button" class="g-mute" title="Sound on/off">♪</button>
      <div class="s-hud">
        <div class="s-date"></div>
        <div class="s-meter"><span>In sync</span><div class="s-bar"><i></i></div><b></b></div>
        <div class="s-cash"><span>Profit</span><b></b></div>
        <div class="s-streak"></div>
      </div>
      <div class="s-stage"><canvas width="${W}" height="${H}"></canvas><div class="g-over"></div></div>
      <div class="g-controls s-controls">
        <button type="button" class="intro-btn g-as" data-go="Asia">◀ Asia</button>
        <button type="button" class="intro-btn alt g-turn" data-turn="1">↺ Turn best ship <small>Space</small></button>
        <button type="button" class="intro-btn g-eu" data-go="Europe">Europe ▶</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  const cv = el.querySelector('canvas'), ctx = cv.getContext('2d'), over = el.querySelector('.g-over');

  let g = null, raf = 0, last = 0;

  async function open() {
    el.hidden = false;
    if (!months.length) {
      over.className = 'g-over show'; over.innerHTML = '<p class="g-load">Loading 2021-22 prices…</p>';
      try {
        const e = await API.event('2022');
        months = e.months.filter(m => m.month >= '2021-06' && m.month <= '2022-12');
        months.forEach(m => { real[m.month] = m; });
        months.push(months[months.length - 1], months[months.length - 1]);
      } catch (err) { over.innerHTML = `<p class="g-load">Couldn't load prices (${esc(err.message)}).</p>`; return; }
    }
    title();
  }
  function close() { el.hidden = true; cancelAnimationFrame(raf); g = null; }

  function title() {
    cancelAnimationFrame(raf);
    g = fresh(); g.paused = true; draw(performance.now()); hud();
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">60 seconds · real 2021-22 prices</p>
      <h2>Out of Sync</h2>
      <ul class="d-rules">
        <li>Cargoes leave Texas non-stop. Send each free one fast: <b class="as">← Asia</b> or <b class="eu">Europe →</b>. Too slow counts as out of sync.</li>
        <li>Prices keep moving while it sails. <b>You're paid on arrival</b>, not today. Read the chart: no one tells you which port pays more.</li>
        <li>When the market flips, wrong-way ships flash <b class="bad">OUT OF SYNC</b> with what turning would gain. Press <b>Space</b> (or click the ship) to turn the best one.</li>
        <li>About a third of cargoes are on <b>contracts</b> 🔒 with a fixed buyer. Turning one costs a <b>$10m break fee</b>. Worth it?</li>
        <li>Stay in sync more often than the real US cargoes did in 2021-22.</li>
      </ul>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Start</button></div>`;
  }

  function fresh() {
    return { t: START, cargoes: [], pops: [], cash: 0, n: 0, inSync: 0, streak: 0, best: 0, slow: 0, flips: 0, broken: 0, fees: 0, nextSpawn: 0, ev: 0, banner: null, done: false, flash: 0, lastBest: null, worst: null };
  }
  function start() {
    g = fresh(); over.className = 'g-over'; over.innerHTML = '';
    g.t0 = performance.now() + 2000; last = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!g) return;
    if (now < g.t0) { draw(now); hud(); countdown(Math.ceil((g.t0 - now) / 670)); return; }
    if (over.classList.contains('count')) { over.className = 'g-over'; over.innerHTML = ''; }
    const dt = Math.min(80, now - last); last = now;
    if (!g.done) tick(now, dt);
    draw(now); hud();
  }
  function countdown(n) {
    if (g.cd === n) return; g.cd = n; beep(n === 1 ? 990 : 520, 90);
    over.className = 'g-over show count'; over.innerHTML = `<div class="g-count">${n}</div>`;
  }

  function tick(now, dt) {
    if (g.t < END) g.t = Math.min(END, g.t + dt / 1000 * DAYS_PER_SEC * DAY);
    // events
    while (g.ev < EVENTS.length && g.t >= EVENTS[g.ev].at) { g.banner = { text: EVENTS[g.ev].text, at: now }; g.ev++; beep(330, 200, 'triangle'); }
    // the market flips (for cargoes at sea: which market pays more on arrival, at today's prices)
    const bn = betterNow(g.t);
    if (g.lastBest && bn !== g.lastBest) { g.flash = now; g.flips++; beep(220, 120, 'sawtooth', 0.05); beep(440, 120, 'sawtooth', 0.05); }
    g.lastBest = bn;
    // spawn
    g.nextSpawn -= dt;
    if (g.t < END - 25 * DAY && g.nextSpawn <= 0) {
      const docked = g.cargoes.some(c => c.state === 'dock');
      const contract = docked ? Math.random() < 0.5 : Math.random() < CONTRACT_SHARE;
      if (contract) {
        // a contract cargo: its buyer fixed the destination (drawn from the real Europe/Asia split that month)
        {
          const m = real[new Date(g.t).toISOString().slice(0, 7)], e = m ? m.flows.Europe || 0 : 1, a = m ? m.flows.Asia || 0 : 1;
          const c = { id: g.ids = (g.ids || 0) + 1, loadT: g.t, contract: true };
          g.cargoes.push(c); send(c, Math.random() < a / (e + a || 1) ? 'Asia' : 'Europe', false);
          g.pops.push({ x: PT.us[0] + (c.dest === 'Europe' ? 120 : -120), y: PT.us[1] - 10, text: `CONTRACT → ${c.dest.toUpperCase()}`, good: true, neutral: true, at: now, tag: 'fixed buyer' });
        }
      } else if (!docked) {
        g.cargoes.push({ id: g.ids = (g.ids || 0) + 1, state: 'dock', born: now, loadT: g.t });
        beep(880, 40, 'sine', 0.03);
      }
      g.nextSpawn = SPAWN_MS;
    }
    for (const c of g.cargoes) {
      if (c.state === 'dock' && now - c.born > DECIDE_MS) {
        // too slow: it does what most real US cargoes did that month
        const m = real[new Date(c.loadT).toISOString().slice(0, 7)];
        send(c, m && (m.flows.Asia || 0) > (m.flows.Europe || 0) ? 'Asia' : 'Europe', true);
      }
      if (c.state === 'sea') {
        c.k += dt / 1000 * DAYS_PER_SEC / c.laden;   // ships keep sailing after the last month
        if (c.k >= 1) arrive(c, now);
      }
    }
    g.cargoes = g.cargoes.filter(c => c.state !== 'done');
    if (g.t >= END) { g.endWait = (g.endWait || 0) + dt; if (!g.cargoes.length || g.endWait > 8000) finish(); }   // never hang at the end
  }

  function send(c, dest, slow) {
    const v = voyage(dest);
    Object.assign(c, { state: 'sea', dest, k: 0, laden: v.laden, cost: v.cost, slow, turned: false, est: value(dest, c.loadT, c.loadT, v.laden, v.cost) });
    if (slow) { g.slow++; beep(140, 200, 'sawtooth', 0.04); } else beep(600, 70);
  }

  // turn a ship round mid-voyage: sail back the way it came, then the other route
  function plan(c) {
    const other = c.dest === 'Europe' ? 'Asia' : 'Europe';
    const sailedDays = c.k * c.laden, back = c.k * ROUTE[c.dest].nm, v = voyage(other);
    const leftDays = (back + ROUTE[other].nm) / (P.kn * 24) + ROUTE[other].wait;
    const p = { from: c.dest, dest: other, k0: c.k, laden: sailedDays + leftDays, legDays: leftDays, k: sailedDays / (sailedDays + leftDays),
      cost: v.cost + P.charter * (sailedDays + back / (P.kn * 24)) + (c.contract ? CONTRACT_FEE : 0) };
    // what turning gains at today's prices
    p.gain = value(other, c.loadT, g.t, p.laden, p.cost) - value(c.dest, c.loadT, g.t, c.laden, c.cost);
    return p;
  }
  function turn(c) {
    if (!c || c.state !== 'sea' || c.turned) return;
    const p = plan(c);
    Object.assign(c, p, { turned: true, broke: !!c.contract });
    if (c.contract) { g.broken++; g.fees += CONTRACT_FEE; }
    const [x, y] = shipXY(c);
    g.pops.push({ x, y: y - 30, text: c.contract ? `CONTRACT BROKEN −$10m` : 'TURNED', good: true, neutral: true, at: performance.now(), tag: '' });
    beep(500, 80); beep(760, 100);
  }
  // ships heading to the market that pays less today; the target is the one worth most to turn
  function wrongWay() {
    const bn = betterNow(g.t);
    return g.cargoes.filter(c => c.state === 'sea' && !c.turned && c.dest !== bn && c.k < 0.85).map(c => ({ c, gain: plan(c).gain }));
  }
  function target() { const w = wrongWay().filter(o => o.gain > 0).sort((a, b) => b.gain - a.gain)[0]; return w ? w.c : null; }

  function arrive(c, now) {
    c.state = 'done';
    const p = value(c.dest, c.loadT, g.t, c.laden, c.cost);
    const inSync = !c.slow && c.dest === bestAtArrival(c);
    g.cash += p; g.n++;
    if (inSync) { g.inSync++; g.streak++; g.best = Math.max(g.best, g.streak); beep(660 + Math.min(g.streak, 10) * 50, 110); }
    else { g.streak = 0; beep(120, 240, 'square', 0.05); g.shake = now; }
    if (!c.slow && (!g.worst || p - c.est < g.worst.miss)) g.worst = { miss: p - c.est, dest: c.dest, est: c.est, got: p, when: c.loadT };
    const [x, y] = PT[c.dest];
    g.pops.push({ x, y: y - 26, text: money(p), good: inSync, at: now, tag: (inSync ? 'IN SYNC' : c.slow ? 'TOO SLOW' : 'OUT OF SYNC') + (c.contract && !c.broke ? ' · CONTRACT' : '') });
  }
  // at the moment it arrives, would the other market have paid more for this same cargo?
  function bestAtArrival(c) {
    const other = c.dest === 'Europe' ? 'Asia' : 'Europe';
    const unit = d => d === 'Europe' ? price('ttf', g.t) - P.regas - 0.46 : price('jkm', g.t) - 0.88;   // shipping per MMBtu, rough
    return unit(c.dest) >= unit(other) ? c.dest : other;
  }

  // real US cargoes: share that went to the better market in the months you played
  function realSync() {
    let w = 0, s = 0;
    for (const m of months.filter(m => m.month >= '2021-10' && m.month <= '2022-12')) {
      const t = Date.UTC(+m.month.slice(0, 4), +m.month.slice(5) - 1, 15), b = better(t);
      const e = m.flows.Europe || 0, a = m.flows.Asia || 0;
      if (e + a) { s += (b === 'Europe' ? e : a) / (e + a); w++; }
    }
    return w ? s / w : null;
  }

  function finish() {
    if (g.done) return;
    g.done = true;
    const mine = g.n ? g.inSync / g.n : 0, theirs = realSync();
    const grade = mine >= 0.85 ? 'Perfectly in sync' : mine >= 0.7 ? 'Sharp trader' : mine >= 0.55 ? 'Slightly out of sync' : 'Badly out of sync';
    const w = g.worst;
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">${grade}</p>
      <h2>You were in sync ${Math.round(mine * 100)}% of the time</h2>
      <div class="g-score">
        <div><b class="${mine >= (theirs || 0) ? 'good' : 'bad'}">${Math.round(mine * 100)}%</b><span>You: ${g.inSync} of ${g.n} cargoes paid more where you sent them. Best streak ${g.best}.</span></div>
        <div><b>${theirs == null ? '—' : Math.round(theirs * 100) + '%'}</b><span>Real US cargoes, same months (US government data)</span></div>
        <div><b class="good">${money(g.cash)}</b><span>Your profit${g.slow ? `, ${g.slow} too slow` : ''}. Contracts broken: ${g.broken}${g.broken ? ` (${money(-g.fees)} in fees)` : ''}.</span></div>
      </div>
      ${w && w.miss < -3e6 ? `<p class="g-res">Most out of sync: a cargo you sent to <b>${w.dest}</b> in ${fmt(w.when)} looked like ${money(w.est)} when it left and made ${money(w.got)} on arrival.</p>` : ''}
      <p class="g-res">${mine >= (theirs || 0) ? 'You beat the real market.' : 'The real market beat you.'} The market flipped <b>${g.flips} times</b> while ships were at sea. Real cargoes are slower still: most are tied to contracts, and decisions are a month old. Flexibility has a price: our tool shows how much each cargo is worth moving. <b>Our live map shows that gap for real ships today.</b></p>
      <p class="g-hint">"In sync" = the market you chose paid more on the day the ship arrived. Simplified economics from our model; monthly average prices. Contract share and the $10m break fee are illustrative. Estimates.</p>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Play again</button><button type="button" class="intro-btn alt" data-act="live">See today's ships</button></div>`;
    beep(mine >= (theirs || 0) ? 784 : 220, 500, 'triangle');
  }

  // ---------- drawing ----------
  function arcPt(a, b, k, lift = 120) {
    const mx = (a[0] + b[0]) / 2, my = Math.min(a[1], b[1]) - lift, u = 1 - k;
    return [u * u * a[0] + 2 * u * k * mx + k * k * b[0], u * u * a[1] + 2 * u * k * my + k * k * b[1]];
  }
  function shipXY(c) {
    if (c.state === 'dock') return [PT.us[0], PT.us[1] - 40];
    if (!c.turned) return arcPt(PT.us, PT[c.dest], c.k);
    // turned: back along the old arc to the US, then out on the new one
    const sailed = c.k0 * ROUTE[c.from].nm, total = sailed + ROUTE[c.dest].nm + 1e-9;
    const pos = c.k * c.laden;  // days since loading
    const turnDays = c.laden - c.legDays;
    if (pos < turnDays) return arcPt(PT.us, PT[c.from], c.k0);
    const nm = (pos - turnDays) / c.legDays * total;
    return nm < sailed ? arcPt(PT.us, PT[c.from], c.k0 * (1 - nm / sailed)) : arcPt(PT.us, PT[c.dest], (nm - sailed) / ROUTE[c.dest].nm);
  }

  function draw(now) {
    if (!g) return;
    const eu = css('--eu', '#4fc3f7'), as = css('--as', '#f0b247'), good = css('--agree', '#34c759'), bad = css('--disagree', '#ff3b30');
    ctx.save(); ctx.clearRect(0, 0, W, H);
    if (g.shake && now - g.shake < 250) ctx.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 6);

    // price chart: 4 months back, 2 ahead (the future is hidden: you don't know it yet)
    if (months.length) {
      const x0 = 40, x1 = W - 20, y0 = 20, y1 = CH - 20, back = 120 * DAY, ahead = 40 * DAY;
      const tx = t => x0 + (t - (g.t - back)) / (back + ahead) * (x1 - x0);
      let lo = 1e9, hi = -1e9;
      for (let t = g.t - back; t <= g.t; t += 4 * DAY) { lo = Math.min(lo, price('ttf', t), price('jkm', t)); hi = Math.max(hi, price('ttf', t), price('jkm', t)); }
      const pad = (hi - lo) * 0.15 + 1; lo -= pad; hi += pad;
      const ty = v => y1 - (v - lo) / (hi - lo) * (y1 - y0);
      ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      // keep the two price labels apart when the lines cross
      const ly = { ttf: ty(price('ttf', g.t)), jkm: ty(price('jkm', g.t)) };
      if (Math.abs(ly.ttf - ly.jkm) < 18) { const m = (ly.ttf + ly.jkm) / 2, up = ly.ttf <= ly.jkm ? 'ttf' : 'jkm'; ly[up] = m - 9; ly[up === 'ttf' ? 'jkm' : 'ttf'] = m + 9; }
      for (const [hub, c] of [['ttf', eu], ['jkm', as]]) {
        ctx.strokeStyle = c; ctx.lineWidth = 3; ctx.beginPath();
        for (let t = Math.max(Date.UTC(2021, 5, 1), g.t - back), i = 0; t <= g.t; t += 2 * DAY, i++) { const X = tx(t), Y = ty(price(hub, t)); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }
        ctx.stroke();
        ctx.fillStyle = c; ctx.font = '700 16px "IBM Plex Mono", monospace'; ctx.textAlign = 'left';
        ctx.fillText(`${hub === 'ttf' ? 'Europe' : 'Asia'} $${price(hub, g.t).toFixed(1)}`, tx(g.t) + 8, ly[hub] + 5);
      }
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(tx(g.t), y0); ctx.lineTo(tx(g.t), y1); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(232,238,242,.55)'; ctx.font = '600 11px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('NOW', tx(g.t), y1 + 13);
      ctx.textAlign = 'left'; ctx.fillText('Gas prices, $/MMBtu', x0, y0 - 6);
      ctx.textAlign = 'right'; ctx.fillText('the future: unknown', x1, y0 - 6);
      // flip flash
      if (g.flash && now - g.flash < 1200) {
        ctx.globalAlpha = 1 - (now - g.flash) / 1200; ctx.fillStyle = bad; ctx.font = '700 30px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`MARKET FLIPS: ${g.lastBest.toUpperCase()} NOW PAYS MORE`, W / 2, CH + 30); ctx.globalAlpha = 1;
      }
    }

    // ports and routes
    ctx.setLineDash([6, 8]); ctx.lineWidth = 2;
    for (const d of ['Europe', 'Asia']) {
      ctx.strokeStyle = d === 'Europe' ? 'rgba(79,195,247,.35)' : 'rgba(240,178,71,.35)'; ctx.beginPath();
      for (let i = 0; i <= 30; i++) { const p = arcPt(PT.us, PT[d], i / 30); i ? ctx.lineTo(...p) : ctx.moveTo(...p); }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const bn = g.lastBest || (months.length ? betterNow(g.t) : null);
    port(PT.us, '#c9a7ff', 'US GULF', false);
    port(PT.Europe, eu, 'EUROPE', false);
    port(PT.Asia, as, 'ASIA', false);

    // ships
    const wrong = new Map(g.done ? [] : wrongWay().map(o => [o.c, o.gain])), tgt = g.done ? null : target();
    for (const c of g.cargoes) {
      const [x, y] = shipXY(c);
      if (c.state === 'dock') {
        const left = 1 - (now - c.born) / DECIDE_MS;
        ctx.strokeStyle = left < 0.35 ? bad : '#fff'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(x, y, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left); ctx.stroke();
        ship(x, y, '#fff', 1.1 + 0.08 * Math.sin(now / 80));
        ctx.fillStyle = '#e8eef2'; ctx.font = '700 14px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('← WHERE TO? →', x, y - 32);
        continue;
      }
      const w = wrong.get(c);
      const col = c.slow ? '#8a9aa5' : c.dest === 'Europe' ? eu : as;
      if (w != null) {
        const isT = c === tgt;
        ctx.strokeStyle = bad; ctx.globalAlpha = 0.5 + 0.5 * Math.sin(now / 90); ctx.lineWidth = isT ? 4 : 2;
        ctx.beginPath(); ctx.arc(x, y, isT ? 22 : 17, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
        ctx.textAlign = 'center'; ctx.font = '700 12px "Barlow Condensed", sans-serif';
        ctx.fillStyle = w > 0 ? good : '#8a9aa5';
        ctx.fillText(`${isT ? 'SPACE: ' : ''}TURN ${money(w)}`, x, y - (isT ? 28 : 22));
      }
      ship(x, y, col, 1);
      if (c.contract && !c.broke) lock(x, y + 14);
    }

    // money pops
    g.pops = g.pops.filter(p => now - p.at < 1500);
    for (const p of g.pops) {
      const a = 1 - (now - p.at) / 1500;
      ctx.globalAlpha = a; ctx.textAlign = 'center';
      ctx.fillStyle = p.neutral ? '#e8eef2' : p.good ? good : bad; ctx.font = p.neutral ? '700 16px "Barlow Condensed", sans-serif' : '700 24px "Barlow Condensed", sans-serif'; ctx.fillText(p.text, p.x, p.y - (1 - a) * 44);
      ctx.font = '700 12px "Barlow Condensed", sans-serif'; ctx.fillText(p.tag, p.x, p.y + 14 - (1 - a) * 44); ctx.globalAlpha = 1;
    }
    // news banner
    if (g.banner && now - g.banner.at < 2600) {
      ctx.globalAlpha = Math.min(1, (2600 - (now - g.banner.at)) / 400);
      ctx.fillStyle = 'rgba(255,59,48,.94)'; rr(W / 2 - 250, H - 46, 500, 34, 8); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '700 17px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`BREAKING · ${g.banner.text.toUpperCase()}`, W / 2, H - 23); ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
  function port([x, y], c, name, best) {
    if (best) { ctx.fillStyle = c; ctx.globalAlpha = 0.18; ctx.beginPath(); ctx.arc(x, y, 34, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1; }
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill();
    ctx.font = '700 16px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(name, x, y + 36);
    if (best) { ctx.font = '700 12px "Barlow Condensed", sans-serif'; ctx.fillText('PAYS MORE NOW', x, y + 52); }
  }
  function ship(x, y, c, s) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.fillStyle = c;
    ctx.beginPath(); ctx.moveTo(-13, -4); ctx.lineTo(11, -4); ctx.lineTo(15, 0); ctx.lineTo(11, 5); ctx.lineTo(-13, 5); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.35)'; [-6, 1, 8].forEach(dx => { ctx.beginPath(); ctx.arc(dx, -4, 3, Math.PI, 0); ctx.fill(); });
    ctx.restore();
  }
  function lock(x, y) {
    ctx.save(); ctx.translate(x, y); ctx.fillStyle = '#e8eef2'; ctx.strokeStyle = '#e8eef2'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(0, -2, 3, Math.PI, 0); ctx.stroke(); ctx.fillRect(-4.5, -2, 9, 7); ctx.restore();
  }
  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  function hud() {
    if (!g) return;
    el.querySelector('.s-date').textContent = months.length ? fmt(g.t) : '';
    const pct = g.n ? g.inSync / g.n : 0;
    el.querySelector('.s-bar i').style.width = `${Math.round(pct * 100)}%`;
    el.querySelector('.s-bar i').className = pct >= 0.7 ? 'good' : pct >= 0.5 ? 'mid' : 'bad';
    el.querySelector('.s-meter b').textContent = g.n ? `${Math.round(pct * 100)}%` : '—';
    const c = el.querySelector('.s-cash b'); c.textContent = money(g.cash); c.classList.toggle('neg', g.cash < 0);
    el.querySelector('.s-streak').innerHTML = g.streak >= 3 ? `<b>${g.streak}</b> in sync in a row` : '';
  }

  // ---------- input ----------
  function steer(dest) { if (!g || g.done) return; const c = g.cargoes.find(c => c.state === 'dock'); if (c) send(c, dest, false); }
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) {
      if (b.classList.contains('intro-x')) return close();
      if (b.classList.contains('g-mute')) { muted = !muted; b.classList.toggle('off', muted); return; }
      if (b.dataset.go) return steer(b.dataset.go);
      if (b.dataset.turn) return g && !g.done && turn(target());
      if (b.dataset.act === 'start') return start();
      if (b.dataset.act === 'live') { close(); document.querySelector('.modetoggle button[data-mode="live"]').click(); }
      return;
    }
    if (e.target === cv && g && !g.done) {
      const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width, y = (e.clientY - r.top) * H / r.height;
      const hit = g.cargoes.filter(c => c.state === 'sea').map(c => ({ c, d: Math.hypot(shipXY(c)[0] - x, shipXY(c)[1] - y) })).sort((a, b) => a.d - b.d)[0];
      if (hit && hit.d < 50) return turn(hit.c);
      if (y > CH) steer(x < W / 2 ? 'Asia' : 'Europe');
    }
  });
  document.addEventListener('keydown', e => {
    if (el.hidden) return;
    if (e.key === 'Escape') return close();
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) { e.preventDefault(); steer('Asia'); }
    if (['ArrowRight', 'd', 'D'].includes(e.key)) { e.preventDefault(); steer('Europe'); }
    if ([' ', 'ArrowUp', 'w', 'W'].includes(e.key)) { e.preventDefault(); if (g && !g.done) turn(target()); }
  });

  // "Play" in the top bar, and on the intro card
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'aboutbtn playbtn'; btn.textContent = 'Play';
  btn.title = 'Out of Sync: a 60-second game on real 2021-22 prices';
  btn.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  toggle.parentNode.insertBefore(btn, toggle);
  const go = document.querySelector('.intro .intro-go');
  if (go) {
    const b2 = document.createElement('button');
    b2.type = 'button'; b2.className = 'intro-btn alt'; b2.textContent = 'Play: Out of Sync';
    b2.addEventListener('click', () => { document.querySelector('.intro').hidden = true; open(); });
    go.appendChild(b2);
  }
  window.Game = { open, _state: () => g, _turn: c => turn(c), _target: () => g && target() };
})();

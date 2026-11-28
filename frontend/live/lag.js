/* "Lag": a 45-second one-button runner on real 2021-22 prices. TEST VERSION.
   Your tanker races along two lanes: Europe (top) and Asia (bottom). The lane that pays more for
   a US cargo glows with gold, more gold the bigger the real price gap. The twist: your steering
   reacts late, like real cargoes that follow prices about a month behind. Grab the "our tool"
   power-up and the delay disappears for 5 seconds. Chains are contracts that lock you to a lane
   (Space breaks one for an illustrative $10m). A ghost ship follows what real US cargoes did.

   Gold per cargo = the Europe-Asia gap in $/MMBtu x 3.6m MMBtu, with rough shipping per MMBtu
   (Europe 0.46 + regas 0.58, Asia 0.88). Monthly average prices, interpolated by day. Estimates.
   Self-contained (its own CSS): remove this file's <script> tag in index.html to take it out. */
(() => {
  const START = Date.UTC(2021, 5, 1), END = Date.UTC(2022, 11, 31), DAY = 864e5;
  const ROUND_MS = 45000, RATE = (END - START) / ROUND_MS;   // game ms per real ms
  const W = 1000, H = 520, TOP = 86, SHIPX = 230, SP = 380;   // canvas, chart strip, ship x, scroll px/s
  const LANE_Y = [205, 405], LANE_H = 160;                     // 0 = Europe, 1 = Asia
  const NAMES = ['Europe', 'Asia'];
  const LAG_MS = 900, TOOL_MS = 5000, LOCK_MS = 3500, FEE = 10e6, CARGO = 3.6e6;
  const COIN_MS = 130, COINS_PER_CARGO = 9;
  const EVENTS = [
    { at: Date.UTC(2021, 11, 21), text: 'European gas hits a record high' },
    { at: Date.UTC(2022, 1, 24), text: 'Russia invades Ukraine' },
    { at: Date.UTC(2022, 5, 8), text: 'Fire shuts Freeport LNG in Texas', fog: true },
  ];

  // ---------- styles (kept here so deleting the script tag removes everything) ----------
  const st = document.createElement('style');
  st.textContent = `
    .lag .lag-card { width: min(1000px, 100%); }
    .lag .l-hud { display: flex; align-items: center; gap: 22px; margin: 0 90px 8px 0; flex-wrap: wrap; }
    .lag .l-hud > div span { display: block; font-size: 12px; color: var(--muted); }
    .lag .l-hud b { font: 700 24px/1 var(--f-display); }
    .lag .l-date { font: 700 26px/1 var(--f-display); min-width: 110px; }
    .lag .l-you b { color: var(--agree); } .lag .l-ghost b { color: #b9c4cc; }
    .lag .l-lag { margin-left: auto; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); font: 700 14px/1 var(--f-display); letter-spacing: .04em; color: var(--muted); }
    .lag .l-lag.on { color: #06121a; background: #5ee7ff; border-color: #5ee7ff; box-shadow: 0 0 18px rgba(94,231,255,.6); }
    .lag .l-lag.lock { color: #fff; background: var(--disagree); border-color: var(--disagree); }
    .lag .l-stage { position: relative; }
    .lag .l-stage canvas { display: block; width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--line); background: #0a1821; touch-action: none; }
    .lag .intro-x { top: 10px; right: 12px; width: 34px; height: 34px; font-size: 26px; color: var(--ink); background: var(--panel-2); border: 1px solid var(--line); border-radius: 50%; z-index: 3; }
    .lag .g-mute { right: 56px; top: 16px; }
    .lag .l-controls { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 12px; }
    .lag .l-controls .intro-btn { min-width: 150px; }
    .lag .l-eu { background: var(--eu); color: #06121a; } .lag .l-as { background: var(--as); color: #06121a; }
    .lag .g-score { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 14px; }
    .lag .good { color: var(--agree); } .lag .bad { color: var(--disagree); } .lag .cy { color: #5ee7ff; }
    @media (max-width: 700px) { .lag .g-score { grid-template-columns: 1fr; } .lag .l-controls .intro-btn { min-width: 0; flex: 1; } }
  `;
  document.head.appendChild(st);

  // ---------- prices ----------
  let months = [], real = {};
  function price(hub, t) {
    const d = new Date(t), idx = (d.getUTCFullYear() - 2021) * 12 + d.getUTCMonth() - 5 + (d.getUTCDate() - 15) / 30;
    const i = Math.max(0, Math.min(months.length - 1, Math.floor(idx))), j = Math.min(months.length - 1, i + 1), f = Math.max(0, Math.min(1, idx - i));
    return months[i][hub] * (1 - f) + months[j][hub] * f;
  }
  const unitEU = t => price('ttf', t) - 0.58 - 0.46, unitAS = t => price('jkm', t) - 0.88;
  const bestLane = t => unitEU(t) >= unitAS(t) ? 0 : 1;
  const gapUsd = t => Math.abs(unitEU(t) - unitAS(t)) * CARGO;     // per cargo
  // share of real US cargoes (Europe + Asia) that went to a lane that month
  function realShare(t, lane) {
    const m = real[new Date(t).toISOString().slice(0, 7)], e = m ? m.flows.Europe || 0 : 1, a = m ? m.flows.Asia || 0 : 1;
    return (lane ? a : e) / (e + a || 1);
  }
  const realLane = t => realShare(t, 1) > 0.5 ? 1 : 0;
  const money = v => { const a = Math.abs(v); const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}bn` : a >= 1e6 ? `$${Math.round(a / 1e6)}m` : `$${Math.round(a / 1e3)}k`; return (v < 0 ? '−' : '') + s; };
  const fmt = t => new Date(t).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;

  // ---------- sound ----------
  let audio = null, muted = false;
  function beep(f, ms, type = 'sine', vol = 0.05) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), gn = audio.createGain();
      o.type = type; o.frequency.value = f; gn.gain.value = vol; o.connect(gn); gn.connect(audio.destination);
      gn.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000); o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch { }
  }

  // ---------- DOM ----------
  const el = document.createElement('div');
  el.className = 'intro game lag';
  el.hidden = true;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Lag game');
  el.innerHTML = `
    <div class="intro-card game-card lag-card">
      <button type="button" class="intro-x" aria-label="Close">×</button>
      <button type="button" class="g-mute" title="Sound on/off">♪</button>
      <div class="l-hud">
        <div class="l-date"></div>
        <div class="l-you"><span>You</span><b></b></div>
        <div class="l-ghost"><span>Real cargoes (ghost)</span><b></b></div>
        <div class="l-lag"></div>
      </div>
      <div class="l-stage"><canvas width="${W}" height="${H}"></canvas><div class="g-over"></div></div>
      <div class="l-controls">
        <button type="button" class="intro-btn l-eu" data-lane="0">▲ Europe</button>
        <button type="button" class="intro-btn alt" data-break="1">Break contract <small>Space</small></button>
        <button type="button" class="intro-btn l-as" data-lane="1">▼ Asia</button>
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

  function fresh() {
    return { t: START, ms: 0, lane: 0, y: LANE_Y[0], pend: null, objs: [], pops: [], you: 0, ghost: 0, perfect: 0, toolGold: 0, toolMs: 0,
      toolUntil: 0, lockUntil: 0, lockLane: 0, broken: 0, nextCoin: 0, nextTool: 6000, nextChain: 4000, ev: 0, banner: null, fogUntil: 0, shake: 0, done: false };
  }
  function title() {
    cancelAnimationFrame(raf);
    g = fresh(); draw(performance.now()); hud(performance.now());
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">45 seconds · real 2021-22 prices · test version</p>
      <h2>Lag</h2>
      <ul class="d-rules">
        <li>Stay in the <b style="color:#ffd34d">gold</b> lane: the market that pays more for a US cargo. <b>▲ Europe</b> or <b>▼ Asia</b>.</li>
        <li>Your steering <b>reacts late</b>, like real cargoes that follow prices about a month behind.</li>
        <li>Grab <b class="cy">◆ our tool</b> and the delay disappears for 5 seconds.</li>
        <li>Chains are <b>contracts</b>: they lock you to a lane. <b>Space</b> breaks one for $10m.</li>
        <li>Beat the ghost: real US cargoes, split the way they really sailed each month.</li>
      </ul>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Start</button></div>`;
  }
  function start() {
    g = fresh(); over.className = 'g-over'; over.innerHTML = '';
    g.t0 = performance.now() + 2000; last = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  }
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!g) return;
    if (now < g.t0) {
      const n = Math.ceil((g.t0 - now) / 670);
      if (g.cd !== n) { g.cd = n; beep(n === 1 ? 990 : 520, 90); over.className = 'g-over show count'; over.innerHTML = `<div class="g-count">${n}</div>`; }
      draw(now); hud(now); last = now; return;
    }
    if (over.classList.contains('count')) { over.className = 'g-over'; over.innerHTML = ''; }
    const dt = Math.min(60, now - last); last = now;
    if (!g.done) tick(now, dt);
    draw(now); hud(now);
  }

  // time at screen x (things to the right are in the future)
  const tAt = x => g.t + (x - SHIPX) / SP * 1000 * RATE;

  function tick(now, dt) {
    const slow = now < g.fogUntil ? 0.55 : 1;
    const step = dt * slow;
    g.ms += step; g.t = Math.min(END, START + g.ms * RATE);
    if (now < g.toolUntil) g.toolMs += dt;
    while (g.ev < EVENTS.length && g.t >= EVENTS[g.ev].at) {
      const e = EVENTS[g.ev++]; g.banner = { text: e.text, at: now }; beep(330, 220, 'triangle');
      if (e.fog) g.fogUntil = now + 3000;
    }
    // spawn: gold in the lane that pays more, red buoys in the other when the gap is wide
    g.nextCoin -= step;
    if (g.nextCoin <= 0 && g.t < END - 10 * DAY) {
      g.nextCoin = COIN_MS;
      const x = W + 20, t = tAt(x), lane = bestLane(t), v = gapUsd(t) / COINS_PER_CARGO, k = Math.min(1, gapUsd(t) / (8 * CARGO));
      g.objs.push({ kind: 'coin', x, lane, v, k, t });
      if (k > 0.25 && Math.random() < 0.22) g.objs.push({ kind: 'buoy', x: x + 30, lane: 1 - lane, v: v * 2, t });
    }
    g.nextTool -= step;
    if (g.nextTool <= 0 && g.t < END - 30 * DAY) { g.nextTool = 8000 + Math.random() * 3000; g.objs.push({ kind: 'tool', x: W + 20, lane: Math.random() < 0.5 ? 0 : 1 }); }
    g.nextChain -= step;
    if (g.nextChain <= 0 && g.t < END - 30 * DAY) { g.nextChain = 6000 + Math.random() * 3000; g.objs.push({ kind: 'chain', x: W + 20, lane: g.lane }); }

    // steering: a press takes effect late, unless the tool is on
    if (g.pend && now >= g.pend.at) { if (now >= g.lockUntil) g.lane = g.pend.lane; g.pend = null; }
    if (now < g.lockUntil) g.lane = g.lockLane;
    g.y += (LANE_Y[g.lane] - g.y) * Math.min(1, dt / 90);
    const myLane = Math.abs(g.y - LANE_Y[0]) < Math.abs(g.y - LANE_Y[1]) ? 0 : 1, close = Math.abs(g.y - LANE_Y[myLane]) < 55;

    for (const o of g.objs) {
      const px = o.x;
      o.x -= SP * step / 1000;
      if (o.hit || !(px >= SHIPX && o.x < SHIPX)) continue;   // crossing the ship's x this frame
      if (o.kind === 'coin') {
        g.perfect += o.v;
        g.ghost += o.v * realShare(o.t, o.lane);   // the real fleet, split the way it really was
        if (close && o.lane === myLane) {
          o.hit = true; g.you += o.v; if (now < g.toolUntil) g.toolGold += o.v;
          if (Math.random() < 0.35) beep(880 + o.k * 500, 40, 'sine', 0.03);
          if (Math.random() < 0.18) g.pops.push({ x: SHIPX + 10, y: g.y - 30, text: '+' + money(o.v * COINS_PER_CARGO / 3), good: true, at: now });
        }
      } else if (o.kind === 'buoy') {
        g.ghost -= o.v * realShare(o.t, o.lane);
        if (close && o.lane === myLane) { o.hit = true; g.you -= o.v; g.shake = now; beep(120, 200, 'square', 0.05); g.pops.push({ x: SHIPX, y: g.y - 30, text: '−' + money(o.v), good: false, at: now }); }
      } else if (o.kind === 'tool') {
        if (close && o.lane === myLane) { o.hit = true; g.toolUntil = now + TOOL_MS; g.pend = null; beep(660, 90); beep(990, 140); g.pops.push({ x: SHIPX, y: g.y - 40, text: 'OUR TOOL: NO LAG', tool: true, at: now }); }
      } else if (o.kind === 'chain') {
        if (close && o.lane === myLane) { o.hit = true; g.lockUntil = now + LOCK_MS; g.lockLane = myLane; g.pend = null; beep(200, 220, 'sawtooth', 0.04); g.pops.push({ x: SHIPX, y: g.y - 40, text: `CONTRACT: LOCKED TO ${NAMES[myLane].toUpperCase()}`, at: now }); }
      }
    }
    g.objs = g.objs.filter(o => o.x > -40 && !(o.hit && o.kind !== 'coin'));
    g.objs = g.objs.filter(o => !(o.hit && o.kind === 'coin'));
    if (g.t >= END && !g.objs.some(o => o.kind === 'coin' && o.x > SHIPX)) finish();
  }

  function steer(lane) {
    if (!g || g.done || performance.now() < g.t0) return;
    const now = performance.now();
    if (now < g.lockUntil) { beep(140, 80, 'square', 0.03); return; }
    const delay = now < g.toolUntil ? 0 : LAG_MS;
    g.pend = { lane, at: now + delay, from: now };
    if (!delay) { g.lane = lane; g.pend = null; }
    beep(lane ? 420 : 620, 50);
  }
  function breakContract() {
    if (!g || g.done || performance.now() >= g.lockUntil) return;
    g.lockUntil = 0; g.you -= FEE; g.broken++;
    g.pops.push({ x: SHIPX, y: g.y - 40, text: 'CONTRACT BROKEN −$10m', good: false, at: performance.now() });
    beep(500, 80); beep(760, 100);
  }

  function finish() {
    if (g.done) return;
    g.done = true;
    const won = g.you >= g.ghost, share = g.perfect ? g.you / g.perfect : 0, gshare = g.perfect ? g.ghost / g.perfect : 0;
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">${won ? 'You beat the real cargoes' : 'The real cargoes beat you'}</p>
      <h2>You caught ${Math.round(share * 100)}% of the gold</h2>
      <div class="g-score">
        <div><b class="${won ? 'good' : 'bad'}">${money(g.you)}</b><span>You${g.broken ? `, after ${g.broken} broken contract${g.broken > 1 ? 's' : ''} (${money(g.broken * FEE)})` : ''}</span></div>
        <div><b>${money(g.ghost)}</b><span>Real US cargoes (${Math.round(gshare * 100)}% of the gold), same months</span></div>
        <div><b class="cy">${money(g.toolGold)}</b><span>Caught in ${Math.round(g.toolMs / 1000)}s with our tool on (no lag)</span></div>
      </div>
      <p class="g-res">The delay you felt is the gap between prices and ships: real cargoes follow the price signal about a month late, so they keep sailing into the lane that <i>was</i> best. <b>Our tool removes the lag: it shows, ship by ship, where the money is now.</b></p>
      <p class="g-hint">Gold = the Europe-Asia price gap per cargo from real monthly prices, with rough shipping costs. Ghost = real US cargoes, split between Europe and Asia as they really were each month (US government data); it sits in the lane most of them took. Contract fee illustrative. Estimates.</p>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Play again</button><button type="button" class="intro-btn alt" data-act="live">See today's ships</button></div>`;
    beep(won ? 784 : 220, 500, 'triangle');
  }

  // ---------- drawing ----------
  function draw(now) {
    const eu = css('--eu', '#4fc3f7'), as = css('--as', '#f0b247'), gold = '#ffd34d', bad = css('--disagree', '#ff5a5f');
    ctx.save();
    if (g && g.shake && now - g.shake < 220) ctx.translate((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
    ctx.fillStyle = '#0a1821'; ctx.fillRect(-10, -10, W + 20, H + 20);
    if (!g || !months.length) { ctx.restore(); return; }

    // price strip (past only) across the top
    const x0 = 70, x1 = W - 20, y0 = 14, y1 = TOP - 14, span = END - START;
    let lo = 1e9, hi = -1e9;
    for (const m of months) { lo = Math.min(lo, m.ttf, m.jkm); hi = Math.max(hi, m.ttf, m.jkm); }
    const tx = t => x0 + (t - START) / span * (x1 - x0), ty = v => y1 - (v - lo) / (hi - lo) * (y1 - y0);
    ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    for (const [hub, c] of [['ttf', eu], ['jkm', as]]) {
      ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.beginPath();
      for (let t = START, i = 0; t <= g.t; t += 3 * DAY, i++) i ? ctx.lineTo(tx(t), ty(price(hub, t))) : ctx.moveTo(tx(t), ty(price(hub, t)));
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(232,238,242,.6)'; ctx.font = '600 11px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('Gas price', 12, y0 + 10);
    ctx.fillStyle = eu; ctx.fillText(`EU $${price('ttf', g.t).toFixed(0)}`, 12, y0 + 26);
    ctx.fillStyle = as; ctx.fillText(`AS $${price('jkm', g.t).toFixed(0)}`, 12, y0 + 42);

    // lanes, tinted gold where that market pays more (ahead = the future rushing at you)
    for (let l = 0; l < 2; l++) {
      ctx.fillStyle = l ? 'rgba(240,178,71,.05)' : 'rgba(79,195,247,.05)';
      ctx.fillRect(0, LANE_Y[l] - LANE_H / 2, W, LANE_H);
    }
    for (let x = 0; x < W; x += 8) {
      const t = tAt(x); if (t < START) continue;
      const l = bestLane(t), k = Math.min(1, gapUsd(t) / (8 * CARGO));
      ctx.fillStyle = `rgba(255,211,77,${0.05 + 0.22 * k})`; ctx.fillRect(x, LANE_Y[l] - LANE_H / 2, 8, LANE_H);
    }
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.setLineDash([14, 14]); ctx.lineDashOffset = (g.ms * SP / 1000) % 28;
    ctx.beginPath(); ctx.moveTo(0, (LANE_Y[0] + LANE_Y[1]) / 2); ctx.lineTo(W, (LANE_Y[0] + LANE_Y[1]) / 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = '700 15px "Barlow Condensed", sans-serif'; ctx.textAlign = 'left';
    ctx.fillStyle = eu; ctx.fillText('▲ EUROPE', 12, LANE_Y[0] - LANE_H / 2 + 20);
    ctx.fillStyle = as; ctx.fillText('▼ ASIA', 12, LANE_Y[1] + LANE_H / 2 - 10);

    // objects
    for (const o of g.objs) {
      const y = LANE_Y[o.lane];
      if (o.kind === 'coin') {
        const r = 4 + 6 * o.k;
        ctx.fillStyle = gold; ctx.globalAlpha = 0.5 + 0.5 * o.k; ctx.beginPath(); ctx.arc(o.x, y + Math.sin((o.x + o.t / DAY) / 30) * 18, r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
      } else if (o.kind === 'buoy') {
        ctx.fillStyle = bad; ctx.beginPath(); ctx.moveTo(o.x, y - 14); ctx.lineTo(o.x + 12, y + 10); ctx.lineTo(o.x - 12, y + 10); ctx.closePath(); ctx.fill();
      } else if (o.kind === 'tool') {
        ctx.save(); ctx.translate(o.x, y); ctx.rotate(now / 300); ctx.fillStyle = '#5ee7ff'; ctx.shadowColor = '#5ee7ff'; ctx.shadowBlur = 18;
        ctx.fillRect(-11, -11, 22, 22); ctx.restore();
        ctx.fillStyle = '#5ee7ff'; ctx.font = '700 12px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('OUR TOOL', o.x, y - 22);
      } else if (o.kind === 'chain') {
        ctx.strokeStyle = '#c9d3da'; ctx.lineWidth = 4;
        for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.ellipse(o.x, y + i * 22, 9, 13, 0, 0, Math.PI * 2); ctx.stroke(); }
        ctx.fillStyle = '#c9d3da'; ctx.font = '700 12px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('CONTRACT', o.x, y - 64);
      }
    }

    // ghost: real US cargoes this month
    const gl = realLane(g.t);
    ctx.globalAlpha = 0.35; ship(SHIPX - 70, LANE_Y[gl], '#dfe6ea', 1); ctx.globalAlpha = 0.6;
    ctx.fillStyle = '#dfe6ea'; ctx.font = '600 11px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(`real cargoes ${Math.round(realShare(g.t, gl) * 100)}%`, SHIPX - 70, LANE_Y[gl] + 28); ctx.globalAlpha = 1;

    // pending press: where you asked to go, filling up until the ship reacts
    if (g.pend) {
      const k = Math.min(1, (now - g.pend.from) / (g.pend.at - g.pend.from || 1)), yy = LANE_Y[g.pend.lane];
      ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.setLineDash([4, 4]); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(SHIPX, yy, 26, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(SHIPX, yy, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = '700 13px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('REACTING…', SHIPX, yy - 34);
    }
    // your ship
    const toolOn = now < g.toolUntil, locked = now < g.lockUntil;
    if (toolOn) { ctx.shadowColor = '#5ee7ff'; ctx.shadowBlur = 24; }
    ship(SHIPX, g.y, toolOn ? '#5ee7ff' : '#ffffff', 1.5);
    ctx.shadowBlur = 0;
    if (locked) { ctx.strokeStyle = '#c9d3da'; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(SHIPX, g.y, 34, 20, 0, 0, Math.PI * 2); ctx.stroke(); }

    // fog (Freeport fire)
    if (now < g.fogUntil) { ctx.fillStyle = `rgba(150,160,170,${0.25 * Math.min(1, (g.fogUntil - now) / 600)})`; ctx.fillRect(0, TOP, W, H - TOP); }

    // pops
    g.pops = g.pops.filter(p => now - p.at < 1100);
    for (const p of g.pops) {
      const a = 1 - (now - p.at) / 1100;
      ctx.globalAlpha = a; ctx.textAlign = 'center';
      ctx.fillStyle = p.tool ? '#5ee7ff' : p.good ? css('--agree', '#39ff88') : p.good === false ? bad : '#e8eef2';
      ctx.font = `700 ${p.good == null ? 18 : 20}px "Barlow Condensed", sans-serif`; ctx.fillText(p.text, p.x + 60, p.y - (1 - a) * 30); ctx.globalAlpha = 1;
    }
    // banner
    if (g.banner && now - g.banner.at < 2600) {
      const a = Math.min(1, (2600 - (now - g.banner.at)) / 400);
      ctx.globalAlpha = a; ctx.fillStyle = 'rgba(180,30,40,.92)'; ctx.fillRect(W / 2 - 260, H - 46, 520, 34);
      ctx.fillStyle = '#fff'; ctx.font = '700 17px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`BREAKING · ${g.banner.text.toUpperCase()}`, W / 2, H - 23); ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
  function ship(x, y, c, s) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s); ctx.fillStyle = c;
    ctx.beginPath(); ctx.moveTo(-15, -5); ctx.lineTo(12, -5); ctx.lineTo(18, 0); ctx.lineTo(12, 6); ctx.lineTo(-15, 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.35)'; [-7, 1, 9].forEach(dx => { ctx.beginPath(); ctx.arc(dx, -5, 3.4, Math.PI, 0); ctx.fill(); });
    ctx.restore();
  }
  function hud(now) {
    if (!g) return;
    el.querySelector('.l-date').textContent = months.length ? fmt(g.t) : '';
    el.querySelector('.l-you b').textContent = money(g.you);
    el.querySelector('.l-ghost b').textContent = money(g.ghost);
    const lg = el.querySelector('.l-lag'), toolOn = now < g.toolUntil, locked = now < g.lockUntil;
    lg.className = 'l-lag' + (toolOn ? ' on' : locked ? ' lock' : '');
    lg.textContent = toolOn ? `OUR TOOL · NO LAG ${Math.ceil((g.toolUntil - now) / 1000)}s` : locked ? 'CONTRACT · SPACE TO BREAK ($10m)' : 'LAG ON · reacting late';
  }

  // ---------- input ----------
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) {
      if (b.classList.contains('intro-x')) return close();
      if (b.classList.contains('g-mute')) { muted = !muted; b.classList.toggle('off', muted); return; }
      if (b.dataset.lane) return steer(+b.dataset.lane);
      if (b.dataset.break) return breakContract();
      if (b.dataset.act === 'start') return start();
      if (b.dataset.act === 'live') { close(); const m = document.querySelector('.modetoggle button[data-mode="live"]'); if (m) m.click(); }
      return;
    }
    if (e.target === cv && g && !g.done) {
      const r = cv.getBoundingClientRect(), y = (e.clientY - r.top) * H / r.height;
      if (y > TOP) steer(y < (LANE_Y[0] + LANE_Y[1]) / 2 ? 0 : 1);
    }
  });
  document.addEventListener('keydown', e => {
    if (el.hidden) return;
    if (e.key === 'Escape') return close();
    if (['ArrowUp', 'w', 'W'].includes(e.key)) { e.preventDefault(); steer(0); }
    if (['ArrowDown', 's', 'S'].includes(e.key)) { e.preventDefault(); steer(1); }
    if (e.key === ' ') { e.preventDefault(); breakContract(); }
  });

  // "Lag (test)" button in the top bar
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'aboutbtn lagbtn'; btn.textContent = 'Lag (test)';
  btn.title = 'Lag: a 45-second runner on real 2021-22 prices (test version)';
  btn.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  if (toggle) toggle.parentNode.insertBefore(btn, toggle);
  window.LagGame = { open, _state: () => g, _steer: steer };
})();

/* "Beat the market": a one-minute arcade game on real 2021-22 data.
   Months tick by. Each month two US cargoes leave the Gulf, and you have about two seconds to
   steer each one to Europe or Asia (arrow keys, A/D, buttons, or click a side). The meter shows
   which market paid more after shipping that month (our model, with that month's actual average
   prices). Miss the window and the cargo does what real US cargoes mostly did. At the end your
   money is compared with what the real market made on the same months.
   Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const CARGO = 3.6e6;                 // MMBtu in a standard ~174,000 m3 cargo
  const MONTH_MS = 3400, DECIDE_MS = 2300, SAIL_MS = 1500;
  const FIRST = '2021-06', LAST = '2022-12';
  const EVENTS = {
    '2021-12': "Russian troops mass on Ukraine's border",
    '2022-02': 'Russia invades Ukraine',
    '2022-06': 'Fire shuts Freeport LNG in Texas',
    '2022-08': 'Europe races to fill storage for winter',
  };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const label = m => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const money = v => { const a = Math.abs(v); const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}bn` : `$${Math.round(a / 1e6)}m`; return (v < 0 ? '−' : '') + s; };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  const el = document.createElement('div');
  el.className = 'intro game';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Beat the market');
  el.innerHTML = `
    <div class="intro-card game-card">
      <button type="button" class="intro-x" aria-label="Close">×</button>
      <div class="g-hud" hidden>
        <div class="g-month"></div>
        <div class="g-banks"><div><span>You</span><b class="g-you">$0m</b></div><div><span>Real US cargoes</span><b class="g-real">$0m</b></div></div>
        <div class="g-streak"></div>
      </div>
      <div class="g-stage">
        <canvas width="900" height="400"></canvas>
        <div class="g-over"></div>
      </div>
      <div class="g-controls" hidden>
        <button type="button" class="intro-btn g-as" data-go="Asia">◀ Asia</button>
        <span class="g-keys">← → keys work too</span>
        <button type="button" class="intro-btn g-eu" data-go="Europe">Europe ▶</button>
      </div>
      <button type="button" class="g-mute" title="Sound on/off">♪</button>
    </div>`;
  document.body.appendChild(el);
  const cv = el.querySelector('canvas'), ctx = cv.getContext('2d');
  const over = el.querySelector('.g-over'), hud = el.querySelector('.g-hud'), controls = el.querySelector('.g-controls');

  // ---------- sound (tiny beeps, off with the ♪ button) ----------
  let audio = null, muted = false;
  function beep(freq, ms, type = 'sine', vol = 0.08) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = type; o.frequency.value = freq; g.gain.value = vol;
      o.connect(g); g.connect(audio.destination);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000);
      o.start(); o.stop(audio.currentTime + ms / 1000);
    } catch { }
  }
  el.querySelector('.g-mute').addEventListener('click', e => { muted = !muted; e.target.classList.toggle('off', muted); });

  // ---------- layout (a schematic world: Asia west across the Pacific, Europe east) ----------
  const W = cv.width, H = cv.height;
  const PORT = { us: [W * 0.42, H * 0.62], Asia: [W * 0.08, H * 0.42], Europe: [W * 0.9, H * 0.36] };

  let months = [], data = {}, st = null, raf = 0;

  async function open() {
    el.hidden = false;
    if (!months.length) {
      over.innerHTML = '<p class="g-load">Loading 2021-22…</p>';
      try {
        const e = await API.event('2022');
        e.months.forEach(m => { data[m.month] = m; });
        months = e.months.map(m => m.month).filter(m => m >= FIRST && m <= LAST);
      } catch (err) { over.innerHTML = `<p class="g-load">Couldn't load the history (${err.message}).</p>`; return; }
    }
    title();
  }
  function close() { el.hidden = true; cancelAnimationFrame(raf); st = null; }

  function title() {
    cancelAnimationFrame(raf); st = null;
    hud.hidden = true; controls.hidden = true;
    drawScene(0, null);
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">Game · 1 minute</p>
      <h2>Beat the market</h2>
      <p class="g-lead">It's 2021. You run a US LNG export desk. Cargoes leave Texas every couple of seconds:
        steer each one to <b class="as">◀ Asia</b> or <b class="eu">Europe ▶</b>. The meter shows which pays more after shipping.
        Be quick: miss it and the cargo does what real ships did.</p>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="start">Start</button></div>`;
  }

  function start() {
    over.className = 'g-over';
    over.innerHTML = '';
    hud.hidden = false; controls.hidden = false;
    st = { t0: performance.now() + 2400, cargoes: [], pops: [], you: 0, real: 0, streak: 0, best: 0, right: 0, n: 0, missed: 0, shake: 0, banner: null, done: false, countdown: 3 };
    // two cargoes a month, at 25% and 65% of the month
    months.forEach((m, i) => [0.25, 0.65].forEach(f => st.cargoes.push({ month: m, born: i * MONTH_MS + f * MONTH_MS, state: 'queued' })));
    loop();
  }

  function steer(dest) {
    if (!st || st.done) return;
    const c = st.cargoes.find(c => c.state === 'waiting');
    if (!c) return;
    launch(c, dest, false);
  }

  function launch(c, dest, timedOut) {
    const m = data[c.month];
    const best = m.gap_eu_asia >= 0 ? 'Europe' : 'Asia';
    const value = Math.abs(m.gap_eu_asia) * CARGO;
    c.dest = dest; c.state = 'sailing'; c.sailFrom = now(); c.timedOut = timedOut;
    c.right = dest === best;
    c.delta = c.right ? value : -value;
    // what real US cargoes made on this cargo, on average: share to the better market minus share to the worse
    const eu = m.flows.Europe || 0, as = m.flows.Asia || 0, dec = eu + as;
    st.real += dec ? ((best === 'Europe' ? eu - as : as - eu) / dec) * value : 0;
    st.n++;
    if (timedOut) { st.missed++; st.streak = 0; beep(140, 220, 'sawtooth', 0.05); }
    else if (c.right) { st.right++; st.streak++; st.best = Math.max(st.best, st.streak); beep(660 + Math.min(st.streak, 8) * 60, 120); }
    else { st.streak = 0; st.shake = 300; beep(110, 260, 'square', 0.06); }
  }

  const now = () => performance.now() - st.t0;

  function loop() {
    raf = requestAnimationFrame(loop);
    if (!st) return;
    const t = now();
    if (t < 0) { drawScene(0, null); countdown(Math.ceil(-t / 800)); return; }
    const mi = Math.min(months.length - 1, Math.floor(t / MONTH_MS));
    const month = months[mi];
    if (EVENTS[month] && st.banner !== month) { st.banner = month; st.bannerAt = t; beep(330, 160, 'triangle'); }

    // spawn, time out, arrive
    for (const c of st.cargoes) {
      if (c.state === 'queued' && t >= c.born && !st.cargoes.some(x => x.state === 'waiting')) { c.state = 'waiting'; c.waitFrom = t; c.month = month; beep(880, 40, 'sine', 0.03); }
      if (c.state === 'waiting' && t - c.waitFrom > DECIDE_MS) {
        const m = data[c.month];
        launch(c, (m.flows.Europe || 0) >= (m.flows.Asia || 0) ? 'Europe' : 'Asia', true);
      }
      if (c.state === 'sailing' && t - c.sailFrom >= SAIL_MS) {
        c.state = 'done'; st.you += c.delta;
        st.pops.push({ x: PORT[c.dest][0], y: PORT[c.dest][1] - 18, text: (c.delta >= 0 ? '+' : '') + money(c.delta), good: c.delta >= 0, at: t });
      }
    }
    if (!st.done && st.cargoes.every(c => c.state === 'done')) { st.done = true; setTimeout(results, 900); }
    drawScene(t, month);
    renderHud(month);
  }

  function countdown(n) {
    over.className = 'g-over show count';
    over.innerHTML = `<div class="g-count">${n}</div>`;
    if (st.countdown !== n) { st.countdown = n; beep(n === 1 ? 990 : 520, 90); }
    if (n <= 0) { over.className = 'g-over'; over.innerHTML = ''; }
  }

  function renderHud(month) {
    if (over.classList.contains('count')) { over.className = 'g-over'; over.innerHTML = ''; }
    hud.querySelector('.g-month').textContent = label(month);
    const you = hud.querySelector('.g-you');
    you.textContent = money(st.you);
    you.classList.toggle('neg', st.you < 0);
    hud.querySelector('.g-real').textContent = money(st.real);
    hud.querySelector('.g-streak').innerHTML = st.streak >= 2 ? `<b>${st.streak}</b> in a row` : '';
  }

  // ---------- drawing ----------
  function arc(a, b, k) {
    const mx = (a[0] + b[0]) / 2, my = Math.min(a[1], b[1]) - 90;
    const u = 1 - k;
    return [u * u * a[0] + 2 * u * k * mx + k * k * b[0], u * u * a[1] + 2 * u * k * my + k * k * b[1]];
  }

  function drawScene(t, month) {
    const eu = css('--eu') || '#4fc3f7', as = css('--as') || '#f0b247', bad = css('--disagree') || '#ff3b30', good = css('--agree') || '#34c759';
    const m = month ? data[month] : null;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    if (st && st.shake > 0) { ctx.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 6); st.shake -= 16; }

    // meter: which market pays more after shipping this month
    const gap = m ? m.gap_eu_asia : 0;
    const k = Math.max(-1, Math.min(1, gap / 20));
    const mx = W / 2, my = 40, mw = W * 0.6;
    ctx.fillStyle = 'rgba(255,255,255,.06)'; roundRect(mx - mw / 2, my - 9, mw, 18, 9); ctx.fill();
    ctx.fillStyle = gap >= 0 ? eu : as;
    roundRect(gap >= 0 ? mx : mx + k * mw / 2, my - 9, Math.abs(k) * mw / 2, 18, 9); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillRect(mx - 1, my - 14, 2, 28);
    ctx.font = '600 13px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = as; ctx.fillText('◀ ASIA PAYS MORE', mx - mw / 2, my - 18);
    ctx.textAlign = 'right'; ctx.fillStyle = eu; ctx.fillText('EUROPE PAYS MORE ▶', mx + mw / 2, my - 18);
    if (m) {
      ctx.textAlign = 'center'; ctx.fillStyle = '#e8eef2'; ctx.font = '700 15px "IBM Plex Mono", monospace';
      ctx.fillText(`${gap >= 0 ? 'Europe' : 'Asia'} +$${Math.abs(gap).toFixed(2)}/MMBtu after shipping  ·  TTF $${m.ttf.toFixed(1)}  JKM $${m.jkm.toFixed(1)}`, mx, my + 32);
    }

    // routes and ports
    ctx.setLineDash([6, 8]); ctx.lineWidth = 2;
    for (const d of ['Asia', 'Europe']) {
      ctx.strokeStyle = d === 'Europe' ? 'rgba(79,195,247,.35)' : 'rgba(240,178,71,.35)';
      ctx.beginPath();
      for (let i = 0; i <= 30; i++) { const p = arc(PORT.us, PORT[d], i / 30); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    port(PORT.us, '#c9a7ff', 'US GULF');
    port(PORT.Asia, as, 'ASIA');
    port(PORT.Europe, eu, 'EUROPE');

    // cargoes
    if (st) for (const c of st.cargoes) {
      if (c.state === 'waiting') {
        const left = 1 - (t - c.waitFrom) / DECIDE_MS;
        const [x, y] = PORT.us;
        ctx.strokeStyle = left < 0.35 ? bad : '#fff'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(x, y - 34, 20, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left); ctx.stroke();
        ship(x, y - 34, '#fff', 1 + 0.08 * Math.sin(t / 80));
        ctx.fillStyle = '#e8eef2'; ctx.font = '600 12px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('Where to?', x, y - 64);
      }
      if (c.state === 'sailing') {
        const k2 = Math.min(1, (t - c.sailFrom) / SAIL_MS);
        const [x, y] = arc(PORT.us, PORT[c.dest], k2);
        ship(x, y, c.timedOut ? '#8a9aa5' : c.right ? good : bad, 1);
        if (c.timedOut && k2 < 0.6) { ctx.fillStyle = '#8a9aa5'; ctx.font = '600 11px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('too slow: did what real ships did', x, y - 16); }
      }
    }

    // money pops
    if (st) st.pops = st.pops.filter(p => t - p.at < 1300);
    if (st) for (const p of st.pops) {
      const a = 1 - (t - p.at) / 1300;
      ctx.globalAlpha = a; ctx.fillStyle = p.good ? good : bad; ctx.font = '700 22px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(p.text, p.x, p.y - (1 - a) * 40); ctx.globalAlpha = 1;
    }

    // news banner
    if (st && st.banner && t - st.bannerAt < 2600) {
      const a = Math.min(1, (2600 - (t - st.bannerAt)) / 400);
      ctx.globalAlpha = a; ctx.fillStyle = 'rgba(255,59,48,.92)'; roundRect(W / 2 - 230, H - 58, 460, 36, 8); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '700 17px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`BREAKING · ${EVENTS[st.banner].toUpperCase()}`, W / 2, H - 34); ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
  function port([x, y], c, name) {
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = c; ctx.globalAlpha = 0.35; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x, y, 16, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = c; ctx.font = '700 15px "Barlow Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(name, x, y + 34);
  }
  function ship(x, y, c, s) {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(-14, -4); ctx.lineTo(12, -4); ctx.lineTo(16, 0); ctx.lineTo(12, 5); ctx.lineTo(-14, 5); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.35)'; [-7, 0, 7].forEach(dx => { ctx.beginPath(); ctx.arc(dx, -4, 3.2, Math.PI, 0); ctx.fill(); });
    ctx.restore();
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function results() {
    cancelAnimationFrame(raf);
    controls.hidden = true;
    const beat = st.you - st.real;
    const grade = st.right / st.n >= 0.9 ? 'Market wizard' : st.right / st.n >= 0.75 ? 'Sharp trader' : st.right / st.n >= 0.5 ? 'Getting there' : 'Out of sync';
    over.className = 'g-over show';
    over.innerHTML = `
      <p class="intro-kicker">${grade}</p>
      <h2>${beat >= 0 ? `You beat the real market by ${money(beat)}` : `The real market beat you by ${money(-beat)}`}</h2>
      <div class="g-score">
        <div><b class="${st.you < 0 ? 'bad' : ''}">${money(st.you)}</b><span>You: ${st.right} of ${st.n} right${st.missed ? `, ${st.missed} too slow` : ''}, best streak ${st.best}</span></div>
        <div><b>${money(st.real)}</b><span>Real US cargoes, same months</span></div>
      </div>
      <p class="g-res">You reacted in two seconds. Real cargoes took about a month, because of contracts and decisions made on old prices. <b>That gap is what our live map shows.</b></p>
      <p class="g-hint">Money = extra profit vs sending the cargo to the other market, 3.6 million MMBtu a cargo. The meter used each month's actual average prices, which nobody knew in advance. Estimates.</p>
      <div class="intro-go">
        <button type="button" class="intro-btn" data-act="start">Play again</button>
        <button type="button" class="intro-btn alt" data-act="live">See today's ships</button>
      </div>`;
    beep(beat >= 0 ? 784 : 196, 400, 'triangle', 0.08);
  }

  // ---------- input ----------
  el.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && b.dataset.go) return steer(b.dataset.go);
    if (b && b.dataset.act === 'start') return start();
    if (b && b.dataset.act === 'live') { close(); document.querySelector('.modetoggle button[data-mode="live"]').click(); return; }
    if (e.target === cv && st && !st.done) {
      const r = cv.getBoundingClientRect();
      steer(e.clientX - r.left < r.width * 0.42 ? 'Asia' : 'Europe');
    }
  });
  document.addEventListener('keydown', e => {
    if (el.hidden) return;
    if (e.key === 'Escape') return close();
    if (['ArrowLeft', 'a', 'A'].includes(e.key)) { e.preventDefault(); steer('Asia'); }
    if (['ArrowRight', 'd', 'D'].includes(e.key)) { e.preventDefault(); steer('Europe'); }
  });
  el.querySelector('.intro-x').addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });

  // "Play" in the top bar, and on the intro card
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'aboutbtn playbtn';
  btn.textContent = 'Play';
  btn.title = 'Beat the market: a 1-minute game on real 2021-22 prices';
  btn.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  toggle.parentNode.insertBefore(btn, toggle);
  const go = document.querySelector('.intro .intro-go');
  if (go) {
    const b2 = document.createElement('button');
    b2.type = 'button'; b2.className = 'intro-btn alt'; b2.textContent = 'Beat the market (game)';
    b2.addEventListener('click', () => { document.querySelector('.intro').hidden = true; open(); });
    go.appendChild(b2);
  }
  window.Game = { open };
})();

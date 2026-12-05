/* "What if" crisis buttons on the live map. One click shocks prices and/or closes a chokepoint
   on the backend (POST /api/prices, POST /api/routes), the model re-runs, and a card shows what
   changed: the better market, ships now heading the wrong way, and the profit at stake.
   Shock sizes are illustrative, and the card says so. Needs the live API or the saved snapshot
   (hidden on example data).
   Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const SCENARIOS = [
    { id: 'russia', label: 'Russia cuts gas', title: 'Russia cuts gas to Europe',
      shocks: { ttf: 150 }, routes: {},
      what: 'European gas (TTF) up 150%. Illustrative size: TTF more than doubled during 2022.' },
    { id: 'cold', label: 'Asian cold snap', title: 'A cold snap hits North Asia',
      shocks: { jkm: 80 }, routes: {},
      what: 'Asian LNG (JKM) up 80%. Illustrative size.' },
    { id: 'hormuz', label: 'Hormuz closes', title: 'The Strait of Hormuz closes',
      shocks: { ttf: 40, jkm: 60 }, routes: { hormuz: 'closed' },
      what: "Qatar's LNG can't leave the Gulf, so both markets jump: TTF up 40%, JKM up 60%. Illustrative sizes." },
    { id: 'panama', label: 'Panama shuts', title: 'The Panama Canal shuts',
      shocks: {}, routes: { panama: 'closed' },
      what: 'No transits: ships to Asia must go round Africa or through Suez. Prices unchanged.' },
  ];

  const stage = document.querySelector('.stage');
  const bar = document.createElement('div');
  bar.className = 'crisis';
  bar.hidden = true;
  bar.innerHTML = `<span class="cr-k">What if…</span>${SCENARIOS.map(s =>
    `<button type="button" data-id="${s.id}">${s.label}</button>`).join('')}<button type="button" class="cr-show" hidden>Show result</button><button type="button" class="cr-reset" hidden>Reset</button>`;
  // one-row strip in the header, right of the Globe / Map buttons, so it never covers the map
  const toggle = document.querySelector('.bar .viewtoggle');
  if (toggle) toggle.after(bar); else stage.appendChild(bar);

  const card = document.createElement('div');
  card.className = 'crisis-card';
  card.hidden = true;
  stage.appendChild(card);

  // Resizable: drag the corner grip (double-click it to go back to the default size).
  // The size is kept per browser, so it survives a reload and the next scenario.
  const SIZE_KEY = 'crisisCardSize';
  const MIN_W = 320, MIN_H = 200;
  let size = null;              // { w, h } in px once the user has resized, else the CSS default
  try { size = JSON.parse(localStorage.getItem(SIZE_KEY)); } catch {}
  function applySize() {
    if (!size) { card.style.width = card.style.height = ''; return; }
    const maxW = stage.clientWidth - 16, maxH = stage.clientHeight - 24;
    card.style.width = `${Math.max(MIN_W, Math.min(size.w, maxW))}px`;
    card.style.height = size.h ? `${Math.max(MIN_H, Math.min(size.h, maxH))}px` : '';
  }
  function addGrip() {
    const grip = document.createElement('div');
    grip.className = 'cr-grip';
    grip.title = 'Drag to resize · double-click to reset';
    card.appendChild(grip);
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const r = card.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
      card.classList.add('resizing');
      const move = ev => {
        // the card is centred, so it grows on both sides: twice the pointer's move keeps the grip under it
        size = { w: r.width + 2 * (ev.clientX - x0), h: r.height + (ev.clientY - y0) };
        applySize();
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        card.classList.remove('resizing');
        if (size) { size = { w: card.offsetWidth, h: card.offsetHeight }; try { localStorage.setItem(SIZE_KEY, JSON.stringify(size)); } catch {} }
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up, { once: true });
      grip.addEventListener('pointercancel', up, { once: true });
    });
    grip.addEventListener('dblclick', () => {
      size = null; applySize();
      try { localStorage.removeItem(SIZE_KEY); } catch {}
    });
  }
  window.addEventListener('resize', applySize);

  const flash = document.createElement('div');
  flash.className = 'crisis-flash';
  stage.appendChild(flash);

  let original = null;          // chokepoint states before the first crisis, to restore on reset
  let active = null, running = false;
  let baseline = null;          // today's picture (no what-if), so every scenario compares with today

  const money = v => v == null ? '—' : Math.abs(v) >= 1e9 ? `$${(v / 1e9).toFixed(1)}bn`
    : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(1)}m` : `$${Math.round(v / 1e3)}k`;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // to the live API, or (public demo with the laptop off) to the saved snapshot, which ran every
  // scenario below through the model when it was taken (mock/make_snapshot.py SHOCKS: keep in step)
  const post = (path, body) => API.post(path, body);

  async function snapshot() {
    const [sync, ships] = await Promise.all([API.sync(), API.ships()]);
    return { sync, best: Object.fromEntries(ships.map(s => [s.mmsi, s.best_dest])), names: Object.fromEntries(ships.map(s => [s.mmsi, s.name])) };
  }

  // numbers roll from old to new value
  function roll(el, from, to, fmt, ms = 1400) {
    const t0 = performance.now();
    const step = t => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // keepRoutes: started from a chokepoint button, so the other chokepoints stay as the user set them
  async function run(sc, { keepRoutes = false } = {}) {
    if (running) return;
    running = true; bar.classList.add('busy');
    try {
      if (!active || !baseline) baseline = await snapshot();
      const before = baseline;
      if (!original) original = await API.routes();
      // one crisis at a time: clear the last one's shocks and chokepoints first
      await post('/api/prices', { reset: true, ...sc.shocks });
      // start from today's chokepoints (the server's reset), not whatever a reloaded page found
      // (but a chokepoint the previous scenario closed goes back to how it was before it)
      if (keepRoutes) await post('/api/routes', {
        ...Object.fromEntries(Object.keys(active ? active.routes : {}).map(k => [k, original[k]])), ...sc.routes });
      else await post('/api/routes', { reset: true, ...sc.routes }).catch(() =>
        post('/api/routes', { ...Object.fromEntries(['panama', 'suez', 'hormuz'].map(k => [k, original[k]])), ...sc.routes }));
      await window.LiveApp.refresh();
      const after = await snapshot();
      active = sc;
      show(sc, before, after);
      flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
    } catch (e) {
      card.hidden = false;
      card.innerHTML = `<p class="cr-err">Couldn't run the scenario (${esc(e.message)}).</p>`;
    } finally {
      running = false; bar.classList.remove('busy');
      bar.querySelectorAll('button[data-id]').forEach(b => b.classList.toggle('on', active && b.dataset.id === active.id));
      bar.querySelector('.cr-reset').hidden = !active;
    }
  }

  function show(sc, b, a) {
    const flipped = Object.keys(a.best).filter(k => b.best[k] && a.best[k] && b.best[k] !== a.best[k]);
    const bw = b.sync.wrong_way.length, aw = a.sync.wrong_way.length;
    const pickChanged = b.sync.pick !== a.sync.pick;
    card.hidden = false; showBtn.hidden = true;
    card.innerHTML = `
      <button type="button" class="cr-x" aria-label="Close">×</button>
      <div class="cr-body">
      <p class="cr-kicker">What if</p>
      <h3>${esc(sc.title)}</h3>
      <p class="cr-what">${esc(sc.what)}</p>
      <div class="cr-grid">
        <div><span>Better market</span><b class="${a.sync.pick === 'Europe' ? 'eu' : 'as'}">${esc(a.sync.pick || '—')}</b>
          <small>${pickChanged ? `was ${esc(b.sync.pick)}` : 'unchanged'} · ${money(a.sync.gap_usd_cargo)} more per cargo</small></div>
        <div><span>Ships heading the wrong way</span><b class="bad" id="crWrong">${bw}</b><small>was ${bw}</small></div>
        <div><span>Profit at stake on them</span><b class="bad" id="crGain">${money(b.sync.wrong_way_gain_usd)}</b><small>was ${money(b.sync.wrong_way_gain_usd)}</small></div>
      </div>
      <p class="cr-flip">${flipped.length
        ? `<b>${flipped.length} ${flipped.length === 1 ? 'ship' : 'ships'} changed best destination</b> (${esc(b.best[flipped[0]])} → ${esc(a.best[flipped[0]])}): ${flipped.slice(0, 4).map(k => esc(a.names[k])).join(', ')}${flipped.length > 4 ? ` and ${flipped.length - 4} more` : ''}.`
        : 'No ship changed its best destination: the shock moved the money, not the answer.'}</p>
      <p class="cr-foot">Compared with ${API.isSnapshot ? 'the saved snapshot' : 'today'}. Estimates: ships keep their real positions, only prices and routes change. Press Reset to go back.</p>
      </div>`;
    roll(card.querySelector('#crWrong'), bw, aw, v => String(Math.round(v)));
    roll(card.querySelector('#crGain'), b.sync.wrong_way_gain_usd || 0, a.sync.wrong_way_gain_usd || 0, money);
    card.querySelector('.cr-x').addEventListener('click', () => fold(true));
    addGrip(); applySize();
    // the card and an open ship box would fight over the top of the map: close the ship
    if (!document.getElementById('shipSec').hidden) window.LiveApp.closeShip?.();
  }

  // Fold the result card away into a "Show result" button (and back), so it never sits on the ship box.
  const showBtn = bar.querySelector('.cr-show');
  function fold(away) {
    card.hidden = away;
    showBtn.hidden = !away || !active;
  }
  // a ship box opened while the result is up: fold the card away
  new MutationObserver(() => {
    if (!document.getElementById('shipSec').hidden && !card.hidden) fold(true);
  }).observe(document.getElementById('shipSec'), { attributes: true, attributeFilter: ['hidden'] });

  async function reset() {
    if (running) return;
    running = true; bar.classList.add('busy');
    try {
      await post('/api/prices', { reset: true });
      await post('/api/routes', { reset: true }).catch(() =>
        original && post('/api/routes', { panama: original.panama, suez: original.suez, hormuz: original.hormuz }));
      await window.LiveApp.refresh();
      active = null; baseline = null; fold(true);
    } finally {
      running = false; bar.classList.remove('busy');
      bar.querySelectorAll('button[data-id]').forEach(b => b.classList.remove('on'));
      bar.querySelector('.cr-reset').hidden = true;
    }
  }

  /* The chokepoint buttons and the "What if…" bar describe the same world, so they must agree.
     Closing a chokepoint by hand IS that chokepoint's scenario (Hormuz shut also lifts TTF and JKM,
     since Qatar's LNG is stuck), and opening a chokepoint that the running scenario closed ends
     the scenario, prices included. app.js asks here before it changes a chokepoint itself;
     true = handled. */
  async function onChoke(id, next) {
    if (running) return true;
    if (next === 'closed') {
      const sc = SCENARIOS.find(s => Object.keys(s.routes).length === 1 && s.routes[id] === 'closed');
      if (sc && active !== sc) { await run(sc, { keepRoutes: true }); return true; }
      return false;
    }
    if (active && active.routes[id] === 'closed') {
      running = true; bar.classList.add('busy');
      try {
        await post('/api/prices', { reset: true });
        await post('/api/routes', { [id]: next });
        await window.LiveApp.refresh();
        active = null; baseline = null; fold(true);
      } finally {
        running = false; bar.classList.remove('busy');
        bar.querySelectorAll('button[data-id]').forEach(b => b.classList.remove('on'));
        bar.querySelector('.cr-reset').hidden = !(await API.prices().then(st => st.what_if || st.routes_what_if).catch(() => false));
      }
      return true;
    }
    return false;
  }
  window.Crisis = { onChoke: (id, next) => bar.hidden ? Promise.resolve(false) : onChoke(id, next) };

  bar.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('cr-reset')) reset();
    else if (b === showBtn) { window.LiveApp.closeShip?.(); fold(false); }
    else run(SCENARIOS.find(s => s.id === b.dataset.id));
  });

  // only on the live API or the saved snapshot (the example files can't re-run the model)
  const wait = setInterval(() => {
    if (!window.LiveApp || !API.canWhatIf) return;
    clearInterval(wait);
    bar.hidden = false;
    // A what-if left running (page reloaded or closed mid-scenario) stays on the server for everyone:
    // offer Reset straight away so the live screen can't quietly show a crisis as today.
    API.prices().then(st => {
      if (st && (st.what_if || st.routes_what_if)) bar.querySelector('.cr-reset').hidden = false;
    }).catch(() => {});
  }, 500);
  setTimeout(() => clearInterval(wait), 30000);
})();

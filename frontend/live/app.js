/* Live mode, step 1: terminals, destinations, chokepoints and route lines, on two views of the
   same data: the 3D globe (globe3d.js, the default) and a flat map (map2d.js), switched in the header.
   Next steps (see build plan): ships from API.ships(), chokepoint toggles via API.setRoutes(),
   netback table from API.recommendations(), "why" card from API.explain(). */
(() => {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const C = { eu: css('--eu'), as: css('--as'), us: css('--us'), closed: css('--closed'), restricted: css('--restricted'), open: css('--open'), bg: css('--bg') };
  const destColor = d => d === 'Europe' ? C.eu : C.as;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- routes ---------- */
  const STATE_RANK = { open: 0, restricted: 1, closed: 2 };
  // A route is as bad as its worst chokepoint.
  const routeState = (r, states) => r.chokepoints.reduce((w, c) => STATE_RANK[states[c]] > STATE_RANK[w] ? states[c] : w, 'open');

  let lines = [], states = {};

  /* ---------- views ---------- */
  let globeOk = false;                    // set once the globe has started (it needs WebGL)
  let current = 'globe';
  const views = () => globeOk ? [Globe, Flat] : [Flat];
  const active = () => current === 'globe' && globeOk ? Globe : Flat;

  function showView(name) {
    current = name === 'map' || !globeOk ? 'map' : 'globe';
    document.querySelector('.stage').dataset.view = current;
    document.querySelectorAll('.viewtoggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === current)));
    if (current === 'map') Flat.shown();
  }
  document.querySelectorAll('.viewtoggle button').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));

  function routeStyle(r) {
    const st = routeState(r, states);
    const us = r.origin === 'us_gulf';
    if (st === 'closed') return { color: C.closed, width: 3, opacity: 0.95, dashed: true };
    if (st === 'restricted') return { color: C.restricted, width: 3, opacity: 0.95, dashed: true };
    return { color: destColor(r.dest), width: us ? 3.5 : 2.5, opacity: us ? 0.95 : 0.6 };
  }

  function drawRoutes() {
    const list = lines.map(r => ({ id: r.id, waypoints: r.waypoints, ...routeStyle(r),
      tip: `${r.dest} ${r.route === 'Direct' ? 'direct' : 'via ' + r.route} · ${r.distance_nm.toLocaleString()} nm · ${routeState(r, states)}` }));
    views().forEach(v => v.setRoutes(list));
  }

  /* ---------- places ---------- */
  function drawPlaces() {
    const places = [];
    PLACES.terminals.forEach(t => places.push({ lat: t.at[0], lon: t.at[1], dot: 'term', title: t.name + (t.note ? ' · ' + t.note : '') }));
    // The US terminals sit within ~4° of each other: one group label, names on hover.
    places.push({ lat: 29.0, lon: -94.5, html: 'US Gulf terminals', cls: 'term', dir: 'left' });
    places.push({ lat: 25.92, lon: 51.58, html: 'Ras Laffan', cls: 'term', dir: 'bottom' });
    PLACES.destinations.forEach(d => {
      const cls = d.dest === 'Europe' ? 'eu' : 'as';
      places.push({ lat: d.at[0], lon: d.at[1], dot: 'dest ' + cls, html: `${esc(d.dest)} · ${esc(d.hub)}`, cls, dir: 'top' });
    });
    PLACES.chokepoints.forEach(c => {
      const st = states[c.id] || 'open';
      places.push({ lat: c.at[0], lon: c.at[1], html: `${esc(c.name)} · ${st}`, cls: 'choke ' + st, dir: c.dir || 'top' });
    });
    views().forEach(v => v.setPlaces(places));
  }

  /* ---------- panel ---------- */
  function renderPanel() {
    document.getElementById('chokes').innerHTML = PLACES.chokepoints.map(c => {
      const st = states[c.id] || 'open';
      return `<div class="choke"><span>${c.name}</span><span class="state ${st}">${st}</span></div>`;
    }).join('');
    const row = r => {
      const st = routeState(r, states);
      const cls = r.dest === 'Europe' ? 'eu' : 'as';
      return `<tr data-id="${esc(r.id)}" title="Click to fly to this route"><td class="${cls}">${esc(r.dest)}</td><td>${esc(r.route === 'Direct' ? 'Direct' : 'via ' + r.route)}</td><td class="r">${r.distance_nm.toLocaleString()}</td><td><span class="state ${st}">${st}</span></td></tr>`;
    };
    document.getElementById('routesUs').innerHTML = lines.filter(r => r.origin === 'us_gulf').map(row).join('');
    document.getElementById('routesQa').innerHTML = lines.filter(r => r.origin !== 'us_gulf').map(row).join('');
  }

  // Hovering a route row highlights its line; clicking flies the globe to it.
  ['routesUs', 'routesQa'].forEach(id => {
    const tb = document.getElementById(id);
    tb.addEventListener('mouseover', e => { const tr = e.target.closest('tr'); if (tr) views().forEach(v => v.highlight(tr.dataset.id, true)); });
    tb.addEventListener('mouseout', e => { const tr = e.target.closest('tr'); if (tr) views().forEach(v => v.highlight(tr.dataset.id, false)); });
    tb.addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) active().flyToRoute(tr.dataset.id); });
  });

  /* ---------- price strip: GET /api/prices ---------- */
  const HUBS = [['hh', 'Henry Hub', 'us'], ['ttf', 'TTF', 'eu'], ['jkm', 'JKM', 'as']];
  const hhmm = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };

  function renderPrices(p) {
    const el = document.getElementById('prices');
    const items = HUBS.map(([k, name, cls]) => {
      const h = p.hubs && p.hubs[k];
      if (!h || h.usd == null) return '';
      const where = h.source === 'live' ? `delayed quote${h.quoted_at ? ' at ' + h.quoted_at : ''}` : `from ${p.snapshot || 'the price snapshot'}`;
      const title = `${name}: $${h.usd.toFixed(2)}/MMBtu, ${where}${h.estimate ? ' (estimate)' : ''}`;
      const inner = `<span class="k">${name}</span><span class="v">$${h.usd.toFixed(2)}</span>${h.estimate ? '<span class="est">est.</span>' : ''}`;
      return h.source_url
        ? `<a class="px ${cls}" href="${esc(h.source_url)}" target="_blank" rel="noopener" title="${esc(title)}">${inner}</a>`
        : `<span class="px ${cls}" title="${esc(title)}">${inner}</span>`;
    }).join('');
    const day = (p.snapshot || '').match(/\d{4}-\d{2}-\d{2}/);
    const when = p.live && p.checked_at
      ? `<span class="when live" title="${esc(p.delay_note || 'Delayed futures quotes')}">live · ${hhmm(p.checked_at)}</span>`
      : `<span class="when" title="Not live: prices from ${esc(p.snapshot || 'the snapshot file')}">snapshot${day ? ' · ' + day[0] : ''}</span>`;
    el.innerHTML = items ? `${items}<span class="unit">$/MMBtu</span>${when}` : '';
  }

  function loadPrices() {
    API.prices().then(renderPrices).catch(() => { document.getElementById('prices').innerHTML = ''; });
  }

  function showError(msg) {
    const el = document.getElementById('err');
    el.hidden = false;
    el.textContent = msg;
  }

  /* ---------- boot ---------- */
  const src = document.getElementById('source');
  src.textContent = 'Connecting…';

  const startView = new URLSearchParams(location.search).get('view') === 'map' ? 'map' : 'globe';
  Globe.ready
    .then(() => { globeOk = true; })
    .catch(err => showError(`The globe couldn't start (${err.message}), so this is the flat map. The globe needs WebGL and an internet connection for three.js.`))
    .then(() => { showView(startView); drawPlaces(); return API.ready(); })
    .then(() => {
      src.textContent = API.source;
      src.classList.toggle('live', API.isLive);
      src.classList.toggle('warn', API.fellBack);
      if (API.fellBack) src.title = 'The backend did not answer, so this page is showing the example files. Venue Wi-Fi often blocks laptop-to-laptop traffic: try a shared phone hotspot.';
      loadPrices();
      if (API.isLive) setInterval(loadPrices, 60000);   // the backend refreshes its quotes every 5 minutes
      return Promise.all([API.routeLines(), API.routes()]);
    })
    .then(([l, s]) => { lines = l; states = s; drawRoutes(); drawPlaces(); renderPanel(); })
    .catch(err => { showError(`Couldn't load route data: ${err.message}. ` +
      (API.isLive ? 'Check the backend is running and reachable, or drop ?api= to use the example files.'
                  : 'Serve the repo over HTTP (python3 -m http.server from the repo root); browsers block file:// fetches.')); });
})();

/* Live mode, step 1: base map with terminals, destinations, chokepoints and route lines.
   Next steps (see build plan): ships from API.ships(), chokepoint toggles via API.setRoutes(),
   netback table from API.recommendations(), "why" card from API.explain(). */
(() => {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const C = { eu: css('--eu'), as: css('--as'), us: css('--us'), closed: css('--closed'), restricted: css('--restricted'), open: css('--open'), bg: css('--bg') };
  const destColor = d => d === 'Europe' ? C.eu : C.as;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- map ---------- */
  const map = L.map('map', { zoomSnap: 0.25, worldCopyJump: false, minZoom: 2 });
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png', {
    subdomains: 'abcd', maxZoom: 10,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
  }).addTo(map);
  // Wide enough to show the Panama route crossing the Pacific to Tokyo (-220°) and Qatar → Tokyo (140°).
  map.fitBounds([[-40, -225], [58, 145]]);

  // Optional land outline (used by the preview build, where map tiles can't load).
  if (window.LAND) {
    [0, -360].forEach(off => L.polygon(window.LAND.map(poly => poly.map(ring => ring.map(([lon, lat]) => [lat, lon + off]))),
      { color: '#34525d', weight: 0.8, fillColor: '#20363f', fillOpacity: 1, interactive: false }).addTo(map));
  }

  const routeLayer = L.layerGroup().addTo(map);
  const placeLayer = L.layerGroup().addTo(map);
  const chokeLayer = L.layerGroup().addTo(map);

  function label(at, html, cls, direction = 'right', offset = [8, 0]) {
    return L.marker(at, { icon: L.divIcon({ className: '', iconSize: [0, 0] }), interactive: false, keyboard: false })
      .bindTooltip(html, { permanent: true, direction, offset, className: 'lbl ' + cls });
  }

  function drawPlaces() {
    PLACES.terminals.forEach(t => {
      L.circleMarker(t.at, { radius: 5, color: C.bg, weight: 1.5, fillColor: C.us, fillOpacity: 1 })
        .bindTooltip(`${esc(t.name)}${t.note ? ' · ' + esc(t.note) : ''}`)
        .addTo(placeLayer);
    });
    // The US terminals sit within ~4° of each other: one group label, names on hover.
    label([29.0, -94.5], 'US Gulf terminals', 'term', 'left', [-10, 0]).addTo(placeLayer);
    label([25.92, 51.58], 'Ras Laffan', 'term', 'bottom', [0, 8]).addTo(placeLayer);

    PLACES.destinations.forEach(d => {
      const copies = d.copyWest ? [d.at[1], d.at[1] - 360] : [d.at[1]];
      copies.forEach(lon => {
        const cls = d.dest === 'Europe' ? 'eu' : 'as';
        L.circleMarker([d.at[0], lon], { radius: 7, color: destColor(d.dest), weight: 3, fillColor: C.bg, fillOpacity: 1, interactive: false }).addTo(placeLayer);
        const east = lon > 100;
        label([d.at[0], lon], `${d.dest} · ${d.hub}`, cls, d.dest === 'Europe' ? 'top' : (east ? 'left' : 'right'), d.dest === 'Europe' ? [0, -10] : (east ? [-10, 0] : [10, 0])).addTo(placeLayer);
      });
    });
  }

  /* ---------- routes ---------- */
  const STATE_RANK = { open: 0, restricted: 1, closed: 2 };
  // A route is as bad as its worst chokepoint.
  const routeState = (r, states) => r.chokepoints.reduce((w, c) => STATE_RANK[states[c]] > STATE_RANK[w] ? states[c] : w, 'open');

  let lines = [], states = {}, polylines = {};

  function drawRoutes() {
    routeLayer.clearLayers();
    polylines = {};
    lines.forEach(r => {
      const st = routeState(r, states);
      const style = st === 'closed'
        ? { color: C.closed, weight: 2.5, opacity: 0.9, dashArray: '6 7' }
        : st === 'restricted'
          ? { color: C.restricted, weight: 2.5, opacity: 0.9, dashArray: '10 6' }
          : { color: destColor(r.dest), weight: r.origin === 'us_gulf' ? 3 : 2, opacity: r.origin === 'us_gulf' ? 0.85 : 0.45 };
      const pl = L.polyline(r.waypoints, style)
        .bindTooltip(`${esc(r.dest)} ${esc(r.route === 'Direct' ? 'direct' : 'via ' + r.route)} · ${r.distance_nm.toLocaleString()} nm · ${st}`, { sticky: true })
        .addTo(routeLayer);
      polylines[r.id] = { pl, style };
    });
  }

  function drawChokepoints() {
    chokeLayer.clearLayers();
    PLACES.chokepoints.forEach(c => {
      const st = states[c.id] || 'open';
      const off = { left: [-10, 0], right: [10, 0], bottom: [0, 10], top: [0, -10] }[c.dir || 'top'];
      label(c.at, `${c.name} · ${st}`, 'choke ' + st, c.dir || 'top', off).addTo(chokeLayer);
    });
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
      return `<tr data-id="${esc(r.id)}"><td class="${cls}">${esc(r.dest)}</td><td>${esc(r.route === 'Direct' ? 'Direct' : 'via ' + r.route)}</td><td class="r">${r.distance_nm.toLocaleString()}</td><td><span class="state ${st}">${st}</span></td></tr>`;
    };
    document.getElementById('routesUs').innerHTML = lines.filter(r => r.origin === 'us_gulf').map(row).join('');
    document.getElementById('routesQa').innerHTML = lines.filter(r => r.origin !== 'us_gulf').map(row).join('');
  }

  // Hovering a route row highlights its line on the map.
  ['routesUs', 'routesQa'].forEach(id => {
    const tb = document.getElementById(id);
    tb.addEventListener('mouseover', e => {
      const tr = e.target.closest('tr'); if (!tr || !polylines[tr.dataset.id]) return;
      polylines[tr.dataset.id].pl.setStyle({ weight: 6, opacity: 1 }).bringToFront();
    });
    tb.addEventListener('mouseout', e => {
      const tr = e.target.closest('tr'); if (!tr || !polylines[tr.dataset.id]) return;
      polylines[tr.dataset.id].pl.setStyle(polylines[tr.dataset.id].style);
    });
  });

  function showError(msg) {
    const el = document.getElementById('err');
    el.hidden = false;
    el.textContent = msg;
  }

  /* ---------- boot ---------- */
  const src = document.getElementById('source');
  src.textContent = 'Connecting…';
  drawPlaces();

  API.ready()
    .then(() => {
      src.textContent = API.source;
      src.classList.toggle('live', API.isLive);
      src.classList.toggle('warn', API.fellBack);
      if (API.fellBack) src.title = 'The backend did not answer, so this page is showing the example files. Venue Wi-Fi often blocks laptop-to-laptop traffic: try a shared phone hotspot.';
      return Promise.all([API.routeLines(), API.routes()]);
    })
    .then(([l, s]) => { lines = l; states = s; drawRoutes(); drawChokepoints(); renderPanel(); })
    .catch(err => showError(`Couldn't load route data: ${err.message}. ` +
      (API.isLive ? 'Check the backend is running and reachable, or drop ?api= to use the example files.'
                  : 'Serve the repo over HTTP (python3 -m http.server from the repo root); browsers block file:// fetches.')));
})();

/* The flat map view (Leaflet), the alternative to the globe. Same interface as Globe, so app.js
   draws both:  Flat.setRoutes([...]);  Flat.setPlaces([...]);  Flat.setShips([...], onClick);
                Flat.highlight(id, on);  Flat.emphasize(id | null);  Flat.flyToRoute(id);  Flat.flyTo(lat, lon).
   No map tiles (CARTO's need an API key): land is drawn from land.js, the globe's outline. */
const Flat = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let map, routeLayer, placeLayer, shipLayer, labelLayer, focusLayer;
  let routeLabels = [];
  const HULL = '<svg class="hull" viewBox="0 0 48 22" aria-hidden="true"><path class="dm" d="M16.2 14.4 A3.3 3.3 0 0 1 22.8 14.4Z"/><path class="dm" d="M23.2 14.4 A3.3 3.3 0 0 1 29.8 14.4Z"/><path class="dm" d="M30.2 14.4 A3.3 3.3 0 0 1 36.8 14.4Z"/><path class="h" d="M1 12 H11 Q13 12 14.5 13.6 Q15.6 14.8 17.5 14.8 H37.5 Q38.8 14.8 39.6 13.6 Q40.4 12.4 41.8 12.4 H47 L45.2 20.6 H5.2 Z"/><path class="tw" d="M37.4 13.6V6.2H43.6V12Z"/><rect class="tw" x="39.6" y="3.4" width="1" height="2.8"/><rect class="tw" x="41.4" y="2.2" width="1.1" height="4"/><rect class="wn" x="38.4" y="7.3" width="1.6" height="1.4"/><rect class="wn" x="41" y="7.3" width="1.6" height="1.4"/><rect class="wn" x="38.4" y="10" width="1.1" height="1"/><rect class="wn" x="40" y="10" width="1.1" height="1"/><rect class="wn" x="41.6" y="10" width="1.1" height="1"/></svg>';
  const lines = {};            // id -> {pls: [polyline], style}
  let hovered = null, emphasized = null;

  // Ship names and route labels keep clear of the place labels (chokepoint buttons above all).
  let shipMarkers = [];
  const PLACE_LABELS = '.leaflet-tooltip.lbl, button.lbl';
  function declutter() {
    const items = [];
    shipMarkers.forEach(s => {
      const el = s.m.getElement(); if (!el) return;
      const nm = el.querySelector('.ship-name'); if (!nm) return;
      const p = map.latLngToContainerPoint(s.m.getLatLng());
      items.push({ x: p.x, y: p.y, el, name: nm, nameW: s.nameW, nameH: s.nameH, selected: s.selected });
    });
    const k = parseFloat(getComputedStyle(map.getContainer()).getPropertyValue('--shipscale')) || 1;
    spreadShips(items, k);
    items.forEach(s => { s.el.style.marginLeft = s.dx.toFixed(1) + 'px'; s.el.style.marginTop = s.dy.toFixed(1) + 'px'; s.x += s.dx; s.y += s.dy; });
    const taken = placeNames(items, labelBoxes(map.getContainer(), PLACE_LABELS));
    turnLabels(taken);
  }

  // Ships that would sit on top of each other are nudged apart on screen (a light touch: up to ~0.6 icon
  // widths), so a busy route reads as a line of ships, not a blob. The open ship stays put.
  function spreadShips(items, k) {
    const minD = 16 * k, maxShift = 18 * k;
    items.forEach(s => { s.dx = 0; s.dy = 0; });
    for (let it = 0; it < 10; it++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        let ex = (b.x + b.dx) - (a.x + a.dx), ey = (b.y + b.dy) - (a.y + a.dy), d = Math.hypot(ex, ey);
        if (d >= minD) continue;
        if (d < 0.01) { const t = (i * 7 + j * 3) % 6.283; ex = Math.cos(t); ey = Math.sin(t); d = 1; } else { ex /= d; ey /= d; }
        const push = (minD - Math.max(d, 0.01)) / 2 + 0.5;
        const wa = a.selected ? 0 : b.selected ? 2 : 1, wb = b.selected ? 0 : a.selected ? 2 : 1;
        a.dx -= ex * push * wa; a.dy -= ey * push * wa; b.dx += ex * push * wb; b.dy += ey * push * wb;
        moved = true;
      }
      items.forEach(s => { const m = Math.hypot(s.dx, s.dy); if (m > maxShift) { s.dx *= maxShift / m; s.dy *= maxShift / m; } });
      if (!moved) break;
    }
  }

  const overlaps = (b, list) => list.some(p => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
  // Screen boxes of the place labels (chokepoint buttons, terminals, destinations), relative to `root`.
  function labelBoxes(root, selector) {
    const r0 = root.getBoundingClientRect();
    return [...root.querySelectorAll(selector)].filter(el => el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden')
      .map(el => { const r = el.getBoundingClientRect(); return [r.left - r0.left - 3, r.top - r0.top - 3, r.right - r0.left + 3, r.bottom - r0.top + 3]; })
      .filter(b => b[2] > b[0]);
  }
  // Put each name in the first free spot round its ship; hide it only if all four are taken.
  const SPOTS = ['below', 'above', 'right', 'left'];
  function placeNames(items, obstacles) {
    const placed = obstacles.slice();
    const k = parseFloat(getComputedStyle(map.getContainer()).getPropertyValue('--shipscale')) || 1;   // ships grow with zoom
    const g = 13 * k, gs = 3 + 15 * k;   // side-view icon: 30 x 14 px at scale 1
    items.slice().sort((a, b) => (b.selected ? 1 : 0) - (a.selected ? 1 : 0)).forEach(s => {
      const w = s.nameW, hw = w / 2, x = s.x, y = s.y;
      const hh = s.nameH || 16;
      const boxes = { below: [x - hw, y + g, x + hw, y + g + hh], above: [x - hw, y - g - hh, x + hw, y - g],
                      right: [x + gs, y - hh / 2, x + gs + w, y + hh / 2], left: [x - gs - w, y - hh / 2, x - gs, y + hh / 2] };
      const spot = SPOTS.find(k => !overlaps(boxes[k], placed));
      s.name.style.visibility = spot ? '' : 'hidden';
      if (spot) { s.name.dataset.spot = spot; placed.push(boxes[spot]); }
    });
    return placed;
  }


  // Route labels sit along the line, turned to follow it (recomputed on zoom; Mercator angles
  // don't change when panning).
  function turnLabels(obstacles) {
    routeLabels.forEach(l => {
      const el = l.m.getElement(); if (!el) return;
      const a = map.latLngToContainerPoint(l.a), b = map.latLngToContainerPoint(l.b);
      let deg = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      if (deg > 90 || deg < -90) deg += 180;
      l.deg = deg;
      el.querySelector('span').style.setProperty('--ang', deg + 'deg');
    });
    routeLabels.forEach(l => {
      const el = l.m.getElement(); l.el = el;
      if (!el) { l.x = null; return; }
      const p = map.latLngToContainerPoint(l.pos); l.x = p.x; l.y = p.y;
    });
    declutterRouteLabels(routeLabels.filter(l => l.el), obstacles || labelBoxes(map.getContainer(), PLACE_LABELS));
  }

  // Route labels: keep as many as fit without overlapping, US Gulf routes first.
  function declutterRouteLabels(items, obstacles = []) {
    const placed = obstacles.slice();
    items.slice().sort((a, b) => (b.focus ? 2 : b.us ? 1 : 0) - (a.focus ? 2 : a.us ? 1 : 0)).forEach(l => {
      if (l.x == null) return;
      // the label is turned to follow the line: use the screen box of the rotated label
      const hw0 = l.w / 2 + 4, hh0 = 9, t = (l.deg || 0) * Math.PI / 180;
      const hw = hw0 * Math.abs(Math.cos(t)) + hh0 * Math.abs(Math.sin(t));
      const hh = hw0 * Math.abs(Math.sin(t)) + hh0 * Math.abs(Math.cos(t));
      const box = [l.x - hw, l.y - hh, l.x + hw, l.y + hh];
      const hit = placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1]);
      l.el.style.visibility = hit ? 'hidden' : '';
      if (!hit) placed.push(box);
    });
  }


  // A point a fraction f of the way along a waypoint list, and the segment it's on.
  function along(wp, f) {
    const seg = wp.slice(1).map((p, i) => Math.hypot(p[0] - wp[i][0], p[1] - wp[i][1]));
    let at = seg.reduce((x, y) => x + y, 0) * f, i = 0;
    while (i < seg.length - 1 && at > seg[i]) { at -= seg[i]; i++; }
    const t = seg[i] ? at / seg[i] : 0, A = wp[i], B = wp[i + 1];
    return { pos: [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t], A, B };
  }
  const labelCount = wp => Math.max(1, Math.round(wp.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - wp[i][0], p[1] - wp[i][1]), 0) / 60));
  function addLabel(layer, id, wp, f, text, opts = {}) {
    const { pos, A, B } = along(wp, f);
    const m = L.marker(pos, { interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'route-lbl' + (opts.cls ? ' ' + opts.cls : ''), iconSize: [0, 0], html: `<span>${esc(text)}</span>` }) }).addTo(layer);
    routeLabels.push({ id, m, a: A, b: B, pos, us: !!opts.us, focus: !!opts.focus, w: text.length * 7 + 12 });
  }

  function styleRoute(id) {
    const o = lines[id]; if (!o) return;
    const on = id === hovered || id === emphasized;
    const faded = emphasized && !on;
    routeLabels.filter(l => l.id === id).forEach(l => { const el = l.m.getElement(); if (el) { el.classList.toggle('faded', !!faded); el.classList.toggle('hl', on); } });
    o.pls.forEach(pl => {
      pl.setStyle(on ? { weight: o.style.weight + (id === emphasized ? 4 : 3), opacity: 1 }
        : { weight: o.style.weight, opacity: faded ? o.style.opacity * 0.3 : o.style.opacity });
      if (on) pl.bringToFront();
    });
  }
  // Everything is drawn twice, at its own longitude and 360° west, so the Panama route
  // (whose longitudes run past -180 to reach Tokyo across the Pacific) meets an Asia marker.
  const OFFSETS = [0, -360];

  function init() {
    map = L.map('map', { zoomSnap: 0.25, worldCopyJump: false, minZoom: 2 });
    // No map tiles: CARTO's now need an API key. The land is drawn from land.js (Natural Earth),
    // the same outline as the globe, so it needs no key, works offline, and the two views match.
    map.attributionControl.addAttribution('Land: <a href="https://www.naturalearthdata.com/">Natural Earth</a>');
    // Wide enough to show the Panama route crossing the Pacific to Tokyo (-220°) and Qatar → Tokyo (140°).
    // (Set before drawing anything: Leaflet needs a view first.)
    map.fitBounds([[-40, -225], [58, 145]]);
    if (window.GLOBE_LAND) {
      const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      // Make each outline continuous across the date line (Russia runs past 180°), and skip
      // Antarctica, which wraps round the pole and smears across a flat map.
      const unwrap = ring => { let prev = ring[0][0], shift = 0;
        const out = ring.map(([lon, lat]) => { if (lon - prev > 180) shift -= 360; else if (prev - lon > 180) shift += 360; prev = lon; return [lon + shift, lat]; });
        const back = Math.min(...out.map(c => c[0])) < -180 ? 360 : 0;   // keep it starting inside -180..180
        return back ? out.map(([lon, lat]) => [lon + back, lat]) : out; };
      const land = window.GLOBE_LAND.filter(poly => Math.max(...poly[0].map(c => c[1])) > -60).map(poly => poly.map(unwrap));
      [0, -360].forEach(off => L.polygon(land.map(poly => poly.map(ring => ring.map(([lon, lat]) => [lat, lon + off]))),
        { color: css('--globe-coast'), weight: 0.8, fillColor: css('--globe-land'), fillOpacity: 1, interactive: false }).addTo(map).bringToBack());
    }
    routeLayer = L.layerGroup().addTo(map);
    focusLayer = L.layerGroup().addTo(map);
    labelLayer = L.layerGroup().addTo(map);
    placeLayer = L.layerGroup().addTo(map);
    shipLayer = L.layerGroup().addTo(map);
    // The clicked ship sits above every label (tooltips are at z 650), so it is never hidden.
    map.createPane('selship').style.zIndex = 700;
    map.on('zoomend moveend', declutter);
    // ships grow as you zoom in (zoom 2 = whole world)
    // ~1.25x per zoom step, capped at 2.2x so close-in ships stay neat
    const scaleShips = z => map.getContainer().style.setProperty('--shipscale',
      Math.max(1, Math.min(2.2, 1.05 * Math.pow(1.25, (z == null ? map.getZoom() : z) - 2))).toFixed(2));
    map.on('zoomanim', e => scaleShips(e.zoom));      // resize with the zoom animation, not after it
    map.on('zoomend', () => scaleShips()); scaleShips();

  }

  function label(at, html, cls, dir) {
    const offset = { left: [-10, 0], right: [10, 0], bottom: [0, 10], top: [0, -10] }[dir];
    return L.marker(at, { icon: L.divIcon({ className: '', iconSize: [0, 0] }), interactive: false, keyboard: false })
      .bindTooltip(html, { permanent: true, direction: dir, offset, className: 'lbl ' + cls });
  }

  init();

  return {
    // For the 2022 view (history.js): the Leaflet map itself, and hiding the live layers.
    leaflet() { return map; },
    live(on) {
      [routeLayer, focusLayer, labelLayer, placeLayer, shipLayer].forEach(l => (on ? l.addTo(map) : l.remove()));
      if (on) requestAnimationFrame(declutter);
    },
    // the map is laid out while hidden behind the globe, so place the labels again once it shows
    shown() { map.invalidateSize(); requestAnimationFrame(declutter); },
    setRoutes(list) {
      routeLayer.clearLayers();
      labelLayer.clearLayers();
      routeLabels = [];
      list.forEach(r => {
        const style = { color: r.color, weight: r.width, opacity: r.opacity,
                        dashArray: r.dashed === 'dot' ? '1 6' : r.dashed === 'long' ? '16 5' : r.dashed ? '8 7' : null, lineCap: r.dashed === 'dot' ? 'round' : 'butt' };
        // labels every ~35° of route, in a gap in the line
        if (r.label) {
          const n = labelCount(r.waypoints);
          for (let k = 0; k < n; k++) addLabel(labelLayer, r.id, r.waypoints, (k + 0.5) / n, r.label, { us: r.us });
        }
        const pls = [L.polyline(r.waypoints, style).bindTooltip(esc(r.tip || ''), { sticky: true }).addTo(routeLayer)];
        lines[r.id] = { pls, style, wp: r.waypoints };
      });
      Object.keys(lines).forEach(styleRoute);
      turnLabels();
    },
    setShips(list, onClick) {
      shipLayer.clearLayers();
      shipMarkers = [];
      OFFSETS.forEach(off => list.forEach(sh => {
        if (sh.estimated && sh.estTrack && sh.estTrack.length > 1) {
          L.polyline(sh.estTrack.map(([la, lo]) => [la, lo + off]),
            { color: sh.color, weight: sh.selected ? 4 : 3, opacity: 0.95, dashArray: '0.1 7', lineCap: 'round', interactive: false }).addTo(shipLayer);
          // hollow circle at the last real report, so the gap to the estimate shows even when it's short
          const [la0, lo0] = sh.estTrack[0];
          L.circleMarker([la0, lo0 + off], { radius: 5, color: sh.color, weight: 2, fillColor: '#0a1821', fillOpacity: 1, interactive: true })
            .bindTooltip('Last real position (AIS)').addTo(shipLayer);
        }
        if (sh.trail && sh.trail.length > 1) {
          L.polyline(sh.trail.concat(sh.estimated ? [] : [[sh.lat, sh.lon]]).map(([la, lo]) => [la, lo + off]),
            { color: sh.color, weight: sh.selected ? 3 : 2, opacity: 0.8, interactive: false }).addTo(shipLayer);
        }
        const icon = L.divIcon({
          className: '', iconSize: [0, 0],
          html: `<button type="button" class="g-ship${sh.selected ? ' sel' : ''}${sh.estimated ? ' est' : ''}" style="--c:${sh.color};--sz:${sh.size || 1};--hd:${sh.heading || 0}deg;--fx:${Math.sin((sh.heading || 0) * Math.PI / 180) > 0 ? -1 : 1}" aria-label="${esc(sh.title || sh.name)}" title="${esc(sh.title || sh.name)}">${HULL}</button><span class="ship-name${sh.selected ? ' sel' : ''}${sh.quiet ? ' quiet' : ''}">${esc(sh.name)}${sh.sub ? '<small>' + esc(sh.sub) + '</small>' : ''}</span>`,
        });
        const m = L.marker([sh.lat, sh.lon + off], { icon, keyboard: false, zIndexOffset: sh.selected ? 1000 : 0,
                                                     ...(sh.selected ? { pane: 'selship' } : {}) }).addTo(shipLayer);
        m.on('click', () => onClick && onClick(sh.mmsi));
        shipMarkers.push({ m, selected: sh.selected, nameW: sh.quiet ? 0 : Math.max(sh.name.length * (sh.selected ? 8.5 : 7.2), (sh.sub || '').length * 5.6) + 6,
                           nameH: sh.quiet ? 0 : sh.sub ? 28 : 16 });
      }));
      declutter();
    },
    // The open ship: best route bright green, current route dashed red with "CURRENT ROUTE" labels.
    focus(bestId, curId, colors, custom) {
      this.emphasize(bestId || curId || null);
      focusLayer.clearLayers();
      routeLabels = routeLabels.filter(l => !l.focus);
      const draw = (id, style) => {
        const o = custom && custom[id] ? { wp: custom[id] } : lines[id]; if (!o) return null;
        L.polyline(o.wp, { color: '#05121a', weight: style.weight + 3, opacity: 0.6, interactive: false }).addTo(focusLayer);
        L.polyline(o.wp, { ...style, interactive: false }).addTo(focusLayer);
        return o.wp;
      };
      if (bestId) {
        const wp = draw(bestId, { color: colors.best, weight: 5, opacity: 1 });
        if (wp) {
          const n = labelCount(wp);
          for (let k = 0; k < n; k++) [(k + 0.22) / n, (k + 0.78) / n].forEach(f => addLabel(focusLayer, bestId, wp, f, 'BEST ROUTE', { cls: 'best', focus: true }));
        }
      }
      if (curId && curId !== bestId) {
        const wp = draw(curId, { color: colors.current, weight: 4, opacity: 1, dashArray: '10 8' });
        if (wp) {
          const n = labelCount(wp);
          for (let k = 0; k < n; k++) [(k + 0.22) / n, (k + 0.78) / n].forEach(f => addLabel(focusLayer, curId, wp, f, 'CURRENT ROUTE', { cls: 'cur', focus: true }));
        }
      }
      turnLabels();
    },
    emphasize(id) {
      emphasized = id || null;
      Object.keys(lines).forEach(styleRoute);
    },
    // screen position of a point, on the copy of the world nearest the centre (app.js pins the open
    // ship's box beside it); on = inside the map
    project(lat, lon) {
      const c = map.getCenter().lng, p = map.latLngToContainerPoint([lat, lon + 360 * Math.round((c - lon) / 360)]), sz = map.getSize();
      return { x: p.x, y: p.y, on: p.x >= 0 && p.y >= 0 && p.x <= sz.x && p.y <= sz.y };
    },
    // shiftPx: land with the point that many pixels right of centre (negative: left), as Globe.flyTo
    flyTo(lat, lon, close, shiftPx = 0) {
      const z = Math.max(map.getZoom(), close ? 6.5 : 4);
      const cur = map.getCenter().lng;
      let at = L.latLng(lat, lon + 360 * Math.round((cur - lon) / 360));
      if (shiftPx) at = map.unproject(map.project(at, z).subtract([shiftPx, 0]), z);
      map.flyTo(at, z, { duration: 0.8 });
    },
    setPlaces(list, onClick) {
      placeLayer.clearLayers();
      OFFSETS.forEach(off => list.forEach(p => {
        const at = [p.lat, p.lon + off];
        if (p.dot === 'term') {
          L.circleMarker(at, { radius: 5, color: '#0a1821', weight: 1.5, fillColor: getComputedStyle(document.documentElement).getPropertyValue('--us').trim(), fillOpacity: 1 })
            .bindTooltip(esc(p.title || '')).addTo(placeLayer);
        } else if (p.dot && p.dot.startsWith('dest')) {
          const color = getComputedStyle(document.documentElement).getPropertyValue(p.dot.includes('eu') ? '--eu' : '--as').trim();
          L.circleMarker(at, { radius: 7, color, weight: 3, fillColor: '#0a1821', fillOpacity: 1, interactive: false }).addTo(placeLayer);
        }
        if (p.click) {
          // a clickable label (chokepoints): a button placed like the globe's labels
          const m = L.marker(at, { keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0],
            html: `<div class="g-lbl dir-${p.dir || 'right'}${p.far ? ' far' : ''}"><button type="button" class="lbl ${p.cls || ''}" title="${esc(p.title || '')}" aria-label="${esc(p.title || '')}"${p.busy ? ' disabled' : ''}>${p.html}</button></div>` }) }).addTo(placeLayer);
          m.on('click', () => onClick && onClick(p.click));
        } else if (p.html) label(at, p.html, p.cls || '', p.dir || 'right').addTo(placeLayer);
      }));
    },
    highlight(id, on) {
      const prev = hovered;
      hovered = on ? id : (hovered === id ? null : hovered);
      [prev, id].forEach(r => r && styleRoute(r));
    },
    flyToRoute(id) {
      const o = lines[id]; if (!o) return;
      map.flyToBounds(o.pls[0].getBounds(), { padding: [40, 40], duration: 0.8 });
    },
  };
})();

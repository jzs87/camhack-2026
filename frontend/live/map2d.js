/* The flat map view (Leaflet), the alternative to the globe. Same interface as Globe, so app.js
   draws both:  Flat.setRoutes([...]);  Flat.setPlaces([...]);  Flat.highlight(id, on);  Flat.flyToRoute(id).
   Dark CARTO tiles; if they can't load (no internet, or a preview build), it falls back to the land
   outline from land.js. */
const Flat = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let map, routeLayer, placeLayer;
  const lines = {};            // id -> {pls: [polyline], style}
  // Everything is drawn twice, at its own longitude and 360° west, so the Panama route
  // (whose longitudes run past -180 to reach Tokyo across the Pacific) meets an Asia marker.
  const OFFSETS = [0, -360];

  function init() {
    map = L.map('map', { zoomSnap: 0.25, worldCopyJump: false, minZoom: 2 });
    const tiles = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png', {
      subdomains: 'abcd', maxZoom: 10,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    }).addTo(map);
    tiles.once('tileerror', () => {
      map.removeLayer(tiles);
      if (!window.GLOBE_LAND) return;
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
    });
    // Wide enough to show the Panama route crossing the Pacific to Tokyo (-220°) and Qatar → Tokyo (140°).
    map.fitBounds([[-40, -225], [58, 145]]);
    routeLayer = L.layerGroup().addTo(map);
    placeLayer = L.layerGroup().addTo(map);
  }

  function label(at, html, cls, dir) {
    const offset = { left: [-10, 0], right: [10, 0], bottom: [0, 10], top: [0, -10] }[dir];
    return L.marker(at, { icon: L.divIcon({ className: '', iconSize: [0, 0] }), interactive: false, keyboard: false })
      .bindTooltip(html, { permanent: true, direction: dir, offset, className: 'lbl ' + cls });
  }

  init();

  return {
    shown() { map.invalidateSize(); },
    setRoutes(list) {
      routeLayer.clearLayers();
      list.forEach(r => {
        const style = { color: r.color, weight: r.width, opacity: r.opacity, dashArray: r.dashed ? '8 7' : null };
        const pls = [L.polyline(r.waypoints, style).bindTooltip(esc(r.tip || ''), { sticky: true }).addTo(routeLayer)];
        lines[r.id] = { pls, style };
      });
    },
    setPlaces(list) {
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
        if (p.html) label(at, p.html, p.cls || '', p.dir || 'right').addTo(placeLayer);
      }));
    },
    highlight(id, on) {
      const o = lines[id]; if (!o) return;
      o.pls.forEach(pl => on ? pl.setStyle({ weight: o.style.weight + 3, opacity: 1 }).bringToFront() : pl.setStyle(o.style));
    },
    flyToRoute(id) {
      const o = lines[id]; if (!o) return;
      map.flyToBounds(o.pls[0].getBounds(), { padding: [40, 40], duration: 0.8 });
    },
  };
})();

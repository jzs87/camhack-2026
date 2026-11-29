/* The live map: one 3D globe, seen at a tilt from low orbit so the horizon curves across the top.

   Drag to move around, scroll to zoom (zooming out levels the view to straight down),
   click a route in the side panel to fly to it.

   three.js (WebGL) is imported from its full CDN address. Route lines use three's Line2 add-ons
   (constant-width, dashed lines), which need the import map in index.html. Where the import map
   doesn't work (some embedded previews), the page falls back to its own simpler ribbon lines. The Earth's surface is drawn
   as shapes (not a picture, so it stays sharp zoomed in) in the page's own dark style from the land outline in land.js
   (Natural Earth, public domain).

   app.js uses:  await Globe.ready;  Globe.setRoutes([...]);  Globe.setPlaces([...]);  Globe.setShips([...], onClick);
                 Globe.emphasize(routeId | null);
                 Globe.highlight(id, on);  Globe.flyTo(lat, lon, alt);  Globe.flyToRoute(id). */
const Globe = (() => {
  const D2R = Math.PI / 180;
  const MAX_TILT = 52;                    // degrees from straight down, when zoomed in
  const view = { lat: 18, lon: -76, alt: 1.05 };   // alt: camera height in Earth radii
  const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
  let THREE, pxScale = 0.001, Line2 = null, LineMaterial = null, LineGeometry = null;
  let LineSegments2 = null, LineSegmentsGeometry = null, surfaceLines = [], pieces = [], softwareGL = false;
  let renderer, scene, camera, host, labelLayer, routeLabelLayer, shipLayer, w = 1, h = 1;
  let ships = [], trails = [], routeLabels = [], emphasized = null, hovered = null, focusLines = [], marks = [];
  let shipScale = null;
  let flight = null, frameHook = null, liveOn = true, nudgeY = 0;
  const routes = {};                      // id -> {line, under, style, mid}
  let labels = [];                        // {el, v: Vector3, dir}

  // Earth radius 1. Matches three's SphereGeometry texture layout: lon 0 at +X, lon 90°E at -Z.
  const toVec = (lat, lon, r = 1) => {
    const p = lat * D2R, l = lon * D2R;
    return new THREE.Vector3(r * Math.cos(p) * Math.cos(l), r * Math.sin(p), -r * Math.cos(p) * Math.sin(l));
  };
  const north = (lat, lon) => {
    const p = lat * D2R, l = lon * D2R;
    return new THREE.Vector3(-Math.sin(p) * Math.cos(l), Math.cos(p), Math.sin(p) * Math.sin(l));
  };
  const tiltFor = alt => MAX_TILT * Math.min(1, Math.max(0, (2.4 - alt) / 1.8));

  function placeCamera() {
    const t = tiltFor(view.alt) * D2R;
    const P = toVec(view.lat, view.lon), n = P.clone().normalize(), N = north(view.lat, view.lon);
    camera.position.copy(P).addScaledVector(n, view.alt * Math.cos(t)).addScaledVector(N, -view.alt * Math.sin(t));
    camera.up.copy(N);
    camera.lookAt(P);
  }

  // The Earth's surface, drawn as shapes rather than a picture so it stays sharp at any zoom (like
  // the flat map): a plain sea sphere, a 10° grid, the land filled from land.js, and coastlines
  // a constant 1px wide. The sea sphere sits a hair below the land and is the only thing that
  // writes depth, so it hides the far side; the rest draw in a fixed order on top of it.
  const SEG = 0.04;                       // longest edge on the sphere (~2.3°): flat triangles sag at most 0.0002, under the sea's 0.0005
  const SEG2 = SEG * SEG;
  // squared straight-line distance between two [lon, lat] points on the unit sphere
  const chord2 = (p, q) => {
    const a = p[1] * D2R, b = q[1] * D2R;
    return 2 - 2 * (Math.cos(a) * Math.cos(b) * Math.cos((p[0] - q[0]) * D2R) + Math.sin(a) * Math.sin(b));
  };
  // An edge is split by its two end points alone (same answer from either side), so neighbouring
  // triangles always split a shared edge at the same point and the land has no cracks.
  const split = (p, q) => {
    if (p[0] > q[0] || (p[0] === q[0] && p[1] > q[1])) [p, q] = [q, p];
    return chord2(p, q) > SEG2 ? [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] : null;
  };
  function subdivide(a, b, c, out, depth = 0) {
    const ab = split(a, b), bc = split(b, c), ca = split(c, a);
    const n = !!ab + !!bc + !!ca;
    if (!n || depth > 24) { out.push(a, b, c); return; }
    const go = (x, y, z) => subdivide(x, y, z, out, depth + 1);
    if (n === 3) { go(a, ab, ca); go(ab, b, bc); go(ca, bc, c); go(ab, bc, ca); return; }
    // turn the triangle so its split edges come first, then cut into 2 or 3 pieces
    const [p, q, r, pq, qr] = ab && (bc || !ca) ? [a, b, c, ab, bc] : bc ? [b, c, a, bc, ca] : [c, a, b, ca, ab];
    if (n === 1) { go(p, pq, r); go(pq, q, r); return; }
    go(pq, q, qr); go(p, pq, qr); go(p, qr, r);
  }
  // Make a ring's longitudes continuous where it crosses the date line (Chukotka, Fiji); a ring
  // that goes all the way round (Antarctica) is closed over the pole.
  function unwrap(ring) {
    let prev = ring[0][0], shift = 0;
    const out = ring.map(([lon, lat]) => {
      if (lon - prev > 180) shift -= 360; else if (prev - lon > 180) shift += 360;
      prev = lon; return [lon + shift, lat];
    });
    // keep it starting inside -180..180, so holes (the Caspian in Eurasia) stay inside their outline
    if (out.reduce((m, c) => Math.min(m, c[0]), Infinity) < -180) out.forEach(c => { c[0] += 360; });
    const first = out[0], last = out[out.length - 1];
    if (Math.abs(last[0] - first[0]) > 180) {
      const pole = out.reduce((s, c) => s + c[1], 0) < 0 ? -90 : 90;
      out.push([last[0], pole], [first[0], pole]);
    }
    return out;
  }
  // Coastline segments, with long ones broken up so they follow the curve; none along the date
  // line or the pole, where the data cuts the land rather than meets the sea.
  function coastSegments(ring, out) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      if (Math.abs(p[1]) >= 89.99 && Math.abs(q[1]) >= 89.99) continue;
      if (p[0] === q[0] && Math.abs(Math.abs(p[0]) - 180) < 1e-6) continue;
      const n = Math.max(1, Math.ceil(Math.sqrt(chord2(p, q)) / SEG));
      for (let k = 0; k < n; k++) out.push(
        [p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n],
        [p[0] + (q[0] - p[0]) * (k + 1) / n, p[1] + (q[1] - p[1]) * (k + 1) / n]);
    }
  }
  // The surface is cut into 30° tiles, so only the tiles facing the camera are drawn (the far side
  // of the Earth, and everything off screen when zoomed in, costs nothing).
  const TILE = 30;
  const tileOf = (lon, lat) => Math.floor(((lon + 180) % 360 + 360) % 360 / TILE) + (360 / TILE) * Math.min(180 / TILE - 1, Math.floor((lat + 90) / TILE));
  const byTile = (items, size) => {          // items: flat list of [lon, lat], `size` per piece
    const out = new Map();
    for (let i = 0; i < items.length; i += size) {
      let lon = 0, lat = 0;
      for (let k = 0; k < size; k++) { lon += items[i + k][0]; lat += items[i + k][1]; }
      const t = tileOf(lon / size, lat / size);
      if (!out.has(t)) out.set(t, []);
      const list = out.get(t);
      for (let k = 0; k < size; k++) list.push(items[i + k]);
    }
    return [...out.values()];
  };
  // remember where a piece sits: its centre and how far it reaches (angle), to test it against the horizon
  function addPiece(obj, pos, order) {
    const c = new THREE.Vector3();
    for (let i = 0; i < pos.length; i += 3) { c.x += pos[i]; c.y += pos[i + 1]; c.z += pos[i + 2]; }
    c.normalize();
    let minDot = 1;
    for (let i = 0; i < pos.length; i += 3) minDot = Math.min(minDot, c.x * pos[i] + c.y * pos[i + 1] + c.z * pos[i + 2]);
    obj.renderOrder = order;
    scene.add(obj);
    pieces.push({ obj, c, r: Math.acos(Math.max(-1, Math.min(1, minDot))) });
  }
  function cullSurface() {
    const d = camera.position.length(), dir = camera.position.clone().divideScalar(d);
    const horizon = Math.acos(Math.min(1, 1 / d));
    pieces.forEach(p => { p.obj.visible = Math.acos(Math.max(-1, Math.min(1, p.c.dot(dir)))) - p.r < horizon + 0.05; });
  }
  const vec3s = pts => { const pos = new Float32Array(pts.length * 3); pts.forEach((c, i) => { const v = toVec(c[1], c[0]); pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z; }); return pos; };
  // [[lon, lat], ...] point pairs -> 1px lines (Line2's version when loaded, else plain GL lines)
  function earthLines(pairs, color, order) {
    byTile(pairs, 2).forEach(list => {
      const pos = vec3s(list);
      let line;
      if (LineSegments2 && !softwareGL) {
        const g = new LineSegmentsGeometry(); g.setPositions(pos);
        const m = new LineMaterial({ color, linewidth: 1, depthWrite: false });
        m.resolution.set(w, h);
        line = new LineSegments2(g, m);
      } else {
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        line = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthWrite: false }));
      }
      surfaceLines.push(line);
      addPiece(line, pos, order);
    });
  }
  function earth() {
    const css = n => new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue(n).trim());
    const lin = c => c.clone().convertSRGBToLinear();
    const sea = css('--globe-sea');
    const ocean = new THREE.Mesh(new THREE.SphereGeometry(0.9995, 192, 128), new THREE.MeshBasicMaterial({ color: lin(sea) }));
    ocean.renderOrder = -10;
    scene.add(ocean);

    // 10° grid, faint (the grid colour 70% over the sea), under the land
    const grid = [];
    for (let lon = -180; lon < 180; lon += 10) for (let lat = -90; lat < 90; lat++) grid.push([lon, lat], [lon, lat + 1]);
    for (let lat = -80; lat <= 80; lat += 10) for (let lon = -180; lon < 180; lon++) grid.push([lon, lat], [lon + 1, lat]);
    earthLines(grid, lin(sea.clone().lerp(css('--line'), 0.7)), -9);

    // land: each outline cut into triangles flat (lon, lat), then the triangles split until small
    // enough to sit on the curve
    const tri = [], coast = [];
    (window.GLOBE_LAND || []).forEach(poly => {
      const rings = poly.map(unwrap);
      rings.forEach(r => coastSegments(r, coast));
      const v2 = rings.map(r => r.map(([x, y]) => new THREE.Vector2(x, y)));
      const idx = THREE.ShapeUtils.triangulateShape(v2[0], v2.slice(1));
      const pts = v2.flat();          // triangulateShape drops repeated end points from v2 first
      idx.forEach(([i, j, k]) => subdivide([pts[i].x, pts[i].y], [pts[j].x, pts[j].y], [pts[k].x, pts[k].y], tri));
    });
    const landMat = new THREE.MeshBasicMaterial({ color: lin(css('--globe-land')), side: THREE.DoubleSide, depthWrite: false });
    byTile(tri, 3).forEach(list => {
      // one vertex per point, shared by the triangles round it
      const seen = new Map(), pts = [], index = new Uint32Array(list.length);
      list.forEach((c, i) => {
        const k = c[0] + ',' + c[1];
        let n = seen.get(k);
        if (n === undefined) { n = pts.length; pts.push(c); seen.set(k, n); }
        index[i] = n;
      });
      const pos = vec3s(pts), g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(index, 1));
      addPiece(new THREE.Mesh(g, landMat), pos, -8);
    });

    earthLines(coast, lin(css('--globe-coast')), -7);
  }

  // The route files are drawn as straight lines on a flat map; follow the same path on the globe
  // by adding a point every ~1° of latitude or longitude. Lifted slightly off the surface.
  const labelCount = pts => { let len = 0; pts.forEach((p, i) => { if (i) len += p.distanceTo(pts[i - 1]); }); return Math.max(1, Math.round(len / 0.6)); };

  function routePoints(waypoints) {
    const out = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const [la1, lo1] = waypoints[i], [la2, lo2] = waypoints[i + 1];
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(la2 - la1), Math.abs(lo2 - lo1))));
      for (let k = 0; k < n; k++) out.push(toVec(la1 + (la2 - la1) * k / n, lo1 + (lo2 - lo1) * k / n, 1.003));
    }
    const [la, lo] = waypoints[waypoints.length - 1];
    out.push(toVec(la, lo, 1.003));
    return out;
  }

  // Route lines with the Line2 add-ons: constant width in pixels all the way to the horizon.
  function makeLine2(points, { color, width, opacity, dashed }, order) {
    const g = new LineGeometry();
    g.setPositions(points.flatMap(p => [p.x, p.y, p.z]));
    const dot = dashed === 'dot', long = dashed === 'long';
    const m = new LineMaterial({ color: new THREE.Color(color).convertSRGBToLinear(), linewidth: width, transparent: true,
                                 opacity, dashed: !!dashed, dashSize: dot ? 0.004 : long ? 0.03 : 0.018,
                                 gapSize: dot ? 0.009 : long ? 0.008 : 0.014, depthWrite: false });
    m.resolution.set(w, h);
    const line = new Line2(g, m);
    if (dashed) line.computeLineDistances();
    line.renderOrder = order;
    scene.add(line);
    return line;
  }
  // Line width, opacity and screen size, for either kind of line.
  const setWidth = (line, v) => { if (line.material.uniforms.uWidth) line.material.uniforms.uWidth.value = v; else line.material.linewidth = v; };
  const setOpacity = (line, v) => { if (line.material.uniforms.uOpacity) line.material.uniforms.uOpacity.value = v; else line.material.opacity = v; };
  const setScreen = line => { if (line.material.uniforms.uPx) line.material.uniforms.uPx.value = pxScale; else line.material.resolution.set(w, h); };

  // Fallback route lines: a ribbon lying on the surface whose width is set in screen pixels, so lines stay
  // the same thickness at any zoom. Dashes are measured along the route.
  // They test against the Earth (so the far side is hidden) but not against each other, and draw
  // in a fixed order: dark outlines first, then the coloured lines on top.
  function makeLine(points, style, order) {
    if (Line2) return makeLine2(points, style, order);
    const { color, width, opacity, dashed } = style;
    const n = points.length, pos = [], off = [], side = [], dist = [], idx = [];
    let d = 0;
    for (let i = 0; i < n; i++) {
      const p = points[i];
      if (i) d += p.distanceTo(points[i - 1]);
      const t = points[Math.min(n - 1, i + 1)].clone().sub(points[Math.max(0, i - 1)]).normalize();
      const o = new THREE.Vector3().crossVectors(t, p.clone().normalize()).normalize();
      for (const s of [-1, 1]) { pos.push(p.x, p.y, p.z); off.push(o.x, o.y, o.z); side.push(s); dist.push(d); }
      if (i < n - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('off', new THREE.Float32BufferAttribute(off, 3));
    g.setAttribute('side', new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute('dist', new THREE.Float32BufferAttribute(dist, 1));
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uWidth: { value: width },
                  uPx: { value: pxScale }, uDash: { value: dashed === 'long' ? 3 : dashed === 'dot' ? 2 : dashed ? 1 : 0 } },
      vertexShader: `attribute vec3 off; attribute float side; attribute float dist;
        uniform float uWidth; uniform float uPx; varying float vSide; varying float vDist;
        void main() {
          float d = distance(cameraPosition, position);
          vec3 p = position + off * side * (uWidth + 1.5) * 0.5 * d * uPx;
          vSide = side; vDist = dist;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOpacity; uniform float uDash; uniform float uWidth;
        varying float vSide; varying float vDist;
        void main() {
          if (uDash > 2.5 && mod(vDist, 0.038) > 0.030) discard;
          if (uDash > 1.5 && uDash < 2.5 && mod(vDist, 0.013) > 0.004) discard;
          if (uDash > 0.5 && uDash < 1.5 && mod(vDist, 0.032) > 0.018) discard;
          float edge = 1.5 / (uWidth + 1.5);
          float a = 1.0 - smoothstep(1.0 - edge, 1.0, abs(vSide));
          gl_FragColor = vec4(uColor, uOpacity * a);
        }`,
    });
    const line = new THREE.Mesh(g, m);
    line.renderOrder = order;
    line.frustumCulled = false;
    scene.add(line);
    return line;
  }

  function atmosphere() {
    // soft blue halo around the limb
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN; varying vec3 vP;
        void main() { vN = normalize(normalMatrix * normal); vec4 p = modelViewMatrix * vec4(position, 1.0); vP = p.xyz; gl_Position = projectionMatrix * p; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vP;
        void main() { float d = dot(vN, normalize(-vP)); float i = pow(clamp(-d, 0.0, 1.0), 2.2) * 1.6;
          gl_FragColor = vec4(0.36, 0.78, 0.89, 1.0) * i * 0.45; }`,
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.06, 96, 96), mat));
    // thin bright rim on the Earth itself
    const rim = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN; varying vec3 vP;
        void main() { vN = normalize(normalMatrix * normal); vec4 p = modelViewMatrix * vec4(position, 1.0); vP = p.xyz; gl_Position = projectionMatrix * p; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vP;
        void main() { float f = pow(1.0 - max(dot(vN, normalize(-vP)), 0.0), 3.0);
          gl_FragColor = vec4(0.36, 0.78, 0.89, 1.0) * f * 0.35; }`,
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.002, 96, 96), rim));
  }

  function resize() {
    const r = host.getBoundingClientRect();
    w = Math.max(1, r.width); h = Math.max(1, r.height);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    if (nudgeY) camera.setViewOffset(w, h, 0, nudgeY, w, h); else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    // world units per screen pixel, per unit of distance from the camera
    pxScale = 2 * Math.tan(camera.fov * D2R / 2) / h;
    Object.values(routes).forEach(o => { setScreen(o.line); setScreen(o.under); });
    surfaceLines.forEach(l => l.material.resolution && l.material.resolution.set(w, h));
  }

  const tmp = () => new THREE.Vector3();
  const HULL = '<svg class="hull" viewBox="0 0 48 22" aria-hidden="true"><path class="dm" d="M16.2 14.4 A3.3 3.3 0 0 1 22.8 14.4Z"/><path class="dm" d="M23.2 14.4 A3.3 3.3 0 0 1 29.8 14.4Z"/><path class="dm" d="M30.2 14.4 A3.3 3.3 0 0 1 36.8 14.4Z"/><path class="h" d="M1 12 H11 Q13 12 14.5 13.6 Q15.6 14.8 17.5 14.8 H37.5 Q38.8 14.8 39.6 13.6 Q40.4 12.4 41.8 12.4 H47 L45.2 20.6 H5.2 Z"/><path class="tw" d="M37.4 13.6V6.2H43.6V12Z"/><rect class="tw" x="39.6" y="3.4" width="1" height="2.8"/><rect class="tw" x="41.4" y="2.2" width="1.1" height="4"/><rect class="wn" x="38.4" y="7.3" width="1.6" height="1.4"/><rect class="wn" x="41" y="7.3" width="1.6" height="1.4"/><rect class="wn" x="38.4" y="10" width="1.1" height="1"/><rect class="wn" x="40" y="10" width="1.1" height="1"/><rect class="wn" x="41.6" y="10" width="1.1" height="1"/></svg>';
  function placeLabels() {
    const cam = camera.position, v = tmp(), a = tmp();
    labels.concat(marks, ships, routeLabels).forEach(lb => {
      // on the near side of the globe? (a surface point is visible when n·camera > 1)
      const facing = lb.v.clone().normalize().dot(cam) > 1.02;
      v.copy(lb.v).project(camera);
      const on = facing && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      lb.el.style.display = on ? '' : 'none';
      if (!on) return;
      const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h;
      lb.el.style.transform = `translate(${x}px, ${y}px)`;
      lb.x = x; lb.y = y; lb.on = true;
      if (lb.ahead && lb.turn) {
        // the screen direction from this point towards `ahead` (ship heading, or along the route)
        a.copy(lb.ahead).project(camera);
        let deg = Math.atan2((1 - a.y) / 2 * h - y, (a.x + 1) / 2 * w - x) * 180 / Math.PI;
        if (lb.turn === 'hull') deg += 90;
        else if (deg > 90 || deg < -90) deg += 180;          // keep route text the right way up
        lb.rot.style.setProperty(lb.turn === 'hull' ? '--hd' : '--ang', deg + 'deg');
        lb.deg = deg;
        // side-view boats face east or west: drawn bow-left, so mirror when heading east on screen
        if (lb.turn === 'hull') lb.rot.style.setProperty('--fx', Math.sin(deg * Math.PI / 180) > 0 ? -1 : 1);
      }
    });
    const vis = ships.filter(s => s.el.style.display !== 'none');
    spreadShips(vis, +shipScale || 1);
    vis.forEach(s => { s.x += s.dx; s.y += s.dy; s.el.style.transform = `translate(${s.x}px, ${s.y}px)`; });
    // ship names and route labels keep clear of the place labels (chokepoint buttons above all)
    const obstacles = labelBoxes(labelLayer, '.lbl');
    const taken = placeNames(ships.filter(s => s.el.style.display !== 'none'), obstacles);
    routeLabels.forEach(l => { if (l.el.style.display === 'none') l.x = null; });
    declutterRouteLabels(routeLabels, taken);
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
    const k = +shipScale || 1;   // ships grow with zoom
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

  // Labels along a route at fractions of its length, turned to follow it, in a gap in the line.
  function addRouteLabels(id, pts, text, fracs, opts = {}) {
    let len = 0;
    const cum = pts.map((p, i) => (len += i ? p.distanceTo(pts[i - 1]) : 0));
    fracs.forEach(f => {
      let i = cum.findIndex(c => c >= len * f);
      if (i < 0) i = pts.length - 1;
      i = Math.max(1, i);
      const el = document.createElement('div');
      el.className = 'route-lbl' + (opts.cls ? ' ' + opts.cls : '');
      el.innerHTML = '<span></span>';
      el.firstChild.textContent = text;
      routeLabelLayer.appendChild(el);
      routeLabels.push({ id, el, rot: el.firstChild, turn: 'route', v: pts[i - 1].clone(), ahead: pts[Math.min(pts.length - 1, i + 2)].clone(),
                         us: !!opts.us, focus: !!opts.focus, w: text.length * 7 + 12 });
    });
    return len;
  }

  // Route styles: the normal look, a highlight on hover, and one route picked out (the
  // selected ship's best route) with the rest faded.
  function styleRoute(id) {
    const o = routes[id]; if (!o) return;
    const on = id === hovered || id === emphasized;
    const faded = emphasized && !on;
    routeLabels.filter(l => l.id === id).forEach(l => { l.el.classList.toggle('faded', !!faded); l.el.classList.toggle('hl', on); });
    const width = on ? o.style.width + (id === emphasized ? 4 : 3) : o.style.width;
    setWidth(o.line, width);
    setWidth(o.under, width + 3);
    setOpacity(o.line, on ? 1 : faded ? o.style.opacity * 0.3 : o.style.opacity);
    setOpacity(o.under, faded ? 0.2 : 0.55);
  }

  // history views: live routes and ships stay hidden even when app.js redraws them
  function hideLive() {
    Object.values(routes).forEach(o => { o.line.visible = false; o.under.visible = false; });
    trails.concat(focusLines).forEach(l => { l.visible = false; });
    [labelLayer, routeLabelLayer, shipLayer].forEach(l => { l.style.visibility = 'hidden'; });
  }

  function tick(now) {
    if (flight) {
      const k = Math.min(1, (now - flight.t0) / flight.ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      // fly up and back down when going far
      const hop = Math.sin(Math.PI * k) * flight.hop;
      view.lat = flight.from.lat + (flight.to.lat - flight.from.lat) * e;
      view.lon = flight.from.lon + (flight.to.lon - flight.from.lon) * e;
      view.alt = flight.from.alt + (flight.to.alt - flight.from.alt) * e + hop;
      if (k >= 1) flight = null;
    }
    placeCamera();
    // ships grow as you zoom in (alt = camera height in Earth radii; 1.05 is the opening view)
    const sc = Math.max(1, Math.min(2.2, 1.3 * Math.pow(1.05 / view.alt, 0.55))).toFixed(2);
    if (sc !== shipScale) { shipScale = sc; host.style.setProperty('--shipscale', sc); }
    // nothing to draw while the flat map is showing instead
    if (getComputedStyle(host).visibility !== 'hidden') {
      cullSurface();
      renderer.render(scene, camera);
      if (!liveOn) hideLive();
      placeLabels();
    }
    if (frameHook) frameHook();
    requestAnimationFrame(tick);
  }

  function controls() {
    let drag = null;
    host.addEventListener('pointerdown', e => {
      if (e.target.closest('.g-lbl')) return;
      drag = { x: e.clientX, y: e.clientY }; flight = null;
      host.setPointerCapture(e.pointerId); host.classList.add('grabbing');
    });
    host.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
      const k = view.alt * 75 / h;                       // degrees per pixel
      view.lat = Math.max(-72, Math.min(72, view.lat + dy * k));
      view.lon -= dx * k / Math.max(0.3, Math.cos(view.lat * D2R));
    });
    const end = () => { drag = null; host.classList.remove('grabbing'); };
    host.addEventListener('pointerup', end);
    host.addEventListener('pointercancel', end);
    // + / − buttons: zoom in or out by the same step as a scroll notch or two
    host.querySelectorAll('.gzoom button').forEach(b => {
      b.addEventListener('pointerdown', e => e.stopPropagation());
      b.addEventListener('click', e => {
        e.stopPropagation();
        const to = Math.max(0.18, Math.min(4, view.alt * (b.dataset.zoom === 'in' ? 0.7 : 1 / 0.7)));
        flight = { t0: performance.now(), ms: 350, from: { ...view }, to: { ...view, alt: to }, hop: 0 };
      });
    });
    host.addEventListener('wheel', e => {
      e.preventDefault(); flight = null;
      view.alt = Math.max(0.18, Math.min(4, view.alt * Math.exp(e.deltaY * 0.0012)));
    }, { passive: false });
  }

  async function init() {
    host = document.getElementById('globe');
    THREE = await import(THREE_URL);
    try {
      ({ Line2 } = await import('three/addons/lines/Line2.js'));
      ({ LineMaterial } = await import('three/addons/lines/LineMaterial.js'));
      ({ LineGeometry } = await import('three/addons/lines/LineGeometry.js'));
      ({ LineSegments2 } = await import('three/addons/lines/LineSegments2.js'));
      ({ LineSegmentsGeometry } = await import('three/addons/lines/LineSegmentsGeometry.js'));
    } catch (e) {
      Line2 = null; LineSegments2 = null;
      console.info('Line2 add-ons unavailable here; using simple route lines.', e.message);
    }
    // Colours go to our own shaders as written in style.css (no colour-space conversion).
    THREE.ColorManagement.enabled = false;

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Without a graphics card (software WebGL) the 1px-wide add-on lines are slow: use plain GL lines for the coasts and grid.
    try {
      const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
      softwareGL = /swiftshader|llvmpipe|software|basic render/i.test(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '');
    } catch (e) { softwareGL = false; }
    host.appendChild(renderer.domElement);
    labelLayer = document.createElement('div');
    labelLayer.className = 'g-labels';
    host.appendChild(labelLayer);
    routeLabelLayer = document.createElement('div');
    routeLabelLayer.className = 'g-labels';
    host.insertBefore(routeLabelLayer, labelLayer);
    shipLayer = document.createElement('div');
    shipLayer.className = 'g-labels g-ships';
    host.appendChild(shipLayer);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(42, 1, 0.005, 200);

    earth();
    atmosphere();

    controls();
    new ResizeObserver(resize).observe(host);
    resize();
    requestAnimationFrame(tick);
  }

  const ready = init();

  return {
    ready,
    // For the 2022/2026 views (history.js): screen position of a point, a callback after each frame,
    // and hiding the live routes, ships and labels.
    project(lat, lon) {
      if (!camera) return { x: 0, y: 0, on: false };
      const p = toVec(lat, lon, 1.003), on = p.clone().normalize().dot(camera.position) > 1.02;
      p.project(camera);
      return { x: (p.x + 1) / 2 * w, y: (1 - p.y) / 2 * h, on: on && p.z < 1 };
    },
    onFrame(fn) { frameHook = fn || null; },
    // move the globe up the screen by px (history views keep it clear of the bottom chart)
    nudge(px) { nudgeY = px || 0; if (camera) resize(); },
    live(on) {
      liveOn = on;
      if (!scene) return;
      Object.values(routes).forEach(o => { o.line.visible = on; o.under.visible = on; });
      trails.concat(focusLines).forEach(l => { l.visible = on; });
      [labelLayer, routeLabelLayer, shipLayer].forEach(l => { l.style.visibility = on ? '' : 'hidden'; });
    },
    // [{id, waypoints: [[lat, lon], ...], color, width, opacity, dashed}]
    setRoutes(list) {
      Object.values(routes).forEach(o => { scene.remove(o.line); scene.remove(o.under); });
      routeLabels.forEach(l => l.el.remove());
      routeLabels = [];
      list.forEach(r => {
        const pts = routePoints(r.waypoints);
        // a label every ~35° along the route, in a gap: the label's background is the sea
        if (r.label) {
          const n = labelCount(pts);
          addRouteLabels(r.id, pts, r.label, [...Array(n).keys()].map(k => (k + 0.5) / n), { us: r.us });
        }
        const under = makeLine(pts, { color: 0x05121a, width: r.width + 3, opacity: 0.55 }, 1);
        const line = makeLine(pts, r, 2);
        routes[r.id] = { line, under, style: r, mid: r.waypoints[Math.floor(r.waypoints.length / 2)] };
      });
      Object.keys(routes).forEach(styleRoute);
    },
    // [{mmsi, name, lat, lon, heading, trail: [[lat, lon], ...], color, dim, watch, selected, title}]
    setShips(list, onClick) {
      shipLayer.innerHTML = '';
      trails.forEach(t => scene.remove(t));
      trails = [];
      // hollow circle at each estimated ship's last real report
      marks = list.filter(sh => sh.estimated && sh.estTrack && sh.estTrack.length > 1).map(sh => {
        const el = document.createElement('div');
        el.className = 'g-lbl';
        el.innerHTML = `<i class="last-seen" style="--c:${sh.color}" title="Last real position (AIS)"></i>`;
        shipLayer.appendChild(el);
        return { el, v: toVec(sh.estTrack[0][0], sh.estTrack[0][1], 1.003) };
      });
      ships = list.map(sh => {
        const el = document.createElement('div');
        el.className = 'g-lbl';
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `g-ship${sh.selected ? ' sel' : ''}${sh.estimated ? ' est' : ''}`;
        b.style.setProperty('--c', sh.color);
        if (sh.size) b.style.setProperty('--sz', sh.size);
        b.title = sh.title || sh.name;
        b.setAttribute('aria-label', sh.title || sh.name);
        b.innerHTML = HULL;
        b.addEventListener('click', e => { e.stopPropagation(); onClick && onClick(sh.mmsi); });
        el.appendChild(b);
        const nm = document.createElement('span');
        nm.className = 'ship-name' + (sh.selected ? ' sel' : '') + (sh.quiet ? ' quiet' : '');
        nm.textContent = sh.name;
        if (sh.sub) { const sm = document.createElement('small'); sm.textContent = sh.sub; nm.appendChild(sm); }
        el.appendChild(nm);
        shipLayer.appendChild(el);
        // estimated: the real trail stops at the last report; the estimate is a dashed line on from there
        if (sh.estimated && sh.estTrack && sh.estTrack.length > 1) {
          trails.push(makeLine(routePoints(sh.estTrack), { color: sh.color, width: 2.5, opacity: 0.9, dashed: 'dot' }, 3));
        }
        if (sh.trail && sh.trail.length > 1) {
          const pts = sh.trail.map(([la, lo]) => toVec(la, lo, 1.003)).concat(sh.estimated ? [] : [toVec(sh.lat, sh.lon, 1.003)]);
          const t = makeLine(pts, { color: sh.color, width: sh.selected ? 3 : 2, opacity: 0.8 }, 3);
          trails.push(t);
        }
        // a point a little way along the heading, to turn the icon on screen
        const hd = (sh.heading || 0) * D2R;
        const ahead = toVec(sh.lat + 0.5 * Math.cos(hd), sh.lon + 0.5 * Math.sin(hd) / Math.max(0.2, Math.cos(sh.lat * D2R)), 1.003);
        return { el, v: toVec(sh.lat, sh.lon, 1.003), ahead, turn: 'hull', rot: b, name: nm,
                 nameW: sh.quiet ? 0 : Math.max(sh.name.length * (sh.selected ? 8.5 : 7.2), (sh.sub || '').length * 5.6) + 6,
                 nameH: sh.quiet ? 0 : sh.sub ? 28 : 16, selected: sh.selected };
      });
    },
    // The open ship: its best route bright green, the route it's on dashed red with "CURRENT ROUTE"
    // labels between the usual ones; other routes fade (emphasize).
    focus(bestId, curId, colors, custom) {
      this.emphasize(bestId || curId || null);
      focusLines.forEach(l => scene.remove(l));
      focusLines = [];
      routeLabels.filter(l => l.focus).forEach(l => l.el.remove());
      routeLabels = routeLabels.filter(l => !l.focus);
      const draw = (id, style) => {
        const wp = custom && custom[id] ? custom[id] : routes[id] && routes[id].style.waypoints; if (!wp) return null;
        const pts = routePoints(wp);
        focusLines.push(makeLine(pts, { color: 0x05121a, width: style.width + 3, opacity: 0.6 }, 4));
        focusLines.push(makeLine(pts, style, 5));
        return pts;
      };
      if (bestId) {
        const pts = draw(bestId, { color: colors.best, width: 5, opacity: 1 });
        if (pts) {
          const n = labelCount(pts), fr = [];
          for (let k = 0; k < n; k++) fr.push((k + 0.22) / n, (k + 0.78) / n);
          addRouteLabels(bestId, pts, 'BEST ROUTE', fr, { cls: 'best', focus: true });
        }
      }
      if (curId && curId !== bestId) {
        const pts = draw(curId, { color: colors.current, width: 4, opacity: 1, dashed: 'dash' });
        if (pts) {
          const n = labelCount(pts), fr = [];
          for (let k = 0; k < n; k++) fr.push((k + 0.22) / n, (k + 0.78) / n);
          addRouteLabels(curId, pts, 'CURRENT ROUTE', fr, { cls: 'cur', focus: true });
        }
      }
    },
    emphasize(id) {
      const prev = emphasized;
      emphasized = id || null;
      [prev, emphasized].forEach(r => r && styleRoute(r));
      if (!prev !== !emphasized) Object.keys(routes).forEach(styleRoute);
    },
    // [{lat, lon, html, cls, dir: 'top'|'bottom'|'left'|'right', dot: 'term'|'dest-eu'|...}]
    // p.click: the label is a button that calls onClick(p.click) (the chokepoint labels)
    setPlaces(list, onClick) {
      labelLayer.innerHTML = '';
      labels = list.map(p => {
        const el = document.createElement('div');
        el.className = `g-lbl dir-${p.dir || 'right'}${p.far ? ' far' : ''}`;
        const tag = p.click ? `button type="button"${p.busy ? ' disabled' : ''}` : 'span';
        el.innerHTML = (p.dot ? `<i class="g-dot ${p.dot}"></i>` : '') + (p.html ? `<${tag} class="lbl ${p.cls || ''}">${p.html}</${tag.split(' ')[0]}>` : '');
        if (p.click) {
          const b = el.querySelector('button');
          b.setAttribute('aria-label', p.title || p.html);
          b.addEventListener('click', e => { e.stopPropagation(); onClick && onClick(p.click); });
        }
        if (p.title) el.title = p.title;
        labelLayer.appendChild(el);
        return { el, v: toVec(p.lat, p.lon, 1.003) };
      });
    },
    highlight(id, on) {
      const prev = hovered;
      hovered = on ? id : (hovered === id ? null : hovered);
      [prev, id].forEach(r => r && styleRoute(r));
    },
    // shiftPx: land with the point that many pixels right of centre (negative: left), to leave room
    // beside it (app.js: the open ship's box). Degrees per pixel measured at the default height.
    flyTo(lat, lon, alt = view.alt, shiftPx = 0) {
      if (shiftPx) lon -= shiftPx * alt * 48 / ((host && host.clientHeight) || 800) / Math.max(0.3, Math.cos(lat * D2R));
      // go the short way round
      let dl = ((lon - view.lon) % 360 + 540) % 360 - 180;
      const dist = Math.hypot(lat - view.lat, dl);
      flight = { t0: performance.now(), ms: 900 + dist * 12, from: { ...view },
                 to: { lat, lon: view.lon + dl, alt }, hop: Math.min(1.6, dist / 60) };
    },
    flyToRoute(id) {
      const o = routes[id]; if (!o) return;
      this.flyTo(o.mid[0], o.mid[1], 1.5);
    },
  };
})();

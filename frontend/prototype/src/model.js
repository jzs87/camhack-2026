/* =====================================================================
   MODEL — pure functions, no DOM. Port-to-Python friendly.
   Everything in $/MMBtu, nautical miles, days, USD.
   ===================================================================== */
const Model = (() => {
  const R_NM = 3440.065; // earth radius in nautical miles
  const DAY = 86400000;

  function haversineNm(a, b) {
    const toR = d => d * Math.PI / 180;
    const dLat = toR(b[0] - a[0]), dLon = toR(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a[0])) * Math.cos(toR(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * R_NM * Math.asin(Math.sqrt(h));
  }

  function polylineNm(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += haversineNm(pts[i - 1], pts[i]);
    return d;
  }

  /* ---------- sea-lane graph ----------
     nodes: id -> {name, at:[lat,lon]}
     edges: {a, b, via:[[lat,lon]...], canal?:'panama'|'suez'}
     Edge distance = haversine along a -> via -> b. */
  function buildGraph(nodes, edges) {
    const adj = {};
    for (const id in nodes) adj[id] = [];
    edges.forEach((e, i) => {
      const fwd = [nodes[e.a].at, ...(e.via || []), nodes[e.b].at];
      const nm = e.nm || polylineNm(fwd);
      adj[e.a].push({ to: e.b, nm, pts: fwd, canal: e.canal || null, idx: i });
      adj[e.b].push({ to: e.a, nm, pts: fwd.slice().reverse(), canal: e.canal || null, idx: i });
    });
    return { nodes, adj };
  }

  // Dijkstra on time (days). closed = {panama:bool, suez:bool}
  function shortestPaths(graph, from, p, closed) {
    const dist = {}, prev = {}, done = {};
    for (const id in graph.nodes) dist[id] = Infinity;
    dist[from] = 0;
    for (;;) {
      let u = null;
      for (const id in dist) if (!done[id] && dist[id] < Infinity && (u === null || dist[id] < dist[u])) u = id;
      if (u === null) break;
      done[u] = true;
      for (const e of graph.adj[u]) {
        if (e.canal && closed[e.canal]) continue;
        const cost = e.nm / (p.speedKn * 24) + (e.canal ? p.canals[e.canal].waitDays : 0);
        if (dist[u] + cost < dist[e.to]) { dist[e.to] = dist[u] + cost; prev[e.to] = { from: u, edge: e }; }
      }
    }
    return { dist, prev };
  }

  // Unroll a node path into a route summary
  function routeTo(sp, to) {
    if (sp.dist[to] === Infinity) return null;
    const legs = [];
    let cur = to;
    while (sp.prev[cur]) { legs.unshift(sp.prev[cur].edge); cur = sp.prev[cur].from; }
    const nm = legs.reduce((s, e) => s + e.nm, 0);
    const canals = legs.filter(e => e.canal).map(e => e.canal);
    const pts = [];
    const nodesOnPath = [cur];
    legs.forEach((e, i) => { pts.push(...(i ? e.pts.slice(1) : e.pts)); nodesOnPath.push(e.to); });
    return { nm, canals, legs, pts, nodes: nodesOnPath };
  }

  function routeDays(route, p) {
    return route.nm / (p.speedKn * 24) + route.canals.reduce((s, c) => s + p.canals[c].waitDays, 0);
  }
  function routeCanalFees(route, p) {
    return route.canals.reduce((s, c) => s + p.canals[c].fee, 0);
  }

  /* ---------- prices ----------
     curve = [{date: ms, price}] sorted. Linear interpolation, flat beyond ends. */
  function priceAt(curve, t) {
    if (t <= curve[0].date) return curve[0].price;
    for (let i = 1; i < curve.length; i++) {
      if (t <= curve[i].date) {
        const a = curve[i - 1], b = curve[i];
        return a.price + (b.price - a.price) * (t - a.date) / (b.date - a.date);
      }
    }
    return curve[curve.length - 1].price;
  }

  /* ---------- ship position along its planned track ----------
     ship.track = {pts:[[lat,lon]...], nodes:[{i, id}] (index in pts where a graph node sits), cum:[nm...]} */
  // Make longitudes continuous (no jump at ±180) so maps draw across the Pacific.
  // If the line ends up east of 190°, shift it all west by 360° (display window ≈ -260…190).
  function unwrap(pts, refLon) {
    const out = [];
    let prev = refLon === undefined ? pts[0][1] : refLon;
    for (const [lat, lon0] of pts) {
      let lon = lon0;
      while (lon - prev > 180) lon -= 360;
      while (prev - lon > 180) lon += 360;
      out.push([lat, lon]); prev = lon;
    }
    if (refLon === undefined && Math.max(...out.map(p => p[1])) > 190) out.forEach(p => { p[1] -= 360; });
    return out;
  }

  function makeTrack(rawPts, nodeMarks) {
    const pts = unwrap(rawPts);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineNm(pts[i - 1], pts[i]));
    return { pts, nodes: nodeMarks, cum, nm: cum[cum.length - 1] };
  }

  function positionOnTrack(track, nmDone) {
    const d = Math.max(0, Math.min(track.nm, nmDone));
    let i = 1;
    while (i < track.cum.length - 1 && track.cum[i] < d) i++;
    const a = track.pts[i - 1], b = track.pts[i];
    const seg = track.cum[i] - track.cum[i - 1] || 1;
    const f = (d - track.cum[i - 1]) / seg;
    const at = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    const heading = Math.atan2((b[1] - a[1]) * Math.cos(at[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI;
    // nearest graph nodes behind and ahead (distance along track)
    let behind = null, ahead = null;
    for (const n of track.nodes) {
      const nd = track.cum[n.i];
      if (nd <= d) behind = { id: n.id, nm: d - nd };
      else if (!ahead) ahead = { id: n.id, nm: nd - d };
    }
    return { at, heading, segIndex: i, nmDone: d, nmLeft: track.nm - d, behind, ahead };
  }

  // Canals still ahead on the planned track (between consecutive node marks)
  function canalsAhead(track, graph, pos) {
    const out = [];
    for (let k = 1; k < track.nodes.length; k++) {
      const a = track.nodes[k - 1], b = track.nodes[k];
      if (track.cum[b.i] <= pos.nmDone) continue;
      const e = graph.adj[a.id].find(x => x.to === b.id);
      if (e && e.canal) out.push(e.canal);
    }
    return out;
  }

  // Polyline from the ship's current position to a destination option (via its graph entry node)
  function optionPath(track, pos, option) {
    const n = track.nodes.find(m => m.id === option.entry.id && Math.abs(track.cum[m.i] - pos.nmDone) - option.entry.nm < 1);
    const pts = [pos.at];
    if (n) {
      if (track.cum[n.i] > pos.nmDone) for (let i = pos.segIndex; i <= n.i; i++) pts.push(track.pts[i]);
      else for (let i = pos.segIndex - 1; i >= n.i; i--) pts.push(track.pts[i]);
    }
    return unwrap(pts.concat(option.route.pts.slice(1)), pos.at[1]);
  }

  /* ---------- evaluate one laden ship against every market ----------
     Returns an option per destination hub with netback ($/MMBtu of cargo on board). */
  function evaluateShip(ship, pos, ctx) {
    const { graph, hubs, curves, p, closed, now, mode } = ctx;
    const cargoNow = ship.cargoMMBtu * (1 - p.borPerDay / 100 * (now - ship.loadDate) / DAY);
    // entry points into the graph from the ship's current position
    const entries = [];
    if (pos.ahead) entries.push(pos.ahead);
    if (pos.behind) entries.push(pos.behind);
    const spByEntry = entries.map(e => ({ e, sp: shortestPaths(graph, e.id, p, closed) }));
    const homeSp = {};

    const options = hubs.map(hub => {
      let best = null;
      for (const { e, sp } of spByEntry) {
        const r = routeTo(sp, hub.node);
        if (!r) continue;
        const nm = e.nm + r.nm;
        const days = nm / (p.speedKn * 24) + r.canals.reduce((s, c) => s + p.canals[c].waitDays, 0);
        if (!best || days < best.days) best = { entry: e, route: r, nm, days };
      }
      if (!best) return { hub, reachable: false };

      const arrival = now + best.days * DAY;
      const spot = priceAt(curves[hub.market], now);
      const fwd = priceAt(curves[hub.market], arrival);
      const price = mode === 'spot' ? spot : fwd;
      const bolPct = p.borPerDay * best.days;
      const delivered = cargoNow * (1 - bolPct / 100);
      const revenue = delivered * (price - p.regasFee);

      let ballastDays = 0, ballastFees = 0;
      if (p.includeReturn) {
        homeSp[hub.node] = homeSp[hub.node] || shortestPaths(graph, hub.node, p, closed);
        const back = routeTo(homeSp[hub.node], ship.home);
        if (back) { ballastDays = routeDays(back, p); ballastFees = routeCanalFees(back, p); }
      }
      const dayRate = p.charterPerDay + p.fuelPerDay;
      const voyageCost = dayRate * (best.days + ballastDays) + routeCanalFees(best.route, p) + ballastFees + p.portFees;
      const value = revenue - voyageCost;
      return {
        hub, reachable: true, nm: best.nm, days: best.days, arrival, spot, fwd, price,
        bolPct, delivered, revenue, voyageCost, value,
        netback: value / cargoNow, costPerMMBtu: voyageCost / cargoNow,
        canals: best.route.canals, route: best.route, entry: best.entry, ballastDays,
      };
    });
    const ranked = options.filter(o => o.reachable).sort((a, b) => b.value - a.value);
    return { cargoNow, options, best: ranked[0] || null, second: ranked[1] || null };
  }

  /* ---------- fleet-level verdict for one ship ---------- */
  function assessShip(ship, ctx) {
    const elapsedDays = Math.max(0, (ctx.now - ship.trackStart) / DAY);
    const pos = positionOnTrack(ship.track, elapsedDays * ship.speedKn * 24);
    const out = { ship, pos };
    if (pos.nmLeft < 1) { out.state = 'arrived'; return out; }
    if (ship.status !== 'laden') { out.state = 'ballast'; return out; }

    const blocked = canalsAhead(ship.track, ctx.graph, pos).filter(c => ctx.closed[c]);
    const evalMode = evaluateShip(ship, pos, ctx);
    const evalOther = evaluateShip(ship, pos, { ...ctx, mode: ctx.mode === 'spot' ? 'futures' : 'spot' });
    const declared = evalMode.options.find(o => o.hub.id === ship.declared);
    const best = evalMode.best;
    const gapPerMMBtu = best && declared && declared.reachable ? best.netback - declared.netback : 0;
    const gapUsd = best && declared && declared.reachable ? best.value - declared.value : 0;
    const spotEval = ctx.mode === 'spot' ? evalMode : evalOther;
    const fwdEval = ctx.mode === 'spot' ? evalOther : evalMode;

    Object.assign(out, {
      eval: evalMode, spotEval, fwdEval, declared, best, gapPerMMBtu, gapUsd, blocked,
      spotBest: spotEval.best, fwdBest: fwdEval.best,
      spotFwdDisagree: !!(spotEval.best && fwdEval.best && spotEval.best.hub.id !== fwdEval.best.hub.id),
    });
    if (blocked.length) out.state = 'blocked';
    else if (best && best.hub.id !== ship.declared && gapPerMMBtu >= ctx.p.divertThreshold) out.state = 'divert';
    else out.state = 'ok';
    return out;
  }

  return { haversineNm, polylineNm, buildGraph, shortestPaths, routeTo, routeDays, priceAt,
           unwrap, makeTrack, positionOnTrack, optionPath, evaluateShip, assessShip, DAY };
})();
if (typeof module !== 'undefined') module.exports = Model;

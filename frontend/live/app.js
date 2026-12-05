/* Live mode: ships, routes and chokepoints on two views of the same data, the 3D globe
   (globe3d.js, the default) and a flat map (map2d.js), switched in the header.

   - Ships (GET /api/ships) are coloured by what the model thinks of where each one is heading.
     Only likely LNG carriers are shown, as small LNG-carrier icons pointing the way they're heading.
     Routes are light grey with a label in a gap every so often (EUROPE/USA, ASIA/USA · PANAMA);
     chokepoint labels are boxed in their state's colour. Panama and Hormuz ships are the
     "chokepoint watch".
   - Chokepoint buttons cycle open -> restricted -> closed (POST /api/routes); everything redraws.
   - Clicking a ship opens its box beside it on the map: netbacks best first (GET /api/recommendations),
     with the best route picked out on the map.
   Next step (see build plan): the "why" card from API.explain(). */
(() => {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const C = { eu: css('--eu'), as: css('--as'), us: css('--us'), closed: css('--closed'), restricted: css('--restricted'),
              open: css('--open'), bg: css('--bg'), agree: css('--agree'), disagree: css('--disagree'),
              undecided: css('--undecided'), outside: css('--outside'), blocked: css('--outside'), route: css('--route'), routeOpen: css('--route-open'), bestRoute: css('--best-route') };
  const DEST_CLS = { Europe: 'eu', Asia: 'as', Egypt: 'eg', 'South Asia': 'sa' };
  const destColor = d => css('--' + (DEST_CLS[d] || 'as'));
  const destCls = d => DEST_CLS[d] || '';
  // Tender markets (Egypt, South Asia): priced as estimates, only the pick for ships already heading there.
  const TENDER = new Set(['Egypt', 'South Asia']);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const routeName = r => r === 'Direct' ? 'Direct' : 'via ' + r;

  /* ---------- routes ---------- */
  // Four states per chokepoint (the backend's engine/routes.py): partial = partly restricted.
  const STATE_RANK = { open: 0, partial: 1, restricted: 2, closed: 3 };
  const NEXT_STATE = { open: 'partial', partial: 'restricted', restricted: 'closed', closed: 'open' };
  const STATE_LABEL = { open: 'open', partial: 'partly restricted', restricted: 'restricted', closed: 'closed' };
  let notes = {};                         // GET /api/route_notes
  // A route is as bad as its worst chokepoint.
  // Great-circle distance in nautical miles; longitudes past -180 (the Pacific crossing) normalised.
  const normLon = lon => ((lon + 540) % 360) - 180;
  function nm(a, b) {
    const R = 3440.065, t = Math.PI / 180;
    const la1 = a[0] * t, la2 = b[0] * t, dl = (normLon(b[1]) - normLon(a[1])) * t, dp = la2 - la1;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  // Index of a route's waypoint nearest to `pos` (as the backend's diversion joins a route), and the distance.
  function nearestWp(wp, pos) {
    let bi = 0, bd = Infinity;
    wp.forEach((p, i) => { const d = nm(pos, p); if (d < bd) { bd = d; bi = i; } });
    return { i: bi, d: bd };
  }
  // A ship's destination is unreachable when every US route to it is closed (e.g. Egypt's Ain Sokhna
  // with the Suez Canal closed): the model can't price it, so it's "blocked", not "disagrees".
  const isBlocked = s => {
    if (!s || !s.guessed_dest) return false;
    const to = lines.filter(r => r.origin === 'us_gulf' && r.dest === s.guessed_dest);
    return to.length > 0 && to.every(r => routeState(r, states) === 'closed');
  };
  const isRed = s => s.disagrees && !isBlocked(s);
  const routeState = (r, st) => r.chokepoints.reduce((w, c) => STATE_RANK[st[c]] > STATE_RANK[w] ? st[c] : w, 'open');

  let lines = [], states = {}, ships = [], selected = null, recs = null, why = null, busy = false;
  // the open ship's box on the map: its line to the ship, which side it sits on, the redraw loop
  const stage = document.querySelector('.stage'), leader = document.getElementById('calloutLine');
  let pinSide = null, pinRaf = 0;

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

  // All routes light grey. Restricted: dashed. Closed: faint and dotted. The chokepoint labels carry the colour.
  function routeStyle(r) {
    const st = routeState(r, states);
    const us = r.origin === 'us_gulf';
    const base = { color: C.route, width: us ? 2.5 : 2, opacity: us ? 0.85 : 0.5 };
    if (st === 'closed') return { ...base, opacity: 0.3, dashed: 'dot' };
    if (st === 'restricted') return { ...base, dashed: 'dash' };
    if (st === 'partial') return { ...base, color: C.routeOpen, dashed: 'long' };   // lighter dash than restricted
    return { ...base, color: C.routeOpen };         // open: a lighter shade
  }
  // "EUROPE/USA", "ASIA/USA · PANAMA": where the route goes / where it starts, plus the way if there's a choice.
  const routeLabel = r => `${r.dest === 'Europe' ? 'EUROPE' : r.dest === 'Asia' ? 'ASIA' : r.dest === 'South Asia' ? 'S.ASIA' : String(r.dest).toUpperCase()}/${r.origin === 'us_gulf' ? 'USA' : 'QATAR'}`
    + (r.route !== 'Direct' && lines.filter(x => x.origin === r.origin && x.dest === r.dest).length > 1 ? ' · ' + String(r.route).toUpperCase() : '');

  function drawRoutes() {
    const list = lines.map(r => ({ id: r.id, waypoints: r.waypoints, ...routeStyle(r), label: routeLabel(r), us: r.origin === 'us_gulf',
      tip: `${r.dest} ${r.route === 'Direct' ? 'direct' : 'via ' + r.route} · ${r.distance_nm.toLocaleString()} nm · ${routeState(r, states)}` }));
    views().forEach(v => v.setRoutes(list));
  }

  // The route line for a netback row: US Gulf routes, matched by destination and route.
  const lineFor = n => n && lines.find(r => r.origin === 'us_gulf' && r.dest === n.dest && r.route === n.route);
  // A ship heading into the Mediterranean for Europe: the US Gulf -> Gibraltar part of the Suez line,
  // then the European side of the Med to its terminal (MED_PORTS below).
  // Med-bound: seen by satellite on the Mediterranean route, or seen by AIS at Gibraltar sailing east
  // (into the Med) towards Europe.
  const medBound = s => !!s && ((s.satellite && String(s.satellite.route || '').startsWith('Mediterranean'))
    || (s.region === 'gibraltar' && s.guessed_dest === 'Europe' && s.heading != null && s.heading > 20 && s.heading < 160));
  // Mediterranean LNG terminals by the country code in the ship's AIS destination, each as a path from
  // the Strait of Gibraltar along the European side of the Med (drawing only: the model prices every
  // Europe cargo at TTF). Unknown country: towards Greece / Turkey, the Med's biggest LNG importers.
  const MED_GIB = [[35.95, -5.6], [36.4, -2.0]];
  const MED_WEST = [[37.6, 1.5], [38.3, 8.4]];               // past the Balearics, south of Sardinia
  const MED_SICILY = [[37.9, 11.6], [36.6, 15.4]];            // Sicily channel to the Ionian Sea
  const MED_PORTS = {
    ES: [[38.5, 0.6], [41.25, 2.2]],                                     // Barcelona
    FR: [[39.8, 4.2], [43.35, 4.85]],                                    // Fos-sur-Mer
    IT: [...MED_WEST, ...MED_SICILY, [38.6, 18.9], [40.6, 18.9], [42.4, 16.0], [44.45, 12.45]],   // Adriatic to Ravenna
    HR: [...MED_WEST, ...MED_SICILY, [38.6, 18.9], [40.6, 18.9], [43.2, 15.8], [45.2, 14.5]],    // Krk
    MT: [...MED_WEST, [37.7, 11.0], [35.85, 14.55]],                     // Malta (Delimara)
    GR: [...MED_WEST, ...MED_SICILY, [36.4, 21.5], [36.6, 23.3], [37.95, 23.45]],               // Revithoussa
    TR: [...MED_WEST, ...MED_SICILY, [36.4, 21.5], [36.2, 25.0], [38.8, 26.9]],                 // Aliaga
    CY: [...MED_WEST, ...MED_SICILY, [34.8, 25.0], [34.65, 32.9]],                               // Vasilikos
  };
  MED_PORTS.default = [...MED_WEST, ...MED_SICILY, [36.4, 21.5], [36.2, 25.0], [37.6, 26.0]];  // Aegean
  function medRoute(s) {
    if (!medBound(s)) return null;
    // the US Gulf -> Gibraltar part of the Suez line, then the European side of the Med
    const suez = lines.find(r => r.origin === 'us_gulf' && r.route === 'Suez');
    if (!suez || !suez.waypoints) return null;
    const gib = suez.waypoints.findIndex(([la, lo]) => Math.abs(la - 35.95) < 0.2 && Math.abs(lo + 5.6) < 0.2);
    const head = gib >= 0 ? suez.waypoints.slice(0, gib) : suez.waypoints.filter(([, lo]) => lo < -6);
    // country code: first two letters of the last leg ("IT RAV", "USSAB>ESBCN" -> IT, ES)
    const cc = String(s.declared_dest || '').toUpperCase().split('>').pop().replace(/[^A-Z]/g, '').slice(0, 2);
    return [...head, ...MED_GIB, ...(MED_PORTS[cc] || MED_PORTS.default)];
  }


  /* ---------- places ---------- */
  function drawPlaces() {
    const places = [];
    PLACES.terminals.filter(t => !t.qatar).forEach(t => places.push({ lat: t.at[0], lon: t.at[1], dot: 'term', title: t.name + (t.note ? ' · ' + t.note : '') }));
    // The US terminals sit within ~4° of each other: one group label, names on hover.
    places.push({ lat: 29.0, lon: -94.5, html: 'US Gulf terminals', cls: 'term', dir: 'left' });
    PLACES.destinations.forEach(d => {
      // tender markets only when the backend prices them (their routes are in /api/route_lines),
      // except `always` ones (Egypt), which stay on the map like Europe and Asia
      const priced = !d.tender || lines.some(r => r.dest === d.dest);
      if (!priced && !d.always) return;
      const cls = destCls(d.dest) || 'as';
      places.push({ lat: d.at[0], lon: d.at[1], dot: 'dest ' + cls,
                    // tender labels kept short so they clear the Suez and Hormuz labels; details on hover
                    html: !d.tender ? `${esc(d.dest)} · ${esc(d.hub)}` : priced ? `${esc(d.short || d.dest)} · EST PRICE` : esc(d.short || d.dest),
                    cls, dir: d.tender ? 'bottom' : 'top',
                    title: !priced ? `${d.dest} (${d.port}): not priced by this backend (update and restart it, or EXTRA_DESTINATIONS is 0).`
                      : d.tender ? `${d.dest} (${d.port}): tender market, priced at ${d.price} (estimate). Buys a limited number of cargoes, so it only counts for ships already heading there.` : undefined });
    });
    PLACES.chokepoints.forEach(c => {
      const st = states[c.id] || 'open';
      const note = notes[c.id] && notes[c.id].note;
      places.push({ lat: c.at[0], lon: c.at[1], html: `${esc(c.name)} · ${STATE_LABEL[st]}`, cls: 'choke ' + st, dir: c.dir || 'top', far: !!c.far,
                    click: c.id, title: `${note || c.name + ': ' + STATE_LABEL[st]}. Click to make it ${STATE_LABEL[NEXT_STATE[st]]}.`, busy });
    });
    views().forEach(v => v.setPlaces(places, cycleChoke));
  }

  /* ---------- ships ---------- */
  // What the model thinks of where a ship is heading.
  function verdict(s) {
    if (s.origin_unknown)
      return { key: 'outside', label: 'Origin unknown', note: `Near an Asian LNG import hub${s.declared_dest ? ` (AIS: "${s.declared_dest}")` : ''}. We can't tell where this cargo loaded, so the model doesn't judge it` };
    if (s.region === 'hormuz' || s.best_dest == null)
      return { key: 'outside', label: 'Outside the US model', note: s.region === 'hormuz' ? 'Qatari cargo near Hormuz: the model prices US cargoes only' : 'The model has no pick for this ship' };
    if (isBlocked(s)) {
      const shut = Object.entries(states).filter(([, st]) => st === 'closed').map(([c]) => (PLACES.chokepoints.find(p => p.id === c) || { name: c }).name);
      return { key: 'blocked', label: 'Blocked: destination unreachable',
               note: `Heading for ${s.guessed_dest}, which can't be reached with ${shut.join(' and ') || 'its route'} closed. It will have to wait or go elsewhere` };
    }
    if (!s.guessed_dest)
      return { key: 'undecided', label: 'No destination yet', note: `AIS destination "${s.declared_dest || 'blank'}": the cargo may not be sold yet` };
    if (s.disagrees)
      return { key: 'disagree', label: 'Model disagrees', note: `Heading for ${s.guessed_dest}; the model prefers ${s.best_dest}` };
    if (s.guessed_dest === s.best_dest)
      return { key: 'agree', label: 'Model agrees', note: `Heading for ${s.guessed_dest}, the model's pick too` };
    return { key: 'outside', label: 'Outside the model', note: `Heading for ${s.guessed_dest}; the model only prices Europe and Asia` };
  }
  // Where a ship is: the backend's region (the AIS watch areas in backend/ais_lng_test.py REGIONS).
  const REGION_NAMES = { us_gulf: 'US Gulf', panama: 'Panama Canal', hormuz: 'Strait of Hormuz',
    florida: 'Florida Strait', yucatan: 'Yucatán Channel', gibraltar: 'Strait of Gibraltar',
    channel: 'English Channel', cape: 'Cape of Good Hope',
    singapore: 'Singapore Strait', tokyo_bay: 'Tokyo Bay', osaka_bay: 'Osaka Bay', korea_south: 'South Korea',
    korea_west: 'Pyeongtaek / Incheon', taiwan: 'Taiwan', shanghai: 'Shanghai / Zhoushan' };
  const where = s => s.position === 'predicted' ? 'Seen by satellite' : s.position === 'estimated' ? 'Out of AIS range'
    : REGION_NAMES[s.region] || (s.region ? String(s.region).replace(/_/g, ' ') : 'At sea');
  // "predicted": out at sea, seen by satellite ~4 days ago (Global Fishing Watch) and moved on along its route
  const isPredicted = s => s.position === 'predicted';
  const isEstimated = s => s.position === 'estimated' || isPredicted(s);
  // "last seen 6h ago": against the clock when live; against the newest report in example data
  // (the example files are fixed in time, so the real clock would make every ship look days old).
  function lastSeen(s) {
    const at = s.last_seen && s.last_seen.at ? Date.parse(s.last_seen.at) : NaN;
    if (isNaN(at)) return 'last seen: unknown';
    const ref = API.isLive ? Date.now() : Math.max(...ships.map(x => Date.parse(x.updated)).filter(t => !isNaN(t)), at);
    const h = (ref - at) / 3.6e6;
    return `last seen ${h < 1 ? Math.max(1, Math.round(h * 60)) + 'min' : h >= 48 ? Math.round(h / 24) + 'd' : Math.round(h) + 'h'} ago`;
  }
  // How far the estimate has moved the ship since its last real report (nautical miles, along the track).
  function movedNm(track) {
    if (!track || track.length < 2) return 0;
    const R = 3440.065, rad = d => d * Math.PI / 180;
    let nm = 0;
    for (let i = 1; i < track.length; i++) {
      const [a, b] = [track[i - 1], track[i]];
      const dLa = rad(b[0] - a[0]), dLo = rad(b[1] - a[1]);
      const h = Math.sin(dLa / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLo / 2) ** 2;
      nm += 2 * R * Math.asin(Math.sqrt(h));
    }
    return nm;
  }
  const movedText = s => { const nm = movedNm(s.est_track); return nm < 1 ? 'under 1 nm' : `about ${nm < 20 ? Math.round(nm) : Math.round(nm / 5) * 5} nm`; };
  // Icon size follows the ship's cargo (from its AIS length and beam), gently: a 174k m3 standard
  // ship is 1, from 0.8 (small) to 1.2 (Q-Max). Square root so big ships don't dominate.
  function shipSize(s) {
    const m3 = s.cargo_m3;
    return m3 ? Math.min(1.2, Math.max(0.8, Math.sqrt(m3 / 174000))) : 1;
  }

  // "about 3.6 million MMBtu, ~174,000 m³ ship": the cargo the profit figures are for
  const cargoText = c => c ? `about ${(c.mmbtu / 1e6).toFixed(1)} million MMBtu, a ~${Math.round(c.m3 / 1000)},000 m³ ship${c.estimated ? ', size estimated from AIS' : ''}`
                           : 'one standard cargo, 3.6 million MMBtu';
  // "IMO 9xxxxxx · Marshall Islands flag · 295 m × 46 m · ~113,000 GT · 17.2 kn · 11.5 m deep (laden)"
  function shipFacts(s) {
    const i = s.info || {};
    const bits = [];
    if (i.imo) bits.push(`IMO ${i.imo}`);
    bits.push(`MMSI ${s.mmsi}`);
    if (i.flag) bits.push(`${i.flag} flag`);
    if (i.length_m) bits.push(i.beam_m ? `${i.length_m} m × ${i.beam_m} m` : `${i.length_estimated ? '~' : ''}${i.length_m} m long`);
    if (i.gt) bits.push(`~${Math.round(i.gt).toLocaleString('en-GB')} GT`);
    if (i.speed_kn != null) bits.push(`${i.speed_kn} kn${isPredicted(s) ? ' (estimated)' : ''}`);
    if (i.draught_m) bits.push(`${i.draught_m} m deep${i.draught_m >= 10.5 ? ' (laden)' : ' (likely empty)'}`);
    if (i.eta) bits.push(`ETA ${String(i.eta).slice(0, 16).replace('T', ' ')}`);
    return `${esc(bits.join(' · '))}${i.sources ? ` <span class="muted">(${esc(i.sources)})</span>` : ''}`;
  }
  const money = v => { const a = Math.abs(v); if (a < 500) return '$0'; return `${v < 0 ? '−' : ''}$${a >= 1e6 ? (a / 1e6).toFixed(1) + 'm' : Math.round(a / 1e3) + 'k'}`; };

  function drawShips() {
    const list = ships.map(s => {
      const v = verdict(s);
      const est = isEstimated(s);
      const sel = s.mmsi === selected;
      // Keep the map calm: an estimated ship's dotted track and its "seen 3d ago" note show only when it's
      // open, and its name only when it's open, on hover, or heading the wrong way.
      return { mmsi: s.mmsi, name: s.name, lat: s.lat, lon: s.lon, heading: s.heading, trail: s.trail,
               color: C[v.key], selected: sel, size: shipSize(s), quiet: est && !sel && v.key !== 'disagree',
               estimated: est, estTrack: est && sel ? s.est_track : null, sub: !sel ? '' : isPredicted(s) ? `predicted · ${lastSeen(s).replace('last seen ', 'seen by satellite ')}`
                 : est ? `estimated · ${movedText(s)} since ${lastSeen(s).replace('last seen ', 'seen ')}` : '',
               title: `${s.name} · ${v.label}${isPredicted(s) ? ` · predicted position, ${lastSeen(s).replace('last seen', 'seen by satellite')}, give or take ${s.satellite ? s.satellite.uncertainty_nm : '?'} nm`
                 : est ? ' · estimated position, ' + lastSeen(s) : ''}` };
    });
    // add-ons (predicted.js) can add extra ships: negative ids, drawn but not clickable
    const extra = window.EXTRA_SHIPS ? window.EXTRA_SHIPS() : [];
    views().forEach(v => v.setShips(list.concat(extra), id => { if (!(id < 0)) select(id); }));
  }

  // Only ships the backend counts as likely LNG carriers. The rest ("possible": right size and shape,
  // no other evidence) are left out; add names to data/lng_carriers.txt to bring ships in.
  const keep = list => list.filter(s => s.likely_lng);

  function shipRow(s) {
    const v = verdict(s);
    return `<li><button type="button" class="shiprow${s.mmsi === selected ? ' sel' : ''}" data-mmsi="${s.mmsi}">
      <i class="sdot ${v.key}"></i>
      <span class="sname">${esc(s.name)}</span>
      <span class="sdest">${s.guessed_dest ? '→ <b class="' + destCls(s.guessed_dest) + '">' + esc(s.guessed_dest) + '</b>' : '<span class="muted">no destination</span>'}</span>
      <span class="spick">${s.best_dest ? 'model: <b class="' + destCls(s.best_dest) + '">' + esc(s.best_dest) + '</b>' : '<span class="muted">outside model</span>'}</span>
      <span class="stags"><span class="tag-area">${esc(where(s))}</span>${s.contract ? `<span class="tag-charter" title="${esc(s.contract.charterer)}">charter: ${esc(s.contract.charterer.split(' (')[0].replace(/ & Co\.?$/, ''))}</span>` : ''}${isPredicted(s) ? '' : isEstimated(s) ? '<span class="tag-est">estimated</span>' : ''}${
        s.divert_gain_usd ? `<span class="tag-div">turn → ${esc(s.best_dest)}: +${money(s.divert_gain_usd)}</span>` : ''}</span>
    </button></li>`;
  }

  // One list: ships the model disagrees with first (the backend sorts them), each tagged with its area.
  function renderShipList() {
    loadSync();
    const n = ships.filter(isRed).length;
    document.getElementById('shipsCount').textContent = ships.length ? `${ships.length} ships · ${n} the model disagrees with` : '';
    document.getElementById('shipsUs').innerHTML = ships.map(shipRow).join('') || '<li class="muted">No ships right now</li>';
  }

  document.getElementById('shipsUs').addEventListener('click', e => {
    const b = e.target.closest('[data-mmsi]'); if (b) select(Number(b.dataset.mmsi));
  });

  /* ---------- selected ship: "why" card (GET /api/explain) ---------- */
  // Reasons are ranked by effect: how much of the profit gap each one could explain, in $/MMBtu,
  // shown in $ per cargo like the profit table. effect can be null (a reason we can't measure
  // yet): those are text only. gap is null for ships with no destination or outside the model.
  const nice = t => esc(t).replace(/\b(panama|suez|hormuz)\b/g, m => m[0].toUpperCase() + m.slice(1));
  function whyCard(s, x, money) {
    if (recs === null) return '<div class="why"><p class="muted">Loading…</p></div>';   // loadRecs fetches both
    if (!x || x.mmsi !== s.mmsi) return '';                                               // no card from this backend
    const reasons = x.reasons || [];
    const foot = '<p class="why-foot">Possible reasons: we can\'t see private contracts.</p>';
    if (x.gap == null || x.gap <= 0) {
      // agrees, no destination yet, or outside the model: the backend's summary says which
      if (!reasons.length) return `<div class="why calm"><p class="why-sum">${nice(x.summary || '')}</p></div>`;
      return `<div class="why calm"><h3>Why?</h3><p class="why-sum">${nice(x.summary || '')}</p>
        <ul class="reasons">${reasons.map(r => `<li class="nobar"><div class="rtop"><span class="factor">${esc(r.factor)}</span></div>
          <p class="signal">${nice(r.signal)}</p></li>`).join('')}</ul>${foot}</div>`;
    }
    // per-cargo dollars: the backend gives gap in $/MMBtu and gap_usd for one cargo, and each
    // measured reason's effect_usd. The measured bars add up to gap_usd (the backend splits the gap
    // fairly between overlapping reasons; "Contracts and other reasons" is whatever is left).
    const perCargo = x.gap_usd != null ? x.gap_usd / x.gap : 3.6e6;
    const gapUsd = x.gap_usd != null ? x.gap_usd : x.gap * perCargo;
    const usd = r => r.effect_usd != null ? r.effect_usd : r.effect * perCargo;
    const best = s.best_dest, mine = s.guessed_dest;
    // a reason worth less than $5k on this cargo isn't worth a bar (e.g. nothing left over for contracts)
    const bars = reasons.filter(r => r.effect != null && Math.abs(usd(r)) >= 5000);
    const text = reasons.filter(r => r.effect == null);
    const adds = x.method != null;                 // newer backends: the bars sum to the total
    const scale = Math.max(gapUsd, ...bars.map(r => Math.abs(usd(r))));
    // one stacked bar: the whole gap, split into its reasons (positive parts only)
    const PALETTE = ['#ff3b30', '#ff8a3d', '#ffc94d', '#c58bff', '#6fb7ff', '#8d9ba1'];
    const colorOf = {};
    bars.filter(r => usd(r) > 0).forEach((r, i) => { colorOf[r.factor] = r.factor === 'Contracts and other reasons' ? '#8d9ba1' : PALETTE[i % 5]; });
    const posTotal = bars.reduce((t, r) => t + Math.max(0, usd(r)), 0) || 1;
    const stack = adds && bars.length ? `<div class="stack" role="img" aria-label="How the ${money(gapUsd)} splits between the reasons">${
      bars.filter(r => usd(r) > 0).map(r => `<i style="width:${(usd(r) / posTotal * 100).toFixed(1)}%;background:${colorOf[r.factor]}" title="${esc(r.factor)}: ${money(usd(r))}"></i>`).join('')}</div>` : '';
    return `<div class="why">
      <h3>Why the difference?</h3>
      <p class="why-head"><span class="big">${money(gapUsd)}</span> more profit at <b class="${destCls(best)}">${esc(best)}</b>${gapUsd < 250e3 ? ': almost a tie' : ''}</p>
      <p class="why-sub">The ship is heading for <b class="${destCls(mine)}">${esc(mine || 'elsewhere')}</b>. ${adds ? `Here is how the ${money(gapUsd)} splits between the reasons. Click one for details.` : 'Possible reasons, biggest first. Click one for details.'}</p>
      ${stack}
      <ol class="reasons">${bars.map(r => {
        const v = usd(r), neg = v < 0;
        const share = Math.min(1, Math.abs(v) / scale);
        const c = neg ? 'var(--agree)' : (colorOf[r.factor] || 'var(--disagree)');
        return `<li><div class="rtop"><span class="factor"><i class="key" style="background:${c}"></i>${esc(r.factor)}</span><span class="amt${neg ? ' neg' : ''}">${neg ? '−' : ''}${money(Math.abs(v))}</span></div>
          <div class="rbar${neg ? ' neg' : ''}" title="${neg ? 'Works the other way: makes the ship\'s choice look better' : Math.round(v / gapUsd * 100) + '% of the gap'}"><i style="width:${(share * 100).toFixed(1)}%;background:${c}"></i></div>
          <p class="signal">${neg ? '<b>Works the other way.</b> ' : ''}${nice(r.signal)}</p></li>`;
      }).join('')}</ol>
      ${adds ? `<p class="total"><span>Total</span><b>${money(gapUsd)}</b></p>` : ''}
      ${text.length ? `<ul class="reasons also">${text.map(r => `<li class="nobar"><div class="rtop"><span class="factor">${esc(r.factor)}</span><span class="amt muted">not in the total</span></div>
          <p class="signal">${nice(r.signal)}</p></li>`).join('')}</ul>` : ''}
      <p class="why-foot" ${adds ? `title="${esc(x.method)}"` : ''}>${adds ? 'The bars add up to the total: where two reasons overlap, they share the difference fairly. ' : ''}Possible reasons: we can't see private contracts.</p></div>`;
  }

  // For a ship heading somewhere other than the model's pick: carry on as planned, turn now, or
  // what it would have made going to the model's pick from the start. Money already spent is the
  // same whichever way the ship goes from here, so turn-now profit = planned profit + the
  // backend's diversion gain (remaining voyage only). The gap between "now" and "from the start"
  // is what the delay has cost: the price of being out of sync.
  function threeChoices(s) {
    const nb = recs.netbacks || [], d = recs.diversion;
    if (!isRed(s) || !s.guessed_dest || !nb.length || nb.some(n => n.profit_usd == null)) return '';
    const startBest = nb[0];
    if (startBest.dest === s.guessed_dest) return '';
    // the route it's most likely on: its destination's best route from where it is now
    const onRoute = d && d.options ? (d.options.find(o => o.dest === s.guessed_dest) || {}).route : null;
    const planned = nb.find(n => n.dest === s.guessed_dest && n.route === onRoute) || nb.find(n => n.dest === s.guessed_dest);
    if (!planned) return '';
    const via = n => n.route && n.route !== 'Direct' ? ` via ${esc(n.route)}` : '';
    // Forced reroute: the route the ship has been sailing (the one it's on, judged by where it is) is
    // now closed, e.g. GALE at the Panama Canal with Panama closed. "Carry on" then can't be priced
    // as a voyage from the start (the miles already sailed to the canal are wasted and we don't know
    // their cost), so compare only the two options from here, which is what the model does.
    const pos = [s.lat, s.lon];
    const toDest = lines.filter(r => r.origin === 'us_gulf' && r.dest === s.guessed_dest && r.waypoints && r.waypoints.length);
    const sailed = toDest.map(r => ({ r, d: nearestWp(r.waypoints, pos).d })).sort((a, b) => a.d - b.d)[0];
    const plannedLine = lineFor(planned);
    const plannedD = plannedLine ? nearestWp(plannedLine.waypoints, pos).d : Infinity;
    const forced = d && sailed && routeState(sailed.r, states) === 'closed' && sailed.d + 100 < plannedD;
    const impossible = d && d.gain_usd != null && planned.profit_usd + d.gain_usd > startBest.profit_usd + 5000;
    if (d && d.gain_usd != null && d.best_dest !== s.guessed_dest && (forced || impossible)) {
      const name = sailed ? sailed.r.route : 'its route';
      return `<div class="choices"><h3>From here <small>profit on this cargo</small></h3>
        <table><tbody><tr><td>Turn to <b class="${destCls(d.best_dest)}">${esc(d.best_dest)}</b> <b>now</b>, instead of carrying on to <b class="${destCls(s.guessed_dest)}">${esc(s.guessed_dest)}</b></td>
          <td class="r"><span class="pos">+${money(d.gain_usd)}</span></td></tr></tbody></table>
        <p class="fine">${forced ? `Its route via ${esc(name)} is now closed, so it has to go another way. ` : ''}We only compare the two options from where it is now: the miles already sailed cost the same either way, and we can't price them, so there's no "from the start" figure here. Estimates at today's prices.</p></div>`;
    }
    const row = (label, value, delta, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="r">${money(value)}</td><td class="r">${
      delta == null ? '' : `<span class="${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}">${delta > 0 ? '+' : ''}${money(delta)}</span>`}</td></tr>`;
    const rows = [row(`Carry on to <b class="${destCls(planned.dest)}">${esc(planned.dest)}</b>${via(planned)} <span class="muted">(current plan)</span>`, planned.profit_usd, null, 'plan')];
    let lost = null;
    if (d && d.gain_usd != null && d.best_dest !== s.guessed_dest) {
      const now = planned.profit_usd + d.gain_usd;
      rows.push(row(`Turn to <b class="${destCls(d.best_dest)}">${esc(d.best_dest)}</b> <b>now</b>`, now, d.gain_usd));
      lost = startBest.profit_usd - now;
    } else if (d && !d.divert) {
      rows.push(`<tr><td colspan="3" class="muted">Turning now no longer pays: it's past the point where ${esc(startBest.dest)} wins.</td></tr>`);
    }
    rows.push(row(`Had it gone to <b class="${destCls(startBest.dest)}">${esc(startBest.dest)}</b> from the start`, startBest.profit_usd, startBest.profit_usd - planned.profit_usd, 'start'));
    return `<div class="choices"><h3>Three choices <small>profit on this cargo</small></h3>
      <table><tbody>${rows.join('')}</tbody></table>
      ${lost != null && lost > 0 ? `<p class="lag">The delay has already cost about <b>${money(lost)}</b>: the price of being out of sync.</p>` : ''}
      <p class="fine">Estimates at today's prices. "Now" counts only the rest of the voyage; money already spent is the same either way.</p></div>`;
  }

  // From /api/recommendations: could the ship do better by turning now (remaining voyage only),
  // and how likely the other market ends up paying more by arrival. Both are estimates.
  function extras(s) {
    if (!recs || recs.mmsi !== s.mmsi) return '';
    const out = [];
    const choices = threeChoices(s);
    if (choices) out.push(choices);
    const sc = recs.switch_clause;
    if (sc) out.push(`<div class="xclause"><h3>Switch clause on this cargo <small>what the freedom to switch is worth</small></h3>
      <p>If this cargo's contract let it switch from <b class="${destCls(sc.fixed)}">${esc(sc.fixed)}</b> to <b class="${destCls(sc.switch_to)}">${esc(sc.switch_to)}</b>, that right is worth about <b>${money(sc.calm_usd)}</b> today${sc.with_crises_usd > sc.calm_usd * 1.05 ? `, or <b>${money(sc.with_crises_usd)}</b> if prices swing like 2022` : ''}.</p>
      <p class="fine">${sc.use_now_usd > 0 ? `Using it now would add ${money(sc.use_now_usd)}; the rest` : `Switching now wouldn't pay; the value`} is the chance the price gap moves its way in the ${Math.round(sc.days_left)} days before it arrives. Priced on this ship's own cargo and position, from real past moves in the gap. Estimate.</p></div>`);
    const d = recs.diversion;
    if (!choices && d && d.divert && d.gain_usd != null)
      out.push(`<p class="xline"><b>Turn now?</b> Switching to <b class="${destCls(d.best_dest)}">${esc(d.best_dest)}</b>${d.best_route && d.best_route !== 'Direct' ? ' via ' + esc(d.best_route) : ''} from here: <b class="pos">+${money(d.gain_usd)}</b> <span class="muted">(remaining voyage only; estimate)</span></p>`);
    return out.length ? `<div class="extras">${out.join('')}</div>` : '';
  }
  // Who controls the cargo, in one line: a buyer's contract can decide the route regardless of price.
  // The full charter (who, since when, source) is under "More about this ship".
  function charterLine(s) {
    if (!s.contract) return '<p class="charter-line unknown">Charter: unknown</p>';
    const who = s.contract.charterer.split(' (')[0].replace(/ & Co\.?$/, ''), kind = s.contract.kind || 'buyer';
    const so = {
      buyer: 'A contract, not price, may decide this route.',
      seller: 'The exporter sends cargoes to its own customers first.',
      trader: 'A trader: the kind most likely to follow prices.',
    }[kind] || '';
    return `<p class="charter-line"><b>On charter to ${esc(who)} (${esc(kind)}).</b> ${esc(so)}</p>`;
  }
  function flipLine(s) {
    const f = recs && recs.mmsi === s.mmsi ? recs.flip_risk : null;
    return f && f.probability != null
      ? `<p class="xline"><b>Flip risk:</b> ${Math.round(f.probability * 100)}% chance <b class="${destCls(f.other)}">${esc(f.other)}</b> pays more than <b class="${destCls(f.best)}">${esc(f.best)}</b> by arrival <span class="muted">(estimate${f.method ? ': ' + esc(f.method) : ''})</span></p>` : '';
  }

  /* ---------- selected ship: netbacks ---------- */
  const fmtDate = iso => { const d = new Date(iso + 'T00:00:00Z'); return isNaN(d) ? esc(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };

  // reasons on the "why" card open their explanation on click
  document.getElementById('shipSec').addEventListener('click', e => {
    const li = e.target.closest('.why .reasons li');
    if (li && !e.target.closest('a')) li.classList.toggle('open');
  });

  function renderShipPanel() {
    const sec = document.getElementById('shipSec');
    const s = ships.find(x => x.mmsi === selected);
    if (!s) { sec.hidden = true; leader.style.display = 'none'; views().forEach(v => v.focus(null, null, {})); return; }
    sec.hidden = false;
    // "Hide" shrinks the box to its title bar; the ship stays selected and its routes stay on the map.
    sec.classList.toggle('collapsed', panelHidden);
    const v = verdict(s);
    // Qatari cargoes near Hormuz are outside the US model: the backend's netbacks for them are
    // US Gulf numbers, so they aren't shown.
    const nb = s.region === 'hormuz' || s.origin_unknown ? [] : recs && recs.mmsi === s.mmsi ? (recs.netbacks || []) : null;
    const best = nb && nb[0];
    // Profit per cargo in $ (profit_usd from the backend) is the headline number: simpler for an
    // audience than $/MMBtu. Older backends without it fall back to netback in $/MMBtu.
    const hasProfit = nb && nb.length && nb.every(n => n.profit_usd != null);
    // profit per cargo big ($82.7m profit), netback small underneath
    const val = n => hasProfit ? `<span class="pbig">${money(n.profit_usd)}</span><span class="psmall" title="Netback: $ per MMBtu after shipping">$${n.netback.toFixed(2)} netback</span>`
                               : n.netback.toFixed(2);
    // signed: tender rows (Egypt, South Asia) can pay more than the pick, so show the + too
    const gap = (n, b) => { const d = hasProfit ? n.profit_usd - b.profit_usd : n.netback - b.netback;
                            return (d > 0 ? '+' : '') + (hasProfit ? money(d) : d.toFixed(2)); };
    let table;
    if (nb === null) table = '<p class="muted">Loading…</p>';
    else if (!nb.length) table = `<p class="muted">${s.region === 'hormuz' ? 'No profit figures: this is a Qatari cargo, and the model covers US cargoes only.' : s.origin_unknown ? 'No profit figures: we can\'t tell where this cargo loaded, and the model covers US cargoes only.' : 'No open route to a market the model prices.'}</p>`;
    else {
      // one plain sentence first: what the ship is doing costs (or not) against the model's pick
      const mine = s.guessed_dest && nb.find(n => n.dest === s.guessed_dest);
      // (for a ship the model disagrees with, the "why" card above already says this)
      const lead = !hasProfit || (isRed(s) && why && why.gap > 0) ? ''
        : isRed(s) && mine ? `<p class="lead">Going to <b class="${destCls(mine.dest)}">${esc(mine.dest)}</b> makes <b class="neg">${money(best.profit_usd - mine.profit_usd)} less</b> profit than <b class="${destCls(best.dest)}">${esc(best.dest)}</b>.</p>`
        : `<p class="lead">Best: <b class="${destCls(best.dest)}">${esc(best.dest)}</b>${best.route !== 'Direct' ? ' via ' + esc(best.route) : ''}, about <b>${money(best.profit_usd)}</b> profit on this cargo.</p>`;
      table = `${lead}<table class="nb"><thead><tr><th>To</th><th>Route</th><th class="r" title="${hasProfit ? 'Profit on one cargo; netback in $/MMBtu underneath' : ''}">${hasProfit ? 'Profit' : '$/MMBtu'}</th><th class="r" title="Difference from the best option">vs best</th><th class="r" title="Days at sea">Days</th></tr></thead><tbody>${
        nb.map((n, i) => {
          const line = lineFor(n);
          const tender = n.tender || TENDER.has(n.dest), mineT = tender && n.dest === s.guessed_dest;
          return `<tr class="${i === 0 ? 'best' : ''}${tender ? ' tender' : ''}${mineT ? ' mine' : ''}"${line ? ` data-id="${esc(line.id)}"` : ''}>
            <td class="${destCls(n.dest)}">${esc(n.dest)}${i === 0 ? ' <span class="tag">best</span>' : ''}${tender ? ' <span class="ttag" title="Tender market: buys a limited number of cargoes, so it only counts for a ship already heading there. Price is an estimate.">tender · EST PRICE</span>' : ''}</td>
            <td>${esc(n.route)}</td>
            <td class="r">${val(n)}</td>
            <td class="r">${i === 0 ? '' : gap(n, best)}</td>
            <td class="r" title="Arrives ${fmtDate(n.arrival)}">${n.days.toFixed(0)}</td></tr>`;
        }).join('')}</tbody></table>
        <p class="fine">${hasProfit
          ? `Profit on this cargo (${cargoText(recs && recs.cargo)}): what it sells for at the destination, minus shipping and the cost of the US gas (Henry Hub + 15%, $${best.us_gas_cost != null ? best.us_gas_cost.toFixed(2) : '—'}/MMBtu). The liquefaction fee is left out: it's paid whether the cargo sails or not. Closed routes are left out.`
          : 'Netback: what the cargo is worth at the destination, minus shipping, in $ per MMBtu. Closed routes are left out.'}</p>
        ${nb.some(n => n.tender || TENDER.has(n.dest)) ? `<p class="fine">Egypt and South Asia buy by <b>tender</b>: a limited number of cargoes, so they only count as the best option for a ship already heading there. Their prices are estimates: Egypt TTF + $1.50 (Reuters, Jul 2026), South Asia JKM − $0.38 (Platts West India Marker, 10 Nov 2026).</p>` : ''}`;
    }
    sec.innerHTML = `
      <div class="shiphead">
        <h2><i class="sdot ${v.key}"></i>${esc(s.name)}</h2>
        <span class="headbtns">
          <button type="button" class="hidebtn" id="shipHide" aria-expanded="${!panelHidden}" title="${panelHidden ? 'Show the ship details' : 'Hide the details; keep the ship and its routes on the map'}">${panelHidden ? 'Show' : 'Hide'}</button>
          <button type="button" class="x" id="shipClose" aria-label="Close ship panel" title="Close (Esc)">×</button>
        </span>
      </div>
      <p class="verdict ${v.key}">${esc(v.label)}</p>
      <p class="vnote">${esc(v.note)}</p>
      <dl class="facts">
        <div><dt>Heading for</dt><dd class="${destCls(s.guessed_dest)}">${esc(s.guessed_dest || 'unknown')}</dd></div>
        <div><dt>Model's pick</dt><dd class="${destCls(s.best_dest)}">${esc(s.best_dest || '—')}</dd></div>
      </dl>
      ${charterLine(s)}
      ${extras(s)}
      ${whyCard(s, why, money)}
      <details class="more"><summary>More about this ship</summary>
      ${table}
      <dl class="facts">
        <div><dt>Where</dt><dd>${esc(where(s))}</dd></div>
        <div class="wide"><dt>Ship</dt><dd>${shipFacts(s)}</dd></div>
        <div class="wide"><dt>Cargo</dt><dd>${recs && recs.mmsi === s.mmsi && recs.cargo
          ? `about ${Math.round(recs.cargo.m3 / 1000)},000 m³ <span class="muted">(${esc(recs.cargo.estimated ? 'estimated from ship size: ' + recs.cargo.class : 'standard size: ship size not known')})</span>`
          : s.cargo_m3 ? `about ${Math.round(s.cargo_m3 / 1000)},000 m³` : '—'}</dd></div>
        <div class="wide"><dt>Charter</dt><dd>${s.contract ? `<b>${esc(s.contract.charterer)}</b>. ${esc(s.contract.about)}. <a href="${esc(s.contract.source)}" target="_blank" rel="noopener">source</a>` : '<span class="muted">No public source names a charterer for this ship.</span>'}</dd></div>
        <div class="wide"><dt>Position</dt><dd>${isPredicted(s) ? `<span class="tag-est">predicted</span> ${esc(lastSeen(s).replace('last seen', 'Seen by satellite'))} (Global Fishing Watch, satellite and shore AIS). It was on the US route to ${esc(s.guessed_dest)}${s.satellite && s.satellite.route ? ` (${esc(s.satellite.route === 'Direct' ? 'direct' : 'via ' + s.satellite.route)})` : ''}, so we moved it on at ${s.satellite ? esc(s.satellite.speed_kn) : '?'} kn to where it should be now, give or take ${s.satellite ? esc(s.satellite.uncertainty_nm) : '?'} nm. Its destination comes from that route${s.satellite && s.satellite.route && s.satellite.route.startsWith('Mediterranean') ? ': heading for Gibraltar, so most likely Mediterranean Europe, since US cargoes to Asia avoid the restricted Suez route. The map shows that Mediterranean route; the model prices it at the Europe (TTF) hub, like every Europe cargo' : ''}. Its cargo is the standard size, because the satellite data only estimates ship length` : isEstimated(s) ? `<span class="tag-est">estimated</span> ${esc(lastSeen(s))}. Since then we think it has moved ${esc(movedText(s))} along its route: the dotted line runs from its last real position (hollow circle) to the ship` : 'Reported by AIS'}</dd></div>
      </dl>
      ${flipLine(s)}
      <p class="aisdest"><span>Destination typed by the crew (AIS)</span> ${isPredicted(s) ? 'not in the satellite data' : esc(s.declared_dest || 'blank')}
        <small>${isPredicted(s) ? 'We read where it\'s heading from the US route it was seen on.' : 'We read where it\'s heading from this, plus its course.'}</small></p>
      </details>`;
    document.getElementById('shipClose').addEventListener('click', () => select(null));
    document.getElementById('shipHide').addEventListener('click', () => { panelHidden = !panelHidden; renderShipPanel(); });
    const tb = sec.querySelector('table.nb tbody');
    if (tb) {
      tb.addEventListener('mouseover', e => { const tr = e.target.closest('tr[data-id]'); if (tr) views().forEach(x => x.highlight(tr.dataset.id, true)); });
      tb.addEventListener('mouseout', e => { const tr = e.target.closest('tr[data-id]'); if (tr) views().forEach(x => x.highlight(tr.dataset.id, false)); });
    }
    // On the map: best route light green (max profit), the route it's on dashed red ("CURRENT ROUTE").
    const curOpt = (() => {
      if (!s.guessed_dest || !nb || !nb.length) return null;
      const d = recs && recs.diversion;
      const r = d && d.options ? (d.options.find(o => o.dest === s.guessed_dest) || {}).route : null;
      return nb.find(n => n.dest === s.guessed_dest && n.route === r) || nb.find(n => n.dest === s.guessed_dest);
    })();
    // A ship already at sea is judged from where it is now (the backend's diversion, money already
    // spent ignored), so its green "best route" is the from-here best, matching its verdict. Still at
    // the terminal (no diversion), it's the best at loading. Same route as it's on: one green line.
    const dv = recs && recs.diversion;
    const bestOpt = dv && dv.best_dest ? { dest: dv.best_dest, route: dv.best_route } : best;
    let bestId = (lineFor(bestOpt) || {}).id || null, curId = (lineFor(curOpt) || {}).id || null, custom = null;
    // Seen heading for Gibraltar: its route is the Mediterranean one, not the line to Rotterdam.
    // When the model's pick is Europe too, that route is the best one (the model prices every
    // Europe cargo at TTF); when the model says Asia, it's the current route against the best.
    const medWp = medRoute(s);
    if (medWp) {
      custom = { med: medWp };
      curId = 'med';
      if (bestOpt && bestOpt.dest === 'Europe') bestId = 'med';
    }
    // Any ship already at sea: the green line starts at the ship and joins the best route at its
    // nearest point, then follows it on (as the model prices it: the rest of the voyage only). When the
    // model says switch, the red current route stays whole, so you can see where the ship came from.
    // When it agrees, there's just the green line on from the ship (its trail shows where it's been).
    const bwp = bestId === 'med' ? custom.med : (lineFor(bestOpt) || {}).waypoints;
    if (dv && bwp && bwp.length && s.lat != null) {
      const { i } = nearestWp(bwp, [s.lat, s.lon]);
      // join at the next waypoint if the nearest one is behind the ship
      const j = i + 1 < bwp.length && nm([s.lat, s.lon], bwp[i + 1]) < nm(bwp[i], bwp[i + 1]) ? i + 1 : i;
      const join = bwp[j];
      let lon = s.lon;
      while (join[1] - lon > 180) lon += 360;       // keep the first leg short across the -180 seam
      while (lon - join[1] > 180) lon -= 360;
      const agrees = bestId === curId;
      custom = { ...(custom || {}), here: [[s.lat, lon], ...bwp.slice(j)] };
      bestId = 'here';
      if (agrees) curId = null;
    }
    views().forEach(x => x.focus(bestId, curId, { best: C.bestRoute, current: C.disagree }, custom));
    startPin();
  }

  /* ---------- selected ship: the box beside it on the map ---------- */
  // The ship panel (#shipSec) floats over the map next to the open ship, joined to it by a line, and
  // follows it as the globe turns or the map pans. Each frame it tries the four sides of the ship
  // (right, left, below, above), sliding along each to dodge things, and takes the spot that:
  //   1. stays on the map and clear of the map's own controls (the "What if…" bar and its card,
  //      zoom buttons, key, data-source badge) and of the ship itself;
  //   2. is away from where the ship is heading, so its routes stay in view;
  //   3. is close to the ship, and on the same side as last frame, so it doesn't jump about.
  // On a narrow screen it docks at the bottom of the map instead.
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const AVOID = '.crisis, .crisis-card, .gzoom, .leaflet-control-zoom, #mapkey, .stage > .source';
  const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  function obstacles(st) {
    return [...stage.querySelectorAll(AVOID)].filter(el => !el.hidden && el.offsetWidth && getComputedStyle(el).visibility !== 'hidden')
      .map(el => { const r = el.getBoundingClientRect(), m = 8;
        return { l: r.left - st.left - m, t: r.top - st.top - m, r: r.right - st.left + m, b: r.bottom - st.top + m }; });
  }
  function placeBox(x, y, W, H, st, obs, heading) {
    const pad = 12, SW = st.width, SH = st.height;
    const hd = ((heading ?? 90) % 360 + 360) % 360 * Math.PI / 180;
    const dx = Math.sin(hd), dy = -Math.cos(hd);              // screen direction the ship is heading
    // spots along the free axis: centred on the ship, and just past each obstacle
    const along = (c, size, lo, hi, edges) => [c - size / 2, c - size * 0.25, c - size * 0.75, ...edges.flatMap(([a, b]) => [b, a - size])]
      .map(v => clamp(v, lo, hi - size));
    const cands = [];
    const ys = along(y, H, pad, SH - pad, obs.map(o => [o.t, o.b]));
    const xs = along(x, W, pad, SW - pad, obs.map(o => [o.l, o.r]));
    [60, 32].forEach(gap => {                       // a little closer to the ship when space is tight
      ys.forEach(t => { cands.push({ side: 'right', l: x + gap, t }); cands.push({ side: 'left', l: x - gap - W, t }); });
      xs.forEach(l => { cands.push({ side: 'below', l, t: y + gap + 18 }); cands.push({ side: 'above', l, t: y - gap - H }); });   // below: clear of its name
    });
    let best = null;
    for (const c of cands) {
      c.l = clamp(c.l, pad, SW - W - pad); c.t = clamp(c.t, pad, SH - H - pad);      // always fully on the map
      const r = { l: c.l, t: c.t, r: c.l + W, b: c.t + H };
      const hit = obs.reduce((a, o) => a + overlap(r, o), 0);                          // area over controls
      const onShip = x > r.l - 24 && x < r.r + 24 && y > r.t - 24 && y < r.b + 40;   // the ship and its name
      const toward = { right: dx, left: -dx, below: dy, above: -dy }[c.side];       // 1 = right where it's going
      const cx = clamp(x, r.l, r.r), cy = clamp(y, r.t, r.b);
      const score = hit * 50 + (onShip ? 1e8 : 0) + Math.max(0, toward) * 4000
        + Math.max(0, Math.hypot(x - cx, y - cy) - 80) * 3 - (c.side === pinSide ? 3000 : 0);
      if (!best || score < best.score) best = { ...c, score };
    }
    return best;
  }
  /* Resizable ship box: drag the grip at its bottom-right corner (double-click it for the default size).
     The text grows and shrinks with the width, and below ~460px the Why card drops under the rest.
     The size is kept per browser, so every ship opens at it and it survives a reload. The grip lives
     on the stage, not in the box, because the box re-renders and scrolls; pinBox keeps it on the corner. */
  const BOX_KEY = 'shipBoxSize', BOX_W = 580, BOX_MIN_W = 340, BOX_MIN_H = 200;
  let boxSize = null;
  try { boxSize = JSON.parse(localStorage.getItem(BOX_KEY)); } catch {}
  const boxGrip = document.createElement('div');
  boxGrip.className = 'ship-grip';
  boxGrip.title = 'Drag to resize · double-click to reset';
  boxGrip.hidden = true;
  stage.appendChild(boxGrip);
  function sizeBox(box) {
    // docked, hidden ("Hide": just the title bar) or never resized: the CSS size
    if (box.classList.contains('docked') || box.classList.contains('collapsed') || !boxSize) {
      box.style.width = box.style.height = '';
    } else {
      box.style.width = `${clamp(boxSize.w, BOX_MIN_W, stage.clientWidth - 24)}px`;
      box.style.height = boxSize.h ? `${clamp(boxSize.h, BOX_MIN_H, stage.clientHeight - 24)}px` : '';
    }
    // hidden: a small title bar at normal text size, whatever size the open box is
    const w = box.classList.contains('collapsed') ? BOX_W : box.offsetWidth;
    box.style.setProperty('--s', clamp(w / BOX_W, 0.85, 1.6).toFixed(3));
  }
  boxGrip.addEventListener('pointerdown', e => {
    const box = document.getElementById('shipSec');
    e.preventDefault();
    boxGrip.setPointerCapture(e.pointerId);
    const w0 = box.offsetWidth, h0 = box.offsetHeight, x0 = e.clientX, y0 = e.clientY;
    box.classList.add('resizing');                 // pinBox holds the box still while it's resized
    const move = ev => { boxSize = { w: w0 + ev.clientX - x0, h: h0 + ev.clientY - y0 }; sizeBox(box); };
    const up = () => {
      boxGrip.removeEventListener('pointermove', move);
      box.classList.remove('resizing');
      if (boxSize) { boxSize = { w: box.offsetWidth, h: box.offsetHeight }; try { localStorage.setItem(BOX_KEY, JSON.stringify(boxSize)); } catch {} }
    };
    boxGrip.addEventListener('pointermove', move);
    boxGrip.addEventListener('pointerup', up, { once: true });
    boxGrip.addEventListener('pointercancel', up, { once: true });
  });
  boxGrip.addEventListener('dblclick', () => {
    boxSize = null; sizeBox(document.getElementById('shipSec'));
    try { localStorage.removeItem(BOX_KEY); } catch {}
  });
  function pinBox() {
    const box = document.getElementById('shipSec');
    const s = ships.find(x => x.mmsi === selected);
    if (!s || box.hidden) { leader.style.display = 'none'; boxGrip.hidden = true; return; }
    const st = stage.getBoundingClientRect();
    const docked = st.width < 760;
    box.classList.toggle('docked', docked);
    sizeBox(box);
    boxGrip.hidden = docked || box.classList.contains('collapsed');
    if (docked) { box.style.left = box.style.top = ''; leader.style.display = 'none'; return; }
    const view = active(), host = document.getElementById(view === Flat ? 'map' : 'globe');
    const hr = host.getBoundingClientRect(), p = view.project(s.lat, s.lon);
    const x = p.x + hr.left - st.left, y = p.y + hr.top - st.top;
    const W = box.offsetWidth, H = box.offsetHeight;
    if (p.on && !box.classList.contains('resizing')) {   // ship behind the globe or off the map: the box stays put
      const c = placeBox(x, y, W, H, st, obstacles(st), s.heading);
      pinSide = c.side;
      box.style.left = c.l + 'px'; box.style.top = c.t + 'px';
    }
    // the line: from the ship to the nearest point of the box; hidden when the ship is off screen or under the box
    const bx = box.offsetLeft, by = box.offsetTop;
    boxGrip.style.left = `${bx + W - 20}px`; boxGrip.style.top = `${by + H - 20}px`;
    const ex = clamp(x, bx + 10, bx + W - 10), ey = clamp(y, by + 10, by + H - 10);
    const under = x > bx - 6 && x < bx + W + 6 && y > by - 6 && y < by + H + 6;
    leader.style.display = p.on && !under ? '' : 'none';
    leader.style.color = C[verdict(s).key];
    const [ln, dot] = leader.children;
    ln.setAttribute('x1', x); ln.setAttribute('y1', y); ln.setAttribute('x2', ex); ln.setAttribute('y2', ey);
    dot.setAttribute('cx', x); dot.setAttribute('cy', y);
  }
  function pinLoop() {
    pinBox();
    pinRaf = selected != null ? requestAnimationFrame(pinLoop) : 0;
  }
  const startPin = () => { if (!pinRaf) pinRaf = requestAnimationFrame(pinLoop); };

  // The open ship's profit table (GET /api/recommendations) and "why" card (GET /api/explain).
  async function loadRecs() {
    if (selected == null) { recs = null; why = null; return; }
    const want = selected;
    const [r, x] = await Promise.all([
      API.recommendations(want).catch(() => ({ mmsi: want, netbacks: [] })),
      API.explain(want).catch(() => null),
    ]);
    if (selected === want) { recs = r; why = x; }
  }

  let panelHidden = false;                          // the ship box shrunk to its title bar ("Hide")
  async function select(mmsi) {
    if ((mmsi ?? null) !== selected) { pinSide = null; panelHidden = false; }   // a new ship: own side, box open
    selected = mmsi ?? null;
    recs = null; why = null;
    drawShips(); renderShipList(); renderShipPanel();
    const s = ships.find(x => x.mmsi === selected);
    if (s) {
      // Other ships close by (a canal queue): zoom in further so they separate on screen.
      const near = ships.some(o => o.mmsi !== s.mmsi && Math.abs(o.lat - s.lat) < 1 && Math.abs(o.lon - s.lon) < 1);
      // Land the ship off-centre, on the side it's heading, so its box fits on the other side
      // without covering the start of its routes (pinBox then places the box).
      const hx = s.heading == null ? 0 : Math.sin(s.heading * Math.PI / 180);   // +1 heading east (right)
      const room = Math.max(0, Math.min(320, stage.clientWidth / 2 - 80));
      const shift = Math.abs(hx) > 0.3 && stage.clientWidth >= 760 ? Math.sign(hx) * room : 0;
      if (shift) pinSide = shift > 0 ? 'left' : 'right';
      if (active() === Flat) Flat.flyTo(s.lat, s.lon, near, shift);
      else Globe.flyTo(s.lat, s.lon, near ? 0.18 : undefined, shift);
      await loadRecs();
      renderShipPanel();
    }
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && selected != null) select(null); });

  /* ---------- chokepoints and route tables ---------- */
  function renderChokes() {
    document.getElementById('chokes').innerHTML = PLACES.chokepoints.map(c => {
      const st = states[c.id] || 'open';
      const n = notes[c.id] && notes[c.id].state === st ? notes[c.id] : null;
      return `<div class="chokewrap"><button type="button" class="choke ${st}" data-id="${c.id}" ${busy ? 'disabled' : ''}
        title="Click to make it ${STATE_LABEL[NEXT_STATE[st]]}" aria-label="${esc(c.name)}: ${STATE_LABEL[st]}. Click to make it ${STATE_LABEL[NEXT_STATE[st]]}.">
        <span class="cname">${esc(c.name)}</span><span class="state ${st}">${STATE_LABEL[st]}</span></button>
        ${n && n.note ? `<details class="cnote"><summary>What does this mean?</summary>${esc(n.note)}${n.source ? ` <a href="${esc(n.source)}" target="_blank" rel="noopener">source</a>` : ''}</details>` : ''}</div>`;
    }).join('');
  }

  function renderRoutes() {
    const row = r => {
      const st = routeState(r, states);
      return `<tr data-id="${esc(r.id)}" title="Click to fly to this route"><td class="${destCls(r.dest)}">${esc(r.dest)}</td><td>${esc(routeName(r.route))}</td><td class="r">${r.distance_nm.toLocaleString()}</td><td><span class="state ${st}">${st === 'partial' ? 'partly' : st}</span></td></tr>`;
    };
    document.getElementById('routesUs').innerHTML = lines.filter(r => r.origin === 'us_gulf').map(row).join('');
  }

  document.getElementById('chokes').addEventListener('click', e => {
    const b = e.target.closest('button.choke'); if (b) cycleChoke(b.dataset.id);
  });

  async function loadNotes() {
    try { notes = (await API.routeNotes()) || {}; } catch { notes = {}; }   // older backends: no notes
    renderChokes(); drawPlaces();
  }

  // open -> partly restricted -> restricted -> closed -> open, from the side panel or the labels on the globe and map
  async function cycleChoke(id) {
    if (busy) return;
    const next = NEXT_STATE[states[id] || 'open'];
    // crisis.js: closing Hormuz (or Panama) here runs the same "What if…" scenario as the top bar,
    // so both buttons always show one world; it redraws everything itself
    if (window.Crisis) {
      try { if (await window.Crisis.onChoke(id, next)) return; }
      catch (err) { showError(`Couldn't change ${id}: ${err.message}`); return; }
    }
    busy = true; renderChokes(); drawPlaces();
    try {
      states = await API.setRoutes({ [id]: next });
      drawRoutes(); drawPlaces(); renderRoutes(); renderShipList();
      loadNotes();
      // the backend re-runs the model: fetch ships and the open ship's netbacks again
      const [sh] = await Promise.all([API.ships(), loadRecs()]);
      ships = keep(sh);
      drawShips(); renderShipList(); renderShipPanel();
    } catch (err) {
      showError(`Couldn't change ${id}: ${err.message}`);
    } finally {
      busy = false; renderChokes(); drawPlaces();
    }
  }

  // Hovering a route row highlights its line; clicking flies to it.
  ['routesUs'].forEach(id => {
    const tb = document.getElementById(id);
    tb.addEventListener('mouseover', e => { const tr = e.target.closest('tr'); if (tr) views().forEach(v => v.highlight(tr.dataset.id, true)); });
    tb.addEventListener('mouseout', e => { const tr = e.target.closest('tr'); if (tr) views().forEach(v => v.highlight(tr.dataset.id, false)); });
    tb.addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr) active().flyToRoute(tr.dataset.id); });
  });

  /* ---------- price strip: GET /api/prices ---------- */
  // say where each price is from: judges won't know the hub names
  const HUBS = [['hh', 'US gas · Henry Hub', 'us'], ['ttf', 'Europe · TTF', 'eu'], ['jkm', 'Asia · JKM', 'as'], ['egypt', 'Egypt', 'eg'], ['wim', 'S. Asia', 'sa']];
  const hhmm = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };

  function renderPrices(p) {
    // which pricing the API runs (PRICING=advanced or standard): the "How we price" section follows it
    document.body.dataset.pricing = p && p.pricing === 'advanced' ? 'advanced' : 'standard';
    const el = document.getElementById('prices');
    const items = HUBS.map(([k, name, cls]) => {
      const h = p.hubs && p.hubs[k];
      if (!h || h.usd == null) return '';
      const where = h.source === 'live' ? `delayed quote${h.quoted_at ? ' at ' + h.quoted_at : ''}` : `from ${p.snapshot || 'the price snapshot'}`;
      const shock = h.shock_pct ? Math.round(h.shock_pct) : 0;
      const usd = shock && h.usd_used != null ? h.usd_used : h.usd;
      const title = `${name}: $${usd.toFixed(2)}/MMBtu, ${h.note ? h.note + ', ' : ''}${shock ? `what-if: market $${h.usd.toFixed(2)} ${shock > 0 ? '+' : ''}${shock}%` : where}${h.estimate ? ' (estimate)' : ''}`;
      const inner = `<span class="k">${name}</span><span class="v">$${usd.toFixed(2)}</span>${shock ? `<span class="shock">${shock > 0 ? '+' : ''}${shock}%</span>` : ''}${h.estimate ? '<span class="est">EST PRICE</span>' : ''}`;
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

  /* ---------- "out of sync right now": the theme as one live card ---------- */
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function renderSync(s) {
    const el = document.getElementById('syncSec');
    if (!s || !s.pick) { el.hidden = true; return; }
    const pc = destCls(s.pick), oc = destCls(s.other), h = s.ships;
    const total = h.Europe + h.Asia + h.other + h.undecided;
    const seg = (n, cls, name) => n ? `<i class="${cls}" style="flex:${n}" title="${n} heading to ${name}">${n}</i>` : '';
    const wrong = s.wrong_way.length;
    const off = s.official, lag = s.lag;
    const offMonth = off ? `${MONTHS[+off.month.slice(5) - 1]} ${off.month.slice(0, 4)}` : '';
    const pct = v => `${Math.round((v || 0) * 100)}%`;
    const pl = (n, one, many) => n === 1 ? one : many;
    el.innerHTML = `
      <h2>Out of sync right now <small>estimates</small></h2>
      <p class="sy-signal">Prices say <b class="${pc}">${esc(s.pick)}</b>: a cargo earns about <b>${money(s.gap_usd_cargo)}</b> more there than in ${esc(s.other)} ($${s.gap_usd_mmbtu.toFixed(2)}/MMBtu).</p>
      ${total ? `<div class="sy-bar" aria-label="Where the ships we can see are heading">
        ${seg(h[s.pick], pc, s.pick)}${seg(h[s.other], oc + ' wrong', s.other)}${seg(h.other, 'oth', 'other places')}${seg(h.undecided, 'und', 'no destination yet')}
      </div>
      <p class="sy-cap">The ${total} ships we can see: <b class="${pc}">${h[s.pick]} to ${esc(s.pick)}</b> · <b class="wrongtxt">${h[s.other]} to ${esc(s.other)}</b>${h.other ? ` · ${h.other} elsewhere` : ''}${h.undecided ? ` · ${h.undecided} no destination yet` : ''}</p>` : ''}
      <details class="sy-more"><summary>Why it matters</summary>
      <p class="sy-flip">${esc(s.pick)} stays the better market unless ${s.pick === 'Europe' ? 'TTF falls' : 'JKM falls'} about <b>$${s.gap_usd_mmbtu.toFixed(2)}/MMBtu</b> against ${s.pick === 'Europe' ? 'JKM' : 'TTF'}.</p>
      ${wrong ? `<p class="sy-wrong"><b>${wrong} ${pl(wrong, 'ship is', 'ships are')} sailing to the lower-paying market.</b> Turning ${pl(wrong, 'it', 'them')} round would earn about <b>${money(s.wrong_way_gain_usd)}</b> more.</p>` : `<p class="sy-wrong ok">Every ship with a destination is heading where the money is.</p>`}
      <ul class="sy-facts">
        ${lag && lag.months != null ? `<li><b>Ships react about ${lag.months} ${pl(lag.months, 'month', 'months')} late.</b> Over ${lag.n_months} months of history, cargo flows matched the price signal best ${lag.months} ${pl(lag.months, 'month', 'months')} later.</li>` : ''}
        ${off ? `<li><b>The official figures are ${off.months_behind} months old.</b> The latest US government month is ${offMonth}: ${pct(off.share.europe)} of US LNG went to Europe, ${pct(off.share.asia)} to Asia. ${API.isSnapshot ? `This map was saved on ${new Date(API.snapshotTakenAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}; the live version updates it in real time.` : 'This map is live.'}</li>` : ''}
      </ul>
      ${lag && lag.eu_share_when_eu != null ? `<div class="sy-proof">
        <h3>Does it work?</h3>
        <p>We ran the model on ${lag.n_months} months of history (2021 to 2026) and compared it with where US cargoes really went.</p>
        <div class="sy-proof-row">
          <div><b>${pct(lag.eu_share_when_eu)}</b><span>of US cargoes went to Europe in months the model said Europe</span></div>
          <div><b class="muted">${pct(lag.eu_share_when_asia)}</b><span>in months it said Asia</span></div>
        </div>
        ${lag.corr_model != null && lag.corr_price_gap != null ? `<p class="sy-small">It also tracks real flows better than the plain price gap does: correlation <b>${lag.corr_model.toFixed(2)}</b> vs ${lag.corr_price_gap.toFixed(2)}, each at its best timing (1 is a perfect match). Cargoes follow within about a month. Shipping costs, routes and voyage time are what make the difference.</p>` : ''}
      </div>` : ''}
      <div class="sy-who"><h3>Who this helps</h3>
        <p><b>Traders</b> see which cargoes to turn round and what each turn is worth. <b>Analysts</b> see shifts in supply weeks before the official data. <b>Governments</b> see how much supply follows price and how much is locked in, ahead of a winter crisis.</p>
      </div>
      </details>`;
    el.hidden = false;
  }
  function loadSync() { API.sync().then(renderSync).catch(() => { document.getElementById('syncSec').hidden = true; }); }

  function loadPrices() {
    API.prices().then(renderPrices).catch(() => { document.getElementById('prices').innerHTML = ''; });
  }

  function showError(msg) {
    const el = document.getElementById('err');
    el.hidden = false;
    el.textContent = msg;
  }

  /* ---------- on-map key: open by default, remembered per browser ---------- */
  (() => {
    const key = document.getElementById('mapkey'); if (!key) return;
    const btn = key.querySelector('.mk-toggle');
    const set = open => { key.classList.toggle('closed', !open); btn.setAttribute('aria-expanded', String(open)); btn.textContent = open ? 'Key ▾' : 'Key ▸'; };
    let open = false; try { open = localStorage.getItem('mapkey2') === 'open'; } catch { }
    set(open);
    btn.addEventListener('click', () => { open = !open; set(open); try { localStorage.setItem('mapkey2', open ? 'open' : 'closed'); } catch { } });
  })();

  /* ---------- boot ---------- */
  const src = document.getElementById('source');
  src.textContent = 'Connecting…';

  const startView = new URLSearchParams(location.search).get('view') === 'map' ? 'map' : 'globe';
  Globe.ready
    .then(() => { globeOk = true; })
    .catch(err => showError(`The globe couldn't start (${err.message}), so this is the flat map. The globe needs WebGL and an internet connection for three.js.`))
    .then(() => { showView(startView); drawPlaces(); renderChokes(); return API.ready(); })
    .then(() => {
      src.textContent = API.source;
      src.classList.toggle('live', API.isLive);
      src.classList.toggle('warn', API.fellBack && !API.isSnapshot);
      if (API.isSnapshot) src.title = 'The live version runs on a laptop that reads ship positions (AIS) and futures prices in real time. It is off right now, so this page shows a saved snapshot: the real ships and prices at that moment, with every model answer saved, including the chokepoint buttons and the What if… scenarios.';
      else if (API.fellBack) src.title = 'The backend did not answer, so this page is showing the example files. Venue Wi-Fi often blocks laptop-to-laptop traffic: try a shared phone hotspot.';
      loadPrices();
      if (API.isLive) {
        setInterval(loadPrices, 60000);        // the backend refreshes its quotes every 5 minutes
        setInterval(refreshShips, 60000);      // and its ship positions as the AIS feed comes in
      }
      return Promise.all([API.routeLines(), API.routes(), API.ships()]);
    })
    .then(([l, s, sh]) => {
      lines = l; states = s; ships = keep(sh);
      loadNotes();
      drawRoutes(); drawPlaces(); renderChokes(); renderRoutes(); drawShips(); renderShipList();
    })
    .catch(err => { showError(`Couldn't load data: ${err.message}. ` +
      (API.isLive ? 'Check the backend is running and reachable, or drop ?api= to use the example files.'
                  : 'Serve the repo over HTTP (python3 -m http.server from the repo root); browsers block file:// fetches.')); });

  // for add-ons (crisis.js): re-read everything after the backend's prices or routes changed
  window.LiveApp = {
    drawShips: () => drawShips(),
    closeShip: () => select(null),
    async refresh() {
      busy = true;
      try {
        states = await API.routes();
        ships = keep(await API.ships());
        if (selected != null) await loadRecs();
      } finally { busy = false; }
      loadPrices(); loadNotes();
      drawRoutes(); drawPlaces(); renderChokes(); renderRoutes(); drawShips(); renderShipList(); renderShipPanel();
    },
  };

  async function refreshShips() {
    if (busy) return;
    try {
      ships = keep(await API.ships());
      drawShips(); renderShipList();
      if (selected != null) { await loadRecs(); renderShipPanel(); }
    } catch { /* keep the last positions */ }
  }
})();

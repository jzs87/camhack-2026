/* The history views, 2022 and 2026: "profit missed" (GET /api/events/{id}), played out on the flat map.
   2022: Europe paid more after Russia invaded Ukraine, yet cargoes kept going to Asia.
   2026: Asia paid more after Iran closed the Strait of Hormuz, yet cargoes kept going to Europe.
   (body.mode-2022 is the CSS flag for "a history view is open", for either year.)

   Month by month:
   - cargoes leave the US Gulf as moving dots, split between Europe and Asia by the real DOE shares
     (one dot ≈ PER cargoes). Dots that went to Asia in a month the model said Europe are red.
   - the two routes thicken and thin with each month's share; each destination shows its price,
     and the model's pick gets a ring.
   - a strip along the bottom: months the model said Europe (shaded), Europe's share of US cargoes
     (bars), and how much more a cargo earned in Europe than in Asia (line).
   - a counter adds up, through each month, what the red cargoes gave up versus Europe.
   It starts playing as soon as the view opens. Everything here is an estimate, and the page says so. */
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const label = m => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const bn = v => v >= 1e9 ? `$${(v / 1e9).toFixed(1)}bn` : `$${Math.round(v / 1e6)}m`;
  // the no-hindsight total can be a loss if following prices known at loading backfired
  const nhv = nh => nh.usd > 0 ? bn(nh.usd) : `a loss of ${bn(-nh.usd)}`;
  const nhBasis = nh => nh.basis === 'futures' ? 'the futures prices known when each ship loaded' : 'the prices known when each ship loaded';
  const usd = v => `$${v.toFixed(2)}`;
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const pct = v => Math.round((v || 0) * 100);
  // Each history view.
  // story: "what happened" cards, shown in a fixed card on the map as the replay reaches each date.
  //   Every card has a source. cargo can be a function of P(month) so numbers come from the data.
  //   The model's own cards (switch, flip-back, missing data) are built from the data in buildStory().
  // wrong: the route whose cargoes missed out when the other market paid more (drawn red).
  const SRC = {
    ec2021: ['European Commission', 'https://commission.europa.eu/news-and-media/news/quarterly-market-reports-highlight-unprecedented-gas-and-power-prices-eu-q4-2021-2022-04-08_en'],
    ukraine: ['Wikipedia', 'https://en.wikipedia.org/wiki/Russian_invasion_of_Ukraine'],
    nordstream: ['Wikipedia', 'https://en.wikipedia.org/wiki/2022_Nord_Stream_pipeline_sabotage'],
    strikes: ['CS Monitor', 'https://www.csmonitor.com/layout/set/amphtml/USA/2026/0228/Israel-and-US-launch-strikes-on-Iran-pushing-Middle-East-into-new-conflict'],
    hormuzWiki: ['Wikipedia', 'https://en.wikipedia.org/wiki/2026_Strait_of_Hormuz_campaign'],
    hormuzNow: ['hormuz.now', 'https://hormuz.now/timeline'],
    panama: ['Pipeline & Gas Journal', 'https://pgjonline.com/news/2026/march/panama-canal-at-capacity-as-iran-war-drives-surge-in-lng-traffic'],
    redsea: ["Lloyd's List Intelligence", 'https://www.lloydslistintelligence.com/resources/blog/red-sea-brief---26-november-2026'],
    qatar: ['The National', 'https://www.thenationalnews.com/business/energy/2026/03/04/qatarenergy-declares-force-majeure-after-iran-attacks-halt-supply'],
    panamaReuters: ['Reuters via BOE Report', 'https://boereport.com/2026/03/20/panama-canal-operating-at-top-capacity-as-iran-war-triggers-more-lng-vessel-traffic-chief-says/'],
    ceasefire: ['Al Jazeera', 'https://aljazeera.com/news/2026/4/8/us-iran-ceasefire-deal-what-are-the-terms-and-whats-next'],
    blockade: ['PBS', 'https://www.pbs.org/newshour/world/u-s-military-is-poised-to-blockade-iranian-ports-while-tehran-threatens-ports-in-the-mideast'],
    tolls: ['Euronews', 'https://www.euronews.com/2026/05/18/iran-sets-up-hormuz-transit-authority-to-charge-ships-for-passage'],
    // where the numbers on the cards come from (the same files the replay uses)
    doe: ['US DOE', 'https://www.energy.gov/sites/default/files/2026-11/3.%20U.S.%20LNG%20Exports%20and%20Re-Exports%20Details%20%28Jan%202016%20-%20Sep%202026%29.xlsx'],
    worldbank: ['World Bank', 'https://www.worldbank.org/en/research/commodity-markets'],
    yahoo: ['Yahoo Finance', 'https://finance.yahoo.com/quote/TTF=F'],
    jkm: ['Investing.com (JKM)', 'https://www.investing.com/'],
  };
  const CFG = {
    '2022': {
      data: [SRC.doe, SRC.worldbank, SRC.jkm],
      story: [
        { date: '2021-12-21', title: "Europe's gas storage runs low",
          body: 'Europe went into winter with its gas storage only 53% full by the end of December, the lowest in a decade. On 21 Dec the European gas price (TTF) hit a record €183/MWh.',
          cargo: P => `In December Europe pays ${usd(P('2021-12').ttf)} and Asia ${usd(P('2021-12').jkm)} per MMBtu. ${pct(P('2021-12').flows.Europe)}% of US cargoes go to Europe, up from ${pct(P('2021-11').flows.Europe)}% in November.`,
          src: [SRC.ec2021], data: true },
        { date: '2022-02-24', title: 'Russia invades Ukraine',
          body: 'Russia invades Ukraine on 24 Feb. Europe, which relied on Russian pipeline gas, starts racing to replace it with LNG shipped in from elsewhere.',
          cargo: (P, ms) => { const k = ms.filter(m => m.month >= '2022-03' && m.month <= '2022-12' && m.model_best === 'Europe').length;
            return `Europe pays more than Asia in ${k} of the next 10 months, so US cargoes should be heading there.`; },
          src: [SRC.ukraine], data: true },
        { date: '2022-09-26', title: 'The Nord Stream pipelines are blown up',
          body: 'Explosions under the Baltic Sea rupture the Nord Stream pipelines from Russia to Germany. Russia had already stopped sending gas through them.',
          cargo: P => `Europe has to keep buying LNG through the winter. In September ${pct(P('2022-09').flows.Europe)}% of US cargoes go to Europe.`,
          src: [SRC.nordstream], data: true },
      ],
      target: 'Europe', other: 'Asia', wrong: 'as',
      hook: ', the month Russia invaded Ukraine',
      switchMonth: '2022-02',
      earlyHook: ', before Russia invaded Ukraine (Feb 2022), on the futures prices known at the time',
      after: p => `For the next months Europe paid far more, yet about ${p}% of US cargoes kept going elsewhere, mostly on long-term contracts and earlier deals.`,
      read: 'from Feb 2022, whenever Europe paid more (blue in the top row), every US cargo should have gone to Europe. The <b class="red">red</b> slices went to Asia anyway, and the bottom row is the extra profit they missed.',
      never: 'Many cargoes are sold months ahead to buyers in Asia who need the gas at home, and ships are booked before prices move. So only part of the fleet can switch when prices change, and that lag is what our tool shows.',
      others: 'About 8% of US cargoes in 2022 went somewhere else, mostly Latin America (Brazil, Chile, Argentina, Mexico) and a few Middle East and African buyers. They buy through private tenders, so there is no public price to compare. We show them in grey on the map and leave them out of the total, so the total is a cautious figure.',
      othTag: 'Other places<br><small>mostly Latin America · no price in the model</small>',
    },
    '2026': {
      data: [SRC.doe, SRC.yahoo, SRC.jkm],
      story: [
        { date: '2026-02-28', title: 'The US and Israel strike Iran',
          body: 'Iran hits back and effectively closes the Strait of Hormuz to shipping.',
          cargo: P => `Qatar's LNG is cut off, and the Asian price nearly doubles: ${usd(P('2026-02').jkm)} in February, ${usd(P('2026-03').jkm)} in March.`,
          src: [SRC.strikes, SRC.qatar], data: true },
        { date: '2026-03-20', title: 'The Panama Canal hits capacity',
          body: 'The canal is full, at 36 to 38 ships a day, and makes room for about one LNG carrier a day.',
          cargo: P => { const m = P('2026-03');
            return m.model_best === 'Europe' && m.jkm > m.ttf
              ? "The trip to Asia gets dearer, so March still says Europe, though Asia's price is higher."
              : 'The trip from the US Gulf to Asia gets longer and dearer.'; },
          src: [SRC.panamaReuters, SRC.panama], data: true },
        { date: '2026-04-08', title: 'A ceasefire, then a blockade',
          body: "A two-week ceasefire on 8 Apr. From 13 Apr the US blockades Iran's ports.",
          src: [SRC.ceasefire, SRC.blockade] },
        { date: '2026-05-18', until: '2026-08', title: 'Iran charges ships to pass',   // until: the card goes at the start of that month
          body: 'Iran sets up an authority that vets ships and charges a fee for a permit to cross the strait.',
          src: [SRC.tolls] },
        // Switched off to keep the 2026 replay short for the demo. Remove `off: true` to bring one back,
        // but check its facts and dates first: these were not re-checked on 29 Nov.
        { off: true, date: '2026-03-03', title: 'Qatar stops deliveries',
          body: "QatarEnergy declares force majeure on its LNG contracts: with the strait shut, it can't deliver what it promised.",
          src: [SRC.hormuzWiki] },
        { off: true, date: '2026-06-18', title: 'The strait reopens',
          body: 'A deal is signed on 17 Jun. The next day the US lifts its blockade and shipping authorities declare the Strait of Hormuz open, though mine warnings remain.',
          src: [SRC.hormuzNow] },
        { off: true, date: '2026-07-08', title: 'The truce collapses',
          body: 'The truce breaks down on 8 Jul, and on 14 Jul the US reinstates its blockade. By Oct–Nov only about 3 ships a day pass through, against about 100 normally.',
          src: [SRC.hormuzNow] },
        // the source below is a March article; check the August figure before switching this one on
        { off: true, date: '2026-08-15', when: 'Aug 2026', title: 'Panama slots sell for up to $5.3m',
          body: 'Ships without a canal booking bid for slots at auction, paying up to $5.3m for one passage.',
          src: [SRC.panama] },
        { off: true, date: '2026-10-17', title: 'An LNG tanker is fired on off Yemen',
          body: 'An LNG tanker is fired on off Yemen. The Red Sea route to Suez, restricted since Houthi attacks began in Nov 2023, stays dangerous.',
          src: [SRC.redsea] },
      ],
      target: 'Asia', other: 'Europe', wrong: 'eu',
      hook: ', after Iran closed the Strait of Hormuz',
      switchMonth: '2026-04',
      brief: true,   // demo length: no opening, flip-back or no-data cards, and a shorter switch card
      after: p => `For months Asia paid far more, yet about ${p}% of US cargoes kept going to Europe: contracts and earlier deals, and a longer, dearer trip to Asia with the Panama Canal at capacity.`,
      read: 'from Apr 2026, whenever Asia paid more (orange in the top row), every US cargo should have gone to Asia. The <b class="red">red</b> slices went to Europe anyway, and the bottom row is the extra profit they missed.',
      never: 'Many cargoes are sold months ahead under contracts, and ships are booked before prices move. With Panama at capacity the trip to Asia also got longer and dearer, which the model counts. So only part of the fleet can switch, and that lag is what our tool shows.',
      others: 'From Dec 2025 to Sep 2026 about 16% of US cargoes went somewhere else, mostly Egypt and Latin America. There is no public price to compare, so we show them in grey on the map and leave them out of the total, so the total is a cautious figure.',
      othTag: 'Other places<br><small>Egypt, Latin America · no price in the model</small>',
    },
  };
  let year = '2022', C = CFG[year], HOOK = C.hook, READ = C.read;
  // The side-panel text assumes the standard model's switch month. Advanced pricing (no hindsight)
  // can switch in a different month: say so where it really did. (The model's card in the replay is
  // always built from ev.gap_opened, so it is right either way.)
  function fitStory() {
    HOOK = C.hook; READ = C.read;
    if (ev && ev.gap_opened && C.switchMonth && ev.gap_opened !== C.switchMonth) {
      HOOK = ev.gap_opened < C.switchMonth && C.earlyHook ? C.earlyHook : '';
      READ = C.read.replace(label(C.switchMonth), label(ev.gap_opened));
    }
    buildStory();
  }

  /* ---------- the story cards ---------- */
  // Each card has a time t on the replay's clock (months since the first month, days as fractions).
  // When playback reaches a card it slows to a crawl for as long as the card takes to read.
  let story = [], nextCard = 0, hold = 0, holdTotal = 0, shownCard = null;
  const HOLD_CRAWL = 0.05;                     // playback speed while a card is being read
  // false: cards appear as the replay passes their date and stay up until the next one, at full speed
  // (the demo needs the replay at its usual ~30 s). true: playback slows on each card until it's read.
  const HOLD_CARDS = false;
  const strip = h => String(h).replace(/<[^>]+>/g, '');
  const readMs = c => { const words = strip(`${c.title} ${c.body} ${c.cargo || ''}`).split(/\s+/).length;
    return Math.min(16000, Math.max(4500, words / 4.5 * 1000 + 1000)); };   // ~270 words a minute, plus a second to look
  function buildStory() {
    story = []; nextCard = 0; hold = 0; shownCard = null;
    if (!ev || !ev.months || !ev.months.length) return;
    const ms = ev.months, idx = mo => ms.findIndex(m => m.month === mo);
    const P = mo => ms[idx(mo)] || {};
    // 1. how to read it, with the opening month's numbers
    const m0 = ms[0];
    if (!C.brief) story.push({ t: 0, kind: 'guide', data: C.data, when: label(m0.month), title: 'How to read the replay',
      body: `Each moving dot is about ${PER} US LNG cargoes leaving the Gulf. The top row of the chart says which market paid more. A <b class="red">red</b> dot is a cargo that went to ${C.other} while ${C.target} paid more.`,
      cargo: m0.flows ? `In ${label(m0.month)} Europe pays ${usd(m0.ttf)} and Asia ${usd(m0.jkm)} per MMBtu, and ${pct(m0.flows.Europe)}% of US cargoes go to Europe.` : '' });
    // 2. what happened (sourced)
    (C.story || []).filter(s => !s.off).forEach(s => {
      const i = idx(s.date.slice(0, 7)); if (i < 0) return;
      const d = +s.date.slice(8), days = new Date(+s.date.slice(0, 4), +s.date.slice(5, 7), 0).getDate();
      let cargo = s.cargo;
      try { if (typeof cargo === 'function') cargo = cargo(P, ms); } catch { cargo = ''; }
      story.push({ ...s, cargo, data: s.data ? C.data : null, t: i + (d - 1) / days, kind: 'world', when: s.when || `${d} ${MON[+s.date.slice(5, 7) - 1]} ${s.date.slice(0, 4)}` });
      // a card with `until` clears at the start of that month (unless a later card has replaced it)
      const u = s.until ? idx(s.until) : -1;
      if (u > i) story.push({ t: u, kind: 'end' });
    });
    // 3. the model's turns, worked out from the data
    const g = idx(ev.gap_opened);
    if (g >= 0) {
      const m = ms[g], gap = Math.abs(m.gap_eu_asia || 0), still = m.flows ? pct(m.flows[C.other]) : null;
      if (C.brief) story.push({ t: g + 0.75, kind: 'model', data: C.data, when: label(m.month), title: `The model switches to ${C.target}`,
        body: `A cargo now earns ${usd(gap)}/MMBtu more in ${C.target}, after shipping.`,
        cargo: still != null ? `Yet ${still}% still go to ${C.other}, sold months ahead: the <b class="red">red</b> dots.` : '' });
      else story.push({ t: g + 0.75, kind: 'model', data: C.data, when: label(m.month), title: `The model switches to ${C.target}`,
        body: `After shipping costs, a cargo now earns ${usd(gap)}/MMBtu more in ${C.target}${ev.basis === 'futures' ? ', on the futures prices known when it loaded' : ''}. So every US cargo should go there.`,
        cargo: still != null ? `But ${still}% of US cargoes still go to ${C.other}: sold months ahead, or ships already booked. From here, those are the <b class="red">red</b> dots.` : '' });
      for (let i = g + 1; i < ms.length && !C.brief; i++) {
        const m = ms[i];
        if (m.model_best && m.model_best !== C.target && ms[i - 1].model_best === C.target)
          story.push({ t: i + 0.5, kind: 'model', data: C.data, when: label(m.month), title: `${C.other} pays more, for now`,
            body: `In ${label(m.month)} ${C.other} pays more after shipping (TTF ${usd(m.ttf)}, JKM ${usd(m.jkm)}), so the model picks ${C.other} and no cargo counts as missed this month.` });
      }
    }
    const nd = ms.findIndex(m => !m.flows);
    if (nd >= 0 && !C.brief) {
      const lastNd = ms.length - 1 - [...ms].reverse().findIndex(m => !m.flows);
      story.push({ t: nd + 0.15, kind: 'model', data: C.data, when: label(ms[nd].month), title: 'No export data yet',
        body: `The US government hasn't yet published where cargoes went in ${label(ms[nd].month)}${lastNd > nd ? ` to ${label(ms[lastNd].month)}` : ''}, so ${lastNd > nd ? 'these months show' : 'this month shows'} prices only.` });
    }
    story.sort((a, b) => a.t - b.t);
  }
  const TAG = { guide: 'Start here', world: 'What happened', model: 'The model' };
  function renderCard(c) {
    const el = document.getElementById('hCard'); if (!el) return;
    if (!c) { el.hidden = true; return; }
    el.hidden = false;
    el.className = `h-card ${c.kind}`;
    const links = l => l.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join(', ');
    const parts = [(c.src || []).length ? `Source: ${links(c.src)}` : '', (c.data || []).length ? `Data: ${links(c.data)}` : ''].filter(Boolean);
    const src = parts.length ? ` <span class="hc-src">${parts.join(' · ')}</span>` : '';
    el.innerHTML = `
      <div class="hc-head"><span class="hc-tag">${TAG[c.kind]}</span><span class="hc-when">${esc(c.when)}</span>
        <button type="button" class="hc-skip">Continue ›</button></div>
      <h3>${esc(c.title)}</h3>
      <p class="hc-body">${c.body}${c.cargo ? '' : src}</p>
      ${c.cargo ? `<p class="hc-cargo">${c.kind === 'world' ? '<b>For US cargoes:</b> ' : ''}${c.cargo}${src}</p>` : ''}
      <span class="hc-bar"><i></i></span>`;
    el.querySelector('.hc-skip').addEventListener('click', () => { hold = 0; update(); });
    // restart the fade-in
    el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
  }
  function placeCard() {
    const el = document.getElementById('hCard'), top = root.querySelector('.h-when');
    if (el && top) el.style.top = `${top.offsetTop + top.offsetHeight + 12}px`;
  }
  const cache = {};
  const PER = 2;                 // cargoes per dot
  const SEC_PER_MONTH = 2.24;    // playback speed at 1x (5/8 of the original 1.4 s per month)
  const ROUTES = { eu: 'usg_eu_atlantic', as: 'usg_asia_panama' };   // drawn via Panama in both years (open in 2021-22, restricted but used in 2026)
  // "Other" in the DOE data: Latin America, the Middle East, Africa and Canada. Mostly Latin America,
  // so its dots head for Brazil (Pecém). The model has no price there, so these cargoes are never counted.
  const OTHER_ROUTE = { id: 'usg_other', distance_nm: 4300,
    waypoints: [[29.73, -93.87], [25.5, -86], [21.5, -75], [15, -60], [6, -45], [-3.5, -38.3]] };
  const OTH = [-3.5, -38.3];   // Pecém, Brazil
  const GLOBE_VIEW = [58, -125, 3.3];   // lat, lon, height in Earth radii: Gulf, Rotterdam, Panama and Tokyo all in view
  const GULF = [29.73, -93.87], EU = [51.95, 4.05], AS = [35.30, -220.2];   // Tokyo Bay, east of the date line

  const root = document.getElementById('history');
  const side = document.getElementById('historySide');
  let speed = 1;                 // playback speed multiplier (0.5x to 4x), kept across years
  let ev = null, t = 0, playing = false, last = null, raf = 0, shownMonth = -1;
  let routes = null, dots = [], layers = null, canvas = null, globeOn = false, prevView = 'globe';
  const stage = document.querySelector('.stage');
  const onGlobe = () => stage.dataset.view === 'globe' && typeof Globe !== 'undefined';

  /* ---------- mode switch: Live / 2022 / 2026 ---------- */
  function setMode(mode) {
    const on = !!CFG[mode], was = document.body.classList.contains('mode-2022');
    if (on && was && mode === year) return;
    if (!on && !was) return;
    document.querySelectorAll('.modetoggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    document.querySelector('.bar .mode').textContent = on ? mode : 'Live';
    if (on && was) {   // switching between the two years
      pause(); unmount();
      useYear(mode);
      if (!ev) load(); else { renderSide(); mount(); restart(); }
      return;
    }
    document.body.classList.toggle('mode-2022', on);
    root.hidden = !on; side.hidden = !on;
    if (on) {
      Flat.live(false); if (typeof Globe !== 'undefined') Globe.live(false);
      // opens on the flat map (James, 29 Nov); the Globe button still works during playback
      prevView = stage.dataset.view || 'globe';
      document.querySelector('.viewtoggle button[data-view="map"]').click();
      useYear(mode);
      if (!ev) load(); else { renderSide(); mount(); restart(); }
    } else {
      pause(); unmount();
      Flat.live(true);
      if (typeof Globe !== 'undefined') { Globe.live(true); Globe.flyTo(18, -76, 1.05); }   // back to the live view's start
      document.querySelector(`.viewtoggle button[data-view="${prevView}"]`).click();
      Flat.leaflet().fitBounds([[-40, -225], [58, 145]]);
    }
  }
  document.querySelectorAll('.modetoggle button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  new MutationObserver(() => {
    if (!layers || !ev || globeOn === onGlobe()) return;
    unmount(); mount(); update();
  }).observe(stage, { attributes: true, attributeFilter: ['data-view'] });
  function useYear(y) {
    year = y; C = CFG[y];
    const c = cache[y] || {};
    ev = c.ev || null; dots = c.dots || []; mxCache = 0;
    fitStory();
  }

  async function load() {
    const y = year;
    root.innerHTML = `<div class="h-top"><p class="h-loading">Loading ${y}…</p></div>`;
    let e;
    try {
      const [got, lines] = await Promise.all([API.event(y), routes ? null : API.routeLines()]);
      e = got;
      if (!routes) {
        routes = {};
        Object.entries(ROUTES).forEach(([k, id]) => { const r = lines.find(l => l.id === id); if (r) routes[k] = prep(r); });
        routes.oth = prep(OTHER_ROUTE);
      }
    } catch (err) {
      root.innerHTML = `<div class="h-top"><p class="h-loading">Couldn't load the ${y} history (${esc(err.message)}). It needs data/prices_monthly.csv on the machine running the API.</p></div>`;
      return;
    }
    if (y !== year) return;   // switched year while loading
    if (!e || !e.months || !e.months.length || !routes.eu || !routes.as) { root.innerHTML = `<div class="h-top"><p class="h-loading">No ${y} data yet.</p></div>`; return; }
    ev = e; mxCache = 0;
    fitStory();
    buildDots();
    cache[y] = { ev, dots };
    renderSide();
    if (document.body.classList.contains('mode-2022')) { mount(); restart(); }
  }

  /* ---------- routes and cargo dots ---------- */
  function prep(r) {
    const wp = r.waypoints, seg = wp.slice(1).map((p, i) => Math.hypot(p[0] - wp[i][0], p[1] - wp[i][1]));
    const total = seg.reduce((a, b) => a + b, 0);
    // voyage time in months at a typical 17 knots
    return { wp, seg, total, months: r.distance_nm / (17 * 24) / 30.4 };
  }
  function along(r, f) {
    let at = r.total * Math.min(1, Math.max(0, f)), i = 0;
    while (i < r.seg.length - 1 && at > r.seg[i]) { at -= r.seg[i]; i++; }
    const k = r.seg[i] ? at / r.seg[i] : 0, A = r.wp[i], B = r.wp[i + 1];
    return [A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k];
  }
  function buildDots() {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    dots = [];
    ev.months.forEach((m, i) => {
      if (!m.flows || !m.cargoes) return;
      const oth = Math.max(0, 1 - (m.flows.Europe || 0) - (m.flows.Asia || 0));
      [['eu', m.flows.Europe || 0], ['as', m.flows.Asia || 0], ['oth', oth]].forEach(([k, share]) => {
        const n = Math.round(m.cargoes * share / PER);
        for (let j = 0; j < n; j++) {
          dots.push({ k, t0: i + (j + 0.2 + 0.6 * rnd()) / n, dur: routes[k].months * (0.92 + 0.16 * rnd()),
                      red: k === C.wrong && (m.left_usd || 0) > 0 });
        }
      });
      // what each red dot gave up versus the better market, shown as it lands
      const reds = dots.filter(d => d.red && Math.floor(d.t0) === i);
      const shown = reds.filter((d, j) => j % 3 === 0);   // one label per three red dots, so labels don't pile up
      shown.forEach((d, j) => { d.usd = (m.left_usd || 0) / shown.length; d.lane = j % 3; d.pop = true; });
    });
  }

  /* ---------- map layers (Leaflet) and the dot canvas ---------- */
  function mount() {
    if (layers) return;
    if (onGlobe()) return mountGlobe();
    const map = Flat.leaflet();
    layers = L.layerGroup().addTo(map);
    const c = { eu: css('--eu'), as: css('--as'), oth: '#8a9ea6' };
    layers.lines = {};
    Object.entries(routes).forEach(([k, r]) => {
      L.polyline(r.wp, { color: '#05121a', weight: 3, opacity: 0.5, interactive: false }).addTo(layers);
      layers.lines[k] = L.polyline(r.wp, { color: c[k], weight: 4, opacity: 0.45, lineCap: 'round', interactive: false }).addTo(layers);
    });
    const pin = (at, cls, html) => L.marker(at, { interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'h-pin ' + cls, iconSize: [0, 0], html }) }).addTo(layers);
    layers.gulf = pin(GULF, 'gulf', '<i></i><div class="h-tag"></div>');
    layers.eu = pin(EU, 'eu', '<i></i><div class="h-tag"></div>');
    layers.as = pin(AS, 'as', '<i></i><div class="h-tag"></div>');
    layers.oth = pin(OTH, 'oth', `<i></i><div class="h-tag">${C.othTag}</div>`);
    // a cargo count on each route, updated every month
    layers.counts = {};
    [['eu', 0.55], ['as', 0.5], ['oth', 0.62]].forEach(([k, f]) => { layers.counts[k] = pin(along(routes[k], f), 'count ' + k, '<span></span>'); });

    canvas = document.createElement('canvas');
    canvas.className = 'h-canvas';
    map.getContainer().appendChild(canvas);
    map.on('resize', sizeCanvas);
    map.on('move zoom', draw);
    sizeCanvas();
    frame();
    // fit the routes between the top cards and the strip, whatever the screen height
    const top = root.querySelector('.h-top'), strip = root.querySelector('.h-strip');
    map.fitBounds([[-6, -224], [60, 12]], { paddingTopLeft: [20, (top ? top.offsetHeight : 120) + 30],
      paddingBottomRight: [20, (strip ? strip.offsetHeight : 260) + 30] });
    shownMonth = -1;
  }
  // On the globe: pins are plain divs placed each frame, and routes are drawn on the dot canvas.
  function mountGlobe() {
    const host = document.getElementById('globe');
    const box = document.createElement('div');
    box.className = 'h-glayer';
    host.appendChild(box);
    const pins = [];
    layers = { remove() { box.remove(); }, lines: {} };
    ['eu', 'as', 'oth'].forEach(k => { layers.lines[k] = { w: 4, setStyle(o) { this.w = o.weight; } }; });
    canvas = document.createElement('canvas');
    canvas.className = 'h-canvas';
    box.appendChild(canvas);
    const pin = (at, cls, html) => {
      const el = document.createElement('div');
      el.className = 'h-pin ' + cls;
      el.innerHTML = html;
      box.appendChild(el);
      const p = { at, el, getElement: () => el };
      pins.push(p);
      return p;
    };
    layers.gulf = pin(GULF, 'gulf', '<i></i><div class="h-tag"></div>');
    layers.eu = pin(EU, 'eu', '<i></i><div class="h-tag"></div>');
    layers.as = pin(AS, 'as', '<i></i><div class="h-tag"></div>');
    layers.oth = pin(OTH, 'oth', `<i></i><div class="h-tag">${C.othTag}</div>`);
    layers.counts = {};
    [['eu', 0.55], ['as', 0.5], ['oth', 0.62]].forEach(([k, f]) => { layers.counts[k] = pin(along(routes[k], f), 'count ' + k, '<span></span>'); });
    layers.pins = pins;
    globeOn = true;
    Globe.onFrame(() => {
      if (!canvas) return;
      const el = host, dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(el.clientWidth * dpr) || canvas.height !== Math.round(el.clientHeight * dpr)) {
        canvas.width = Math.round(el.clientWidth * dpr); canvas.height = Math.round(el.clientHeight * dpr);
        canvas.style.width = el.clientWidth + 'px'; canvas.style.height = el.clientHeight + 'px';
      }
      pins.forEach(p => {
        const q = Globe.project(p.at[0], p.at[1]);
        p.el.style.display = q.on ? '' : 'none';
        if (q.on) p.el.style.transform = `translate(${q.x}px, ${q.y}px)`;
      });
      draw();
    });
    frame();
    // high over western Canada, so the Gulf, Europe, Panama and Tokyo show at once
    const top = root.querySelector('.h-top'), strip = root.querySelector('.h-strip');
    Globe.nudge(Math.round(((strip ? strip.offsetHeight : 260) - (top ? top.offsetHeight : 120)) / 2) + 140);
    Globe.flyTo(GLOBE_VIEW[0], GLOBE_VIEW[1], GLOBE_VIEW[2]);
    shownMonth = -1;
  }
  function unmount() {
    const map = Flat.leaflet();
    if (globeOn) { Globe.onFrame(null); Globe.nudge(0); globeOn = false; if (layers) layers.remove(); layers = null; canvas = null; return; }
    if (layers) { layers.remove(); layers = null; }
    if (canvas) { canvas.remove(); canvas = null; map.off('resize', sizeCanvas); map.off('move zoom', draw); }
  }
  function sizeCanvas() {
    if (!canvas) return;
    const el = Flat.leaflet().getContainer(), dpr = window.devicePixelRatio || 1;
    canvas.width = el.clientWidth * dpr; canvas.height = el.clientHeight * dpr;
    canvas.style.width = el.clientWidth + 'px'; canvas.style.height = el.clientHeight + 'px';
    draw();
  }

  // Cargoes on a route in month j (DOE share × the month's cargo count).
  function flow(k, j) {
    const m = ev.months[j], f = m.flows || {}, c = m.cargoes || 0;
    if (k === 'eu') return c * (f.Europe || 0);
    if (k === 'as') return c * (f.Asia || 0);
    return c * Math.max(0, 1 - (f.Europe || 0) - (f.Asia || 0));
  }
  let mxCache = 0;
  const maxFlow = () => mxCache || (mxCache = Math.max(1, ...ev.months.flatMap((m, j) => ['eu', 'as', 'oth'].map(k => flow(k, j)))));

  /* ---------- playback ---------- */
  const n = () => ev.months.length;
  const monthAt = tt => Math.min(n() - 1, Math.max(0, Math.floor(tt)));
  const gapIdx = () => ev.months.findIndex(m => m.month === ev.gap_opened);
  function restart() { t = 0; nextCard = 0; hold = 0; play(); }
  function play() {
    if (t >= n() - 0.001) { t = 0; nextCard = 0; hold = 0; }
    playing = true; last = null;
    cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    update();
  }
  function pause() { playing = false; cancelAnimationFrame(raf); if (ev && layers) update(); }
  function tick(now) {
    if (!playing) return;
    if (last != null) {
      const dt = now - last;
      if (hold > 0) {
        // a card is up: crawl (the dots still drift) until it has had time to be read
        hold = Math.max(0, hold - dt);
        // ...but never onto the next card (it would cut this one short) or into the next month
        const stop = Math.min(nextCard < story.length ? story[nextCard].t : n(), Math.floor(t) + 1) - 0.002;
        t = Math.max(t, Math.min(stop, t + dt / 1000 / SEC_PER_MONTH * HOLD_CRAWL));
      } else {
        const g = gapIdx(), slow = g >= 0 && t > g - 0.4 && t < g + 1.3;   // slow down as the gap opens
        t += dt / 1000 / SEC_PER_MONTH * (slow ? 0.45 : 1) * speed;
      }
    }
    last = now;
    // reaching the next card: stop exactly on it and hold
    if (HOLD_CARDS && nextCard < story.length && t >= story[nextCard].t) {
      t = story[nextCard].t; hold = holdTotal = story[nextCard].kind === 'end' ? 0 : readMs(story[nextCard]); nextCard++;
    }
    if (t >= n()) { t = n(); playing = false; update(); return; }
    update();
    raf = requestAnimationFrame(tick);
  }
  function seek(tt) {
    t = Math.max(0, Math.min(n(), tt));
    // after a drag, the card for this point shows without holding; the next one holds as usual
    hold = 0; nextCard = story.findIndex(c => c.t > t + 1e-6); if (nextCard < 0) nextCard = story.length;
    update();
  }

  /* ---------- drawing each frame ---------- */
  function update() {
    const i = monthAt(t);
    if (i !== shownMonth) { shownMonth = i; renderMonth(i); }
    // counter: whole months so far, plus the share of this month that has played
    const ms = ev.months, frac = Math.min(1, t - i);
    const sofar = ms.slice(0, i).reduce((s, r) => s + (r.left_usd || 0), 0) + (ms[i].left_usd || 0) * frac;
    const big = document.getElementById('hBig'); if (big) big.textContent = bn(sofar);
    // route widths follow the number of cargoes on each route, blended into next month's
    const mx = maxFlow();
    ['eu', 'as', 'oth'].forEach(k => {
      const c = flow(k, i) * (1 - frac) + flow(k, Math.min(n() - 1, i + 1)) * frac;
      layers.lines[k].setStyle({ weight: 1.5 + 26 * c / mx });
    });
    // cursor on the strip
    const cur = document.getElementById('hCursor');
    if (cur) { const x = cx(Math.min(t, n() - 0.0001)); cur.setAttribute('x1', x); cur.setAttribute('x2', x); }
    const btn = document.getElementById('hPlay'); if (btn) btn.textContent = playing ? '❚❚ Pause' : (t >= n() ? '↻ Replay' : '▶ Play');
    // the story card: the last one reached stays up until the next
    let cur2 = null; for (const c of story) { if (c.t <= t + 1e-6) cur2 = c; else break; }
    if (cur2 !== shownCard) { shownCard = cur2; renderCard(cur2 && cur2.kind !== 'end' ? cur2 : null); }
    const card = document.getElementById('hCard');
    if (card) {
      const reading = hold > 0 && playing;
      card.classList.toggle('reading', reading);
      const bar = card.querySelector('.hc-bar i'); if (bar) bar.style.width = reading ? `${100 * hold / holdTotal}%` : '0';
    }
    draw();
  }

  function draw() {
    if (!canvas || !ev) return;
    const map = Flat.leaflet(), ctx = canvas.getContext('2d'), dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const col = { eu: css('--eu'), as: css('--as'), oth: '#8a9ea6', red: css('--disagree') };
    const pt = globeOn ? ll => Globe.project(ll[0], ll[1]) : ll => { const p = map.latLngToContainerPoint(ll); p.on = true; return p; };
    if (globeOn) {
      // the routes, as wide as their cargo flow (the flat map has Leaflet lines for this)
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      Object.entries(routes).forEach(([k, r]) => {
        const path = () => {
          ctx.beginPath(); let pen = false;
          for (let j = 0; j <= 160; j++) {
            const p = pt(along(r, j / 160));
            if (!p.on) { pen = false; continue; }
            if (pen) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); pen = true; }
          }
        };
        const wd = layers.lines[k] ? layers.lines[k].w : 4;
        path(); ctx.strokeStyle = '#05121a'; ctx.globalAlpha = 0.5; ctx.lineWidth = 3; ctx.stroke();
        path(); ctx.strokeStyle = col[k]; ctx.globalAlpha = 0.45; ctx.lineWidth = wd; ctx.stroke();
      });
      ctx.globalAlpha = 1;
    }
    dots.forEach(d => {
      const f = (t - d.t0) / d.dur;
      if (f < 0) return;
      const r = routes[d.k], c = d.red ? col.red : col[d.k];
      if (f > 1) {
        // a ring where it lands, for a moment
        const age = (f - 1) * d.dur;
        if (d.pop && age < 0.35) {
          // the money it gave up floats up from where it landed
          const p = pt(d.k === 'eu' ? EU : AS), a = 1 - age / 0.35;
          if (!p.on) return;
          ctx.globalAlpha = Math.min(1, a * 1.6); ctx.fillStyle = col.red;
          ctx.font = '700 18px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.textAlign = 'center';
          ctx.fillText(`−${bn(d.usd)}`, p.x + (d.k === 'eu' ? -1 : 1) * (34 + 58 * d.lane), p.y - 30 - 70 * (1 - a));   // Europe sits near the panel edge: float left
          ctx.globalAlpha = 1;
        }
        if (age > 0.12) return;
        const p = pt(d.k === 'eu' ? EU : d.k === 'oth' ? OTH : AS), a = 1 - age / 0.12;
        if (!p.on) return;
        ctx.strokeStyle = c; ctx.globalAlpha = a * 0.8; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 8 + 22 * (1 - a), 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
        return;
      }
      const head = pt(along(r, f)), tail = pt(along(r, Math.max(0, f - 0.06)));
      if (!head.on || !tail.on) return;
      const g = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, c);
      ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(head.x, head.y); ctx.stroke();
      ctx.fillStyle = c; ctx.shadowColor = c; ctx.shadowBlur = d.red ? 14 : 6;
      ctx.beginPath(); ctx.arc(head.x, head.y, d.red ? 5.5 : 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    });
  }

  // Things that change once a month: prices on the pins, the model's pick, the strip, the top card.
  function renderMonth(i) {
    const m = ev.months[i], pick = m.model_best;
    const tag = (pinMarker, html, picked) => {
      const el = pinMarker.getElement(); if (!el) return;
      el.querySelector('.h-tag').innerHTML = html;
      el.classList.toggle('picked', !!picked);
    };
    tag(layers.gulf, `US Gulf<br><b>Henry Hub ${usd(m.hh)}</b>`);
    tag(layers.eu, `${pick === 'Europe' ? '<em>Model pick</em>' : ''}Europe<br><b>TTF ${usd(m.ttf)}</b>`, pick === 'Europe');
    tag(layers.as, `${pick === 'Asia' ? '<em>Model pick</em>' : ''}Asia<br><b>JKM ${usd(m.jkm)}</b>${m.jkm_estimated ? ' <small>EST PRICE</small>' : ''}`, pick === 'Asia');
    Object.entries(layers.counts).forEach(([k, mk]) => {
      const el = mk.getElement(); if (!el) return;
      const c = Math.round(flow(k, i));
      el.querySelector('span').textContent = c ? `${c} cargo${c === 1 ? '' : 'es'}` : '';
    });
    renderTop(i);
  }

  // The overlay's frame is built once; each month only its text and the chart are redrawn,
  // so dragging on the chart keeps working.
  function frame() {
    const lot = ev.why && ev.why.left_on_table;
    root.innerHTML = `
      <div class="h-top">
        <div class="h-when" id="hWhen"></div>
        <div class="h-count" aria-live="off">
          <span class="h-big" id="hBig">$0</span>
          <span class="h-cap">profit missed${lot ? ` <span class="muted">of ${bn(lot.usd)}, estimate</span>` : ''}</span>
          ${lot && lot.no_hindsight ? (ev.basis === 'futures'
            // advanced pricing: the big total is already free of hindsight (futures known at loading), so the
            // second figure is the same picks valued at the prices cargoes really fetched on arrival
            ? `<span class="h-nh" title="Same decisions, made on the futures prices known when each ship loaded, but valued at the prices cargoes really fetched on arrival">At actual arrival prices: <b>${nhv(lot.no_hindsight)}</b></span>`
            : `<span class="h-nh" title="Each month, follow the market that paid more on ${nhBasis(lot.no_hindsight)}, scored on what cargoes really earned">Without hindsight: <b>${nhv(lot.no_hindsight)}</b></span>`) : ''}
        </div>
      </div>
      <div class="h-card" id="hCard" hidden aria-live="polite"></div>
      <div class="h-strip">
        <div class="h-ctrl">
          <button type="button" class="h-play" id="hPlay"></button>
          <span class="h-speed" role="group" aria-label="Playback speed">${[0.5, 1, 2, 4].map(v => `<button type="button" data-speed="${v}" aria-pressed="${v === speed}">${v === 0.5 ? '½' : v}×</button>`).join('')}</span>
          <span class="h-key"><i class="eu"></i>Europe <i class="as"></i>Asia <i class="red"></i>${C.other}, while ${C.target} paid more <i class="oth"></i>Other places (no price in the model) <span class="muted">· on the map, 1 dot ≈ ${PER} cargoes</span></span>
        </div>
        <div id="hChart"></div>
        <details class="h-how"><summary>How to read this chart</summary>
        <p class="h-read"><b>How to read it:</b> ${READ}</p>
        <p class="h-read"><b>Why is it never 100%?</b> ${C.never}</p>
        </details>
      </div>`;
    shownCard = null;
    document.getElementById('hPlay').addEventListener('click', () => (playing ? pause() : play()));
    root.querySelector('.h-speed').addEventListener('click', e => {
      const b = e.target.closest('button[data-speed]'); if (!b) return;
      speed = +b.dataset.speed;
      root.querySelectorAll('.h-speed button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    });
    const box = document.getElementById('hChart');
    let drag = false;
    const toT = e => { const r = box.getBoundingClientRect(); return ((e.clientX - r.left) / r.width * W - LM) / cw(); };
    box.addEventListener('pointerdown', e => { drag = true; pause(); seek(toT(e)); box.setPointerCapture(e.pointerId); });
    box.addEventListener('pointermove', e => { if (drag) seek(toT(e)); });
    box.addEventListener('pointerup', () => { drag = false; });
  }
  function renderTop(i) {
    const m = ev.months[i];
    const share = m.flows ? Math.round((m.flows.Europe || 0) * 100) : null, shareAs = m.flows ? Math.round((m.flows.Asia || 0) * 100) : null;
    const pick = m.model_best;
    document.getElementById('hWhen').innerHTML = `
          <span class="h-month">${label(m.month)}</span>
          <span class="h-line1">Model says <b class="${pick === 'Europe' ? 'eu' : 'as'}">${esc(pick || '—')}</b>${m.gap_eu_asia != null ? ` · a cargo earned <b>${usd(Math.abs(m.gap_eu_asia))}/MMBtu ${m.gap_eu_asia >= 0 ? 'more' : 'less'}</b> in Europe` : ''}</span>
          <span class="h-line2">${share != null ? `US cargoes: ${share}% to Europe, ${shareAs}% to Asia` : 'No cargo data yet for this month'}${m.cargoes ? ` · ${m.cargoes} cargoes this month` : ''}</span>`;
    document.getElementById('hChart').innerHTML = chart(i);
    placeCard();
  }

  /* ---------- the strip chart: three plain rows, one column per month ---------- */
  // 1. Which market paid more (the model's pick)   2. Where US cargoes actually went
  // 3. Profit missed that month
  const W = 1000, H = 206, LM = 200, R = 16;
  const ROW = { pick: [4, 30], went: [40, 124], lost: [134, 180] };
  const cw = () => (W - LM - R) / n();
  const cx = tt => LM + tt * cw();
  function chart(cursor) {
    const ms = ev.months, w = cw(), x = i => LM + i * w, pad = w * 0.12;
    const maxLost = Math.max(1, ...ms.map(m => m.left_usd || 0));
    const rowLabel = (row, l1, l2) => {
      const mid = (ROW[row][0] + ROW[row][1]) / 2;
      return `<text class="h-row" x="${LM - 12}" y="${mid - (l2 ? 3 : -5)}" text-anchor="end">${l1}</text>`
        + (l2 ? `<text class="h-row sub" x="${LM - 12}" y="${mid + 13}" text-anchor="end">${l2}</text>` : '');
    };
    let svg = rowLabel('pick', 'Which paid more?', '') + rowLabel('went', 'Where US cargoes went', 'share of all cargoes')
      + rowLabel('lost', 'Profit missed', `by not going to ${C.target} (est.)`);
    ms.forEach((m, i) => {
      const fut = i > cursor ? ' future' : '', X = x(i) + pad, bw = w - 2 * pad;
      // row 1: the better market
      const eu = m.model_best === 'Europe', [p0, p1] = ROW.pick;
      svg += `<rect class="h-pk ${eu ? 'eu' : 'as'}${fut}" x="${X}" y="${p0}" width="${bw}" height="${p1 - p0}" rx="3"/>`
        + `<text class="h-pkt${fut}" x="${x(i) + w / 2}" y="${p1 - 8}" text-anchor="middle">${eu ? 'EU' : 'ASIA'}</text>`;
      // row 2: where cargoes went, stacked to 100%: Europe at the bottom, then Asia, then other places
      const f = m.flows || {}, [g0, g1] = ROW.went, gh = g1 - g0;
      const e = f.Europe || 0, a = f.Asia || 0, o = Math.max(0, 1 - e - a), wasted = (m.left_usd || 0) > 0;
      let y = g1;
      [[e, wasted && C.wrong === 'eu' ? 'red' : 'eu', wasted && C.wrong === 'eu' ? 'Europe, while Asia paid more' : 'Europe'], [a, wasted && C.wrong === 'as' ? 'red' : 'as', wasted && C.wrong === 'as' ? 'Asia, while Europe paid more' : 'Asia'], [o, 'oth', 'other places (not priced)']].forEach(([v, c, nm]) => {
        const hgt = v * gh; y -= hgt;
        if (hgt > 0.3) svg += `<rect class="h-st ${c}${fut}" x="${X}" y="${y}" width="${bw}" height="${hgt}"><title>${label(m.month)}: ${Math.round(v * 100)}% to ${nm}</title></rect>`;
      });
      // row 3: money lost
      const [l0, l1] = ROW.lost, v = m.left_usd || 0;
      if (v > 0) {
        const hgt = Math.max(2, v / maxLost * (l1 - l0 - 12));
        svg += `<rect class="h-lost${fut}" x="${X}" y="${l1 - hgt}" width="${bw}" height="${hgt}"><title>${label(m.month)}: about ${bn(v)} of profit missed</title></rect>`;
        if (!fut) svg += `<text class="h-lostt" x="${x(i) + w / 2}" y="${l1 - hgt - 3}" text-anchor="middle">${bn(v).replace('.0bn', 'bn')}</text>`;
      } else svg += `<line class="h-none${fut}" x1="${X}" x2="${X + bw}" y1="${l1}" y2="${l1}"/>`;
    });
    // the month the model switched
    const g = ms.findIndex(m => m.month === ev.gap_opened);
    if (g >= 0) svg += `<line class="h-mark" x1="${x(g)}" x2="${x(g)}" y1="0" y2="${ROW.lost[1]}"/>`;
    // months
    ms.forEach((m, i) => { if ((i % 3 === 0 || i === n() - 1 || i === g) && Math.abs(i - g) !== 1) svg += `<text class="h-ax${i === g ? ' mk' : ''}" x="${x(i) + w / 2}" y="${H - 8}" text-anchor="middle">${MON[+m.month.slice(5) - 1]} ${m.month.slice(2, 4)}</text>`; });
    story.filter(c => c.kind === 'world').forEach(c => {
      const X = cx(c.t), Y = (ROW.pick[1] + ROW.went[0]) / 2;
      svg += `<path class="h-ev${c.t > t + 1e-6 ? ' future' : ''}" d="M${X} ${Y - 5}L${X + 5} ${Y}L${X} ${Y + 5}L${X - 5} ${Y}Z"><title>${esc(c.when)}: ${esc(c.title)}</title></path>`;
    });
    svg += `<line class="h-cursor" id="hCursor" x1="${cx(t)}" x2="${cx(t)}" y1="0" y2="${ROW.lost[1] + 4}"/>`;
    return `<svg class="h-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Month by month: which market paid more, where US LNG cargoes went, and the profit missed">${svg}</svg>`;
  }

  /* ---------- side panel: the story in numbers ---------- */
  function renderSide() {
    const w = ev.why || {}, lot = w.left_on_table;
    const stat = (big, cap) => `<div class="h-stat"><b>${big}</b><span>${cap}</span></div>`;
    side.innerHTML = `
      <h2>The out-of-sync cost</h2>
      ${lot ? `<div class="h-stats">
        ${stat(bn(lot.usd), `profit missed by not going to ${C.target} (estimate)`)}
        ${stat(lot.cargoes_elsewhere, `US cargoes went to ${C.other} while ${C.target} paid more`)}
        ${stat(`$${(lot.avg_gap || 0).toFixed(2)}`, `more per MMBtu in ${C.target}, on average`)}
        ${stat(`${Math.round((lot.avg_share_elsewhere || 0) * 100)}%`, `of US cargoes still went elsewhere, ${label(lot.from)} to ${label(lot.to)}`)}
      </div>` : ''}
      ${ev.basis_note ? `<p class="h-nhside">${esc(ev.basis_note)}</p>` : ''}
      ${ev.basis === 'futures' ? `<p class="h-nhside"><b>No hindsight.</b> These figures use only the futures prices a trader could see when each cargo loaded, not the prices that turned out at arrival.${lot && lot.no_hindsight ? ` Following the same picks but valuing each cargo at what it really fetched on arrival gives about ${nhv(lot.no_hindsight)} over ${label(lot.no_hindsight.from)} to ${label(lot.no_hindsight.to)}.` : ''} Estimate.</p>` : ''}
      ${lot && lot.no_hindsight && ev.basis !== 'futures' ? `<p class="h-nhside"><b>Without hindsight: about ${nhv(lot.no_hindsight)}.</b> The total above prices each cargo at its arrival month, which nobody knew when it loaded. Using only ${nhBasis(lot.no_hindsight)}, and counting the months that rule got wrong as losses, it's about ${nhv(lot.no_hindsight)} over the same months.${lot.no_hindsight.strict_usd != null ? ` If the Asian price is taken from the month before loading instead, it's ${nhv({ usd: lot.no_hindsight.strict_usd })}: being even a few weeks out of date changes the answer.` : ''} Estimate.</p>` : ''}
      <p class="h-story">${ev.gap_opened ? `The model switched to <b class="${C.target === 'Europe' ? 'eu' : 'as'}">${C.target}</b> in <b>${label(ev.gap_opened)}</b>${HOOK}.` : ''}
        ${lot ? ` ${C.after(Math.round(lot.avg_share_elsewhere * 100))}` : ''}</p>
      <details class="h-more"><summary>What about other places, and how is it worked out?</summary>
      <div class="h-note2"><b>What about other places?</b> ${C.others}</div>
      <p class="fine">How it's worked out: each month, for cargoes that went to ${C.other} while the model said ${C.target}, the profit gap per MMBtu × a standard cargo × the number of those cargoes. Unpriced destinations are left out. Prices are monthly, in $/MMBtu: averages for Henry Hub and TTF, the month-end futures price for JKM. All figures are estimates.</p>
      </details>
      ${(ev.sources || []).length ? `<p class="fine">Data: ${ev.sources.map(s => esc(s)).join(' · ')}</p>` : ''}`;
  }
})();

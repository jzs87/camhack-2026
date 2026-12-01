/* API client. Talks to the backend, or to the files in mock/ when no backend is set.

   Pick the source in config.js (API_BASE), or override it with the page URL:
     index.html                               -> config.js API_BASE, or mock files if that's empty
     index.html?api=http://192.168.1.20:8000  -> teammate's backend on the same Wi-Fi
     index.html?api=http://localhost:8000     -> backend on this laptop
     index.html?api=mock                      -> example files, whatever config.js says
     index.html?api=snapshot                  -> the saved snapshot, whatever config.js says
   If the chosen backend doesn't answer, everything falls back to the saved snapshot in snapshot/
   (real ships and prices, every API answer saved by `python3 -m mock.make_snapshot`), or to the
   example files if there is no snapshot.

   Every function returns the same JSON shape either way (contract: build plan,
   "Teammate handover: the JSON contract"). */
const API = (() => {
  const cfg = window.LNG_CONFIG || {};
  const param = new URLSearchParams(location.search).get('api');
  const wanted = param === 'mock' || param === 'snapshot' ? null : (param || cfg.API_BASE || '').replace(/\/$/, '') || null;
  let base = null;          // set by ready(): the backend if it answered, else null (snapshot or mock files)
  let fellBack = false;
  const MOCK = window.MOCK_BASE || '../../mock/';   // preview builds override this
  const SNAP = window.SNAPSHOT_BASE || '../../snapshot/';
  let snap = null;          // snapshot/meta.json once ready() found the saved snapshot

  /* Saved snapshot: GET answers come from snapshot/, and the POSTs (chokepoint buttons, "What if…"
     price shocks) just change which saved answer is read. Every chokepoint setting and every
     crisis.js shock was run through the real model when the snapshot was taken. */
  const snapState = { routes: null, shock: 'none' };
  const snapCache = new Map();
  function snapGet(file) {
    if (!snapCache.has(file)) snapCache.set(file, getJson(SNAP + file).catch(e => { snapCache.delete(file); throw e; }));
    return snapCache.get(file).then(v => JSON.parse(JSON.stringify(v)));
  }
  const snapKey = () => `${snapState.shock}/${snapState.routes.panama}-${snapState.routes.suez}-${snapState.routes.hormuz}`;
  const snapStateFile = () => snapGet(`states/${snapKey()}.json`);
  function shockId(shocks) {
    const want = Object.entries(shocks).filter(([, v]) => v);
    for (const [id, sh] of Object.entries(snap.shocks || {})) {
      const have = Object.entries(sh);
      if (have.length === want.length && want.every(([k, v]) => sh[k] === v)) return id;
    }
    return null;
  }
  async function snapShip(mmsi) {
    const d = await snapGet(`ship/${snapState.shock}/${mmsi}.json`);
    const i = d.i[`${snapState.routes.panama}-${snapState.routes.suez}-${snapState.routes.hormuz}`];
    if (i == null) throw new Error(`no saved answer for ship ${mmsi}`);
    return d.v[i];
  }
  const takenAt = () => {
    const d = new Date(snap.taken_at);
    return isNaN(d) ? snap.taken_at : d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  async function snapPost(path, body) {
    body = { ...(body || {}) };
    const reset = body.reset; delete body.reset;
    if (path === '/api/routes') {
      snapState.routes = { ...(reset ? snap.default_states : snapState.routes), ...body };
      return { ...snapState.routes };
    }
    if (path === '/api/prices') {
      const id = shockId(reset ? body : { ...(snap.shocks[snapState.shock] || {}), ...body });
      if (!id) throw new Error('the saved snapshot only has the "What if…" price shocks');
      snapState.shock = id;
      return api.prices();
    }
    throw new Error(`POST ${path} isn't in the saved snapshot`);
  }

  // In mock mode, POST /api/routes just keeps the state in memory, and ships and netbacks come
  // from mock/by_state/<panama>-<suez>-<hormuz>/ (real model output for every combination).
  let mockRoutes = null;
  async function stateDir() {
    if (!mockRoutes) mockRoutes = await getJson(`${MOCK}routes.json`);
    return `${MOCK}by_state/${mockRoutes.panama}-${mockRoutes.suez}-${mockRoutes.hormuz}/`;
  }
  async function mockStateful(file, fallback) {
    try { return await getJson((await stateDir()) + file); }
    catch { return fallback(); }
  }

  async function getJson(url) {
    // The double-click build (live-standalone.html) carries the mock files inside the page.
    if (window.MOCK_DATA && url.startsWith(MOCK)) {
      const key = url.slice(MOCK.length);
      if (!(key in window.MOCK_DATA)) throw new Error(`no embedded example file ${key}`);
      return JSON.parse(JSON.stringify(window.MOCK_DATA[key]));
    }
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    return res.json();
  }

  // Per-ship mock file if there is one, otherwise the plan's single example.
  async function mockPerShip(kind, mmsi) {
    try { return await getJson(`${MOCK}by_mmsi/${kind}_${mmsi}.json`); }
    catch { return getJson(`${MOCK}${kind}.json`); }
  }

  // Check the backend answers before using it; fall back to mock files if not.
  async function probe(url) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), cfg.PROBE_TIMEOUT_MS || 2500);
    try {
      const res = await fetch(`${url}/api/routes`, { signal: ctrl.signal, cache: 'no-store' });
      return res.ok;
    } catch { return false; } finally { clearTimeout(t); }
  }

  const api = {
    async ready() {
      if (wanted && await probe(wanted)) base = wanted;
      else fellBack = !!wanted;
      if (!base && param !== 'mock') {
        try {
          snap = await getJson(`${SNAP}meta.json`);
          snapState.routes = { ...snap.default_states };
        } catch { snap = null; }
      }
      return this;
    },
    get source() {
      if (base) return `Live API · ${base}`;
      if (snap) return `Saved snapshot · ${takenAt()} · the live version uses real-time prices and AIS`;
      return fellBack ? `Example data · couldn't reach ${wanted}` : 'Example data (mock/)';
    },
    get isLive() { return !!base; },
    get isSnapshot() { return !base && !!snap; },
    get snapshotTakenAt() { return snap ? snap.taken_at : null; },
    get canWhatIf() { return !!base || !!snap; },
    get base() { return base; },
    get fellBack() { return fellBack; },

    // POST /api/routes or /api/prices: to the backend, or to the saved snapshot's state
    async post(path, body) {
      if (!base && snap) return snapPost(path, body);
      if (!base) throw new Error('needs the live API');
      const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${res.status} for ${path}`);
      return res.json();
    },

    async prices() {
      if (base) return getJson(`${base}/api/prices`);
      if (!snap) return getJson(`${MOCK}prices.json`);
      const p = (await snapStateFile()).prices;
      // saved quotes, not live ones: the top bar says "snapshot · <date>"
      p.live = false;
      p.snapshot = `the snapshot saved ${snap.taken_at.slice(0, 10)} ${snap.taken_at.slice(11, 16)} UTC`;
      return p;
    },
    contract: () => base ? getJson(`${base}/api/contract`) : snap ? snapGet('contract.json') : getJson(`${MOCK}contract.json`),

    async ships() {
      if (base) return getJson(`${base}/api/ships`);
      if (!snap) return mockStateful('ships.json', () => getJson(`${MOCK}ships.json`));
      const [list, st] = await Promise.all([snapGet('ships.json'), snapStateFile()]);
      return list.map(s => ({ ...s, ...(st.ships[s.mmsi] || {}) }));
    },

    // {panama: {state, note, source}, ...}: what each chokepoint's current state means, one line each
    routeNotes: () => base ? getJson(`${base}/api/route_notes`)
      : snap ? snapStateFile().then(st => st.route_notes)
      : mockStateful('route_notes.json', () => getJson(`${MOCK}route_notes.json`)),

    // satellite sightings moved on to now (backend/gfw_sightings.py); none in the example files
    predicted: () => base ? getJson(`${base}/api/predicted`).catch(() => [])
      : snap ? snapGet('predicted.json').catch(() => []) : Promise.resolve([]),

    routeLines: () => base ? getJson(`${base}/api/route_lines`) : getJson(`${snap ? SNAP : MOCK}route_lines.json`),

    async routes() {
      if (base) return getJson(`${base}/api/routes`);
      if (snap) return { ...snapState.routes };
      if (!mockRoutes) mockRoutes = await getJson(`${MOCK}routes.json`);
      return { ...mockRoutes };
    },

    async setRoutes(changes) {
      if (base) {
        const res = await fetch(`${base}/api/routes`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
        });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText} for POST /api/routes`);
        return res.json();
      }
      if (snap) return snapPost('/api/routes', changes);
      mockRoutes = { ...(await this.routes()), ...changes };
      return { ...mockRoutes };
    },

    recommendations: mmsi => base ? getJson(`${base}/api/recommendations?mmsi=${mmsi}`)
      : snap ? snapShip(mmsi).then(v => v[0])
      : mockStateful(`recommendations_${mmsi}.json`, () => mockPerShip('recommendations', mmsi)),

    explain: mmsi => base ? getJson(`${base}/api/explain?mmsi=${mmsi}`)
      : snap ? snapShip(mmsi).then(v => v[1])
      : mockStateful(`explain_${mmsi}.json`, () => mockPerShip('explain', mmsi)),

    // the live "out of sync" meter: price signal vs where ships are heading, lag, official data age
    sync: () => base ? getJson(`${base}/api/sync`) : snap ? snapStateFile().then(st => st.sync) : getJson(`${MOCK}sync.json`),

    event: id => base ? getJson(`${base}/api/events/${id}`)
      : snap ? snapGet(`event_${id}.json`).catch(() => getJson(`${MOCK}event_${id}.json`)) : getJson(`${MOCK}event_${id}.json`),
  };
  return api;
})();

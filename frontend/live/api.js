/* API client. Talks to the backend, or to the files in mock/ when no backend is set.

   Pick the source in config.js (API_BASE), or override it with the page URL:
     index.html                               -> config.js API_BASE, or mock files if that's empty
     index.html?api=http://192.168.1.20:8000  -> teammate's backend on the same Wi-Fi
     index.html?api=http://localhost:8000     -> backend on this laptop
     index.html?api=mock                      -> example files, whatever config.js says
   If the chosen backend doesn't answer, everything falls back to the example files.

   Every function returns the same JSON shape either way (contract: build plan,
   "Teammate handover: the JSON contract"). */
const API = (() => {
  const cfg = window.LNG_CONFIG || {};
  const param = new URLSearchParams(location.search).get('api');
  const wanted = param === 'mock' ? null : (param || cfg.API_BASE || '').replace(/\/$/, '') || null;
  let base = null;          // set by ready(): the backend if it answered, else null (mock files)
  let fellBack = false;
  const MOCK = window.MOCK_BASE || '../../mock/';   // preview builds override this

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

  return {
    async ready() {
      if (wanted && await probe(wanted)) base = wanted;
      else fellBack = !!wanted;
      return this;
    },
    get source() {
      if (base) return `Live API · ${base}`;
      return fellBack ? `Example data · couldn't reach ${wanted}` : 'Example data (mock/)';
    },
    get isLive() { return !!base; },
    get base() { return base; },
    get fellBack() { return fellBack; },

    prices: () => base ? getJson(`${base}/api/prices`) : getJson(`${MOCK}prices.json`),
    contract: () => base ? getJson(`${base}/api/contract`) : getJson(`${MOCK}contract.json`),

    ships: () => base ? getJson(`${base}/api/ships`) : mockStateful('ships.json', () => getJson(`${MOCK}ships.json`)),

    // {panama: {state, note, source}, ...}: what each chokepoint's current state means, one line each
    routeNotes: () => base ? getJson(`${base}/api/route_notes`)
      : mockStateful('route_notes.json', () => getJson(`${MOCK}route_notes.json`)),

    // satellite sightings moved on to now (backend/gfw_sightings.py); none in the example files
    predicted: () => base ? getJson(`${base}/api/predicted`).catch(() => []) : Promise.resolve([]),

    routeLines: () => base ? getJson(`${base}/api/route_lines`) : getJson(`${MOCK}route_lines.json`),

    async routes() {
      if (base) return getJson(`${base}/api/routes`);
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
      mockRoutes = { ...(await this.routes()), ...changes };
      return { ...mockRoutes };
    },

    recommendations: mmsi => base ? getJson(`${base}/api/recommendations?mmsi=${mmsi}`)
      : mockStateful(`recommendations_${mmsi}.json`, () => mockPerShip('recommendations', mmsi)),

    explain: mmsi => base ? getJson(`${base}/api/explain?mmsi=${mmsi}`)
      : mockStateful(`explain_${mmsi}.json`, () => mockPerShip('explain', mmsi)),

    // the live "out of sync" meter: price signal vs where ships are heading, lag, official data age
    sync: () => base ? getJson(`${base}/api/sync`) : getJson(`${MOCK}sync.json`),

    event: id => base ? getJson(`${base}/api/events/${id}`) : getJson(`${MOCK}event_${id}.json`),
  };
})();

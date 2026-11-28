/* API client. Talks to the backend, or to the files in mock/ when no backend is set.

   Pick the source with the page URL:
     index.html                               -> mock files (default)
     index.html?api=http://192.168.1.20:8000  -> teammate's backend on the same Wi-Fi
     index.html?api=http://localhost:8000     -> backend on this laptop

   Every function returns the same JSON shape either way (contract: build plan,
   "Teammate handover: the JSON contract"). */
const API = (() => {
  const param = new URLSearchParams(location.search).get('api');
  const base = param && param !== 'mock' ? param.replace(/\/$/, '') : null;
  const MOCK = window.MOCK_BASE || '../../mock/';   // preview builds override this

  // In mock mode, POST /api/routes just keeps the state in memory.
  let mockRoutes = null;

  async function getJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    return res.json();
  }

  // Per-ship mock file if there is one, otherwise the plan's single example.
  async function mockPerShip(kind, mmsi) {
    try { return await getJson(`${MOCK}by_mmsi/${kind}_${mmsi}.json`); }
    catch { return getJson(`${MOCK}${kind}.json`); }
  }

  return {
    source: base ? `Live API · ${base}` : 'Example data (mock/)',
    isLive: !!base,

    ships: () => base ? getJson(`${base}/api/ships`) : getJson(`${MOCK}ships.json`),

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

    recommendations: mmsi => base ? getJson(`${base}/api/recommendations?mmsi=${mmsi}`) : mockPerShip('recommendations', mmsi),

    explain: mmsi => base ? getJson(`${base}/api/explain?mmsi=${mmsi}`) : mockPerShip('explain', mmsi),

    event: id => base ? getJson(`${base}/api/events/${id}`) : getJson(`${MOCK}event_${id}.json`),
  };
})();

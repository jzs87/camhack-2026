/* =====================================================================
   DATA — fake/simulated inputs. Replace these functions with real feeds
   (AIS positions, futures curves) without touching the model or UI.
   ===================================================================== */
const FakeData = (() => {
  const DAY = 86400000;

  // Sea-lane network. Coordinates [lat, lon]. "via" points keep lines off land.
  const nodes = {
    SAB:  { name: 'Sabine Pass', at: [29.73, -93.87], kind: 'origin' },
    RAS:  { name: 'Ras Laffan', at: [25.90, 51.60], kind: 'origin' },
    ROT:  { name: 'Rotterdam (Gate)', at: [51.95, 4.05], kind: 'hub' },
    TOK:  { name: 'Tokyo Bay', at: [35.30, 139.80], kind: 'hub' },
    GOM:  { name: 'Gulf of Mexico', at: [25.8, -89.0] },
    YUC:  { name: 'Yucatán Channel', at: [21.7, -85.8] },
    FLA:  { name: 'Florida Straits', at: [24.1, -81.5] },
    CAR:  { name: 'Caribbean', at: [15.0, -75.0] },
    ANE:  { name: 'Anegada Passage', at: [18.4, -63.9] },
    COL:  { name: 'Colón', at: [9.6, -79.9] },
    BAL:  { name: 'Balboa', at: [8.7, -79.5] },
    AZO:  { name: 'Mid-Atlantic', at: [36.5, -30.0] },
    USH:  { name: 'Western Approaches', at: [48.6, -6.5] },
    GIB:  { name: 'Gibraltar', at: [35.95, -5.6] },
    PSD:  { name: 'Port Said', at: [31.5, 32.3] },
    SUZ:  { name: 'Suez', at: [29.8, 32.55] },
    BAB:  { name: 'Bab el-Mandeb', at: [12.6, 43.4] },
    ARA:  { name: 'Arabian Sea', at: [16.0, 60.0] },
    HOR:  { name: 'Strait of Hormuz', at: [26.4, 56.6] },
    SRI:  { name: 'South of Sri Lanka', at: [5.5, 80.5] },
    SIN:  { name: 'Singapore', at: [1.2, 103.9] },
    LUZ:  { name: 'Luzon Strait', at: [20.8, 121.2] },
    CPE:  { name: 'Cape of Good Hope', at: [-36.0, 18.5] },
    SAT:  { name: 'South Atlantic', at: [0.0, -18.0] },
    MAD:  { name: 'Off Madagascar', at: [-28.0, 46.0] },
  };

  const edges = [
    { a: 'SAB', b: 'GOM', via: [[28.4, -92.0]] },
    { a: 'GOM', b: 'FLA', via: [[24.6, -84.5]] },
    { a: 'GOM', b: 'YUC', via: [[23.8, -87.0]] },
    { a: 'FLA', b: 'AZO', via: [[25.9, -79.8], [29.5, -77.5], [33.5, -60]] },
    { a: 'YUC', b: 'CAR', via: [[18.8, -84.0], [16.5, -80.0]] },
    { a: 'CAR', b: 'COL', via: [[11.5, -78.5]] },
    { a: 'CAR', b: 'ANE', via: [[16.5, -68.0]] },
    { a: 'ANE', b: 'AZO', via: [[26, -50]] },
    { a: 'ANE', b: 'SAT', via: [[10, -42], [4, -28]] },
    { a: 'COL', b: 'BAL', canal: 'panama', nm: 44 },
    { a: 'BAL', b: 'TOK', via: [[6.5, -81], [10, -92], [16, -110], [24, -135], [30, -160], [33, -180], [33.5, 165], [33.8, 150], [34.6, 140.1]] },
    { a: 'AZO', b: 'USH', via: [[43, -16]] },
    { a: 'USH', b: 'ROT', via: [[49.9, -3.0], [50.4, 0.0], [51.1, 1.8]] },
    { a: 'AZO', b: 'GIB', via: [[36.2, -12]] },
    { a: 'GIB', b: 'PSD', via: [[37.2, 0], [37.9, 8.5], [37.3, 11.7], [35, 19], [33.6, 27]] },
    { a: 'PSD', b: 'SUZ', canal: 'suez', nm: 88 },
    { a: 'SUZ', b: 'BAB', via: [[27.6, 33.9], [24, 36.2], [19.5, 38.8], [15, 41.8]] },
    { a: 'BAB', b: 'ARA', via: [[12.4, 46], [13.2, 51.5]] },
    { a: 'ARA', b: 'HOR', via: [[22.6, 60.3], [25.4, 57.6]] },
    { a: 'HOR', b: 'RAS', via: [[26.4, 54.2]] },
    { a: 'ARA', b: 'SRI', via: [[9.5, 70], [6.5, 76]] },
    { a: 'SRI', b: 'SIN', via: [[6.2, 88], [6.6, 95.6], [4.2, 99.2], [2.5, 101.4]] },
    { a: 'SIN', b: 'LUZ', via: [[4.5, 106], [11, 111.5], [17, 116]] },
    { a: 'LUZ', b: 'TOK', via: [[25, 126.3], [29.5, 131.5], [32.6, 136.5], [34.6, 139.9]] },
    { a: 'ARA', b: 'MAD', via: [[2, 57], [-12, 56.5], [-22, 52]] },
    { a: 'MAD', b: 'CPE', via: [[-35.5, 27]] },
    { a: 'CPE', b: 'SAT', via: [[-24, 7], [-10, -4]] },
    { a: 'SAT', b: 'USH', via: [[12, -24], [27, -20], [38, -15], [44, -11]] },
    { a: 'SAT', b: 'GIB', via: [[12, -24], [27, -18], [34, -10]] },
    { a: 'SRI', b: 'MAD', via: [[-5, 72], [-20, 60]] },
  ];

  const hubs = [
    { id: 'EU', node: 'ROT', market: 'TTF', label: 'Europe', port: 'Rotterdam (Gate)' },
    { id: 'AS', node: 'TOK', market: 'JKM', label: 'Asia', port: 'Tokyo Bay' },
  ];

  // Forward curves (illustrative). Spot today, then mid-month contracts.
  // TTF is quoted in €/MWh in reality; here everything is already $/MMBtu.
  const curveTable = {
    HH:  [3.50, 3.60, 3.70, 3.60, 3.40, 3.30, 3.30],
    TTF: [10.80, 11.30, 11.80, 11.50, 10.80, 10.20, 10.00],
    JKM: [12.50, 12.10, 11.40, 11.00, 10.70, 10.40, 10.30],
  };
  function curveDates(today) {
    const d = new Date(today);
    const out = [today];
    for (let k = 1; k <= 6; k++) out.push(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 15));
    return out;
  }
  function buildCurves(table, today) {
    const dates = curveDates(today);
    const c = {};
    for (const hub in table) c[hub] = table[hub].map((price, i) => ({ date: dates[i], price }));
    return c;
  }

  // Simulated fleet. daysOut = days since leaving the load port (or discharge port for ballast).
  // lane = which canals the ship's planned route avoids.
  const fleet = [
    { id: 'S01', name: 'Halden Crest',   imo: '9871201', from: 'SAB', to: 'TOK', status: 'laden',   daysOut: 6,  lane: { suez: true } },
    { id: 'S02', name: 'Meridian Frost', imo: '9871202', from: 'SAB', to: 'TOK', status: 'laden',   daysOut: 17, lane: { suez: true } },
    { id: 'S03', name: 'Solway Arc',     imo: '9871203', from: 'SAB', to: 'ROT', status: 'laden',   daysOut: 5,  lane: {} },
    { id: 'S04', name: 'Kestrel Bay',    imo: '9871204', from: 'RAS', to: 'TOK', status: 'laden',   daysOut: 6,  lane: {} },
    { id: 'S05', name: 'Ostra Lumen',    imo: '9871205', from: 'RAS', to: 'ROT', status: 'laden',   daysOut: 3,  lane: {} },
    { id: 'S06', name: 'Tarn Voyager',   imo: '9871206', from: 'RAS', to: 'ROT', status: 'laden',   daysOut: 9,  lane: { suez: true } },
    { id: 'S07', name: 'Brisa Austral',  imo: '9871207', from: 'SAB', to: 'TOK', status: 'laden',   daysOut: 3,  lane: { panama: true, suez: true } },
    { id: 'S08', name: 'Calder Point',   imo: '9871208', from: 'SAB', to: 'ROT', status: 'laden',   daysOut: 10, lane: {} },
    { id: 'S09', name: 'Vela Horizon',   imo: '9871209', from: 'RAS', to: 'TOK', status: 'laden',   daysOut: 12, lane: {} },
    { id: 'S10', name: 'Iona Strand',    imo: '9871210', from: 'SAB', to: 'TOK', status: 'laden',   daysOut: 1,  lane: { suez: true } },
    { id: 'S11', name: 'Sable Reach',    imo: '9871211', from: 'TOK', to: 'SAB', status: 'ballast', daysOut: 9,  lane: { suez: true } },
    { id: 'S12', name: 'Nordic Ember',   imo: '9871212', from: 'ROT', to: 'SAB', status: 'ballast', daysOut: 6,  lane: {} },
    { id: 'S13', name: 'Amberly Sound',  imo: '9871213', from: 'ROT', to: 'RAS', status: 'ballast', daysOut: 4,  lane: {} },
    { id: 'S14', name: 'Corran Tide',    imo: '9871214', from: 'RAS', to: 'TOK', status: 'laden',   daysOut: 1,  lane: {} },
  ];

  const defaults = {
    speedKn: 17.5, charterPerDay: 60000, fuelPerDay: 25000, borPerDay: 0.10, regasFee: 0.50,
    portFees: 500000, cargoMMBtu: 3600000, includeReturn: true, divertThreshold: 0.10,
    canals: { panama: { fee: 500000, waitDays: 2 }, suez: { fee: 600000, waitDays: 1 } },
  };

  /* --- the "feed" API the UI calls. Swap these for real sources later. --- */
  return {
    nodes, edges, hubs, defaults,
    curveTable: JSON.parse(JSON.stringify(curveTable)),
    buildCurves, curveDates,
    getFleet(graph, today, p) {
      const hubForNode = { ROT: 'EU', TOK: 'AS' };
      return fleet.map(f => {
        const sp = Model.shortestPaths(graph, f.from, p, { panama: !!f.lane.panama, suez: !!f.lane.suez });
        const r = Model.routeTo(sp, f.to);
        const marks = [];
        let idx = 0;
        marks.push({ i: 0, id: r.nodes[0] });
        r.legs.forEach((e, k) => { idx += e.pts.length - 1; marks.push({ i: idx, id: r.nodes[k + 1] }); });
        const track = Model.makeTrack(r.pts, marks);
        const start = today - f.daysOut * DAY;
        const home = f.status === 'laden' ? f.from : f.to;
        return {
          ...f, track, trackStart: start, loadDate: start, speedKn: p.speedKn,
          cargoMMBtu: f.status === 'laden' ? p.cargoMMBtu : 0,
          home, declared: hubForNode[f.to] || null, laneCanals: r.canals,
        };
      });
    },
  };
})();
if (typeof module !== 'undefined') module.exports = FakeData;

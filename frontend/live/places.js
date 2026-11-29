/* Fixed places on the map.
   Terminals are copied from TERMINALS in backend/ais_lng_test.py (approximate; keep the two in step).
   Destinations match the hubs the model prices: Europe (TTF) and Asia (JKM), plus the tender
   markets Egypt and South Asia (priced as estimates; only the pick for ships already heading there).
   app.js only draws a tender market if the backend's route lines include it (EXTRA_DESTINATIONS on). */
const PLACES = {
  terminals: [
    { name: 'Sabine Pass LNG', at: [29.74, -93.87] },
    { name: 'Golden Pass LNG', at: [29.76, -93.93], note: 'exporting since Apr 2026' },
    { name: 'Cameron LNG', at: [30.04, -93.33] },
    { name: 'Calcasieu Pass LNG', at: [29.78, -93.34] },
    { name: 'Freeport LNG', at: [28.94, -95.31] },
    { name: 'Corpus Christi LNG', at: [27.89, -97.27] },
    { name: 'Plaquemines LNG', at: [29.60, -89.90] },
    { name: 'Ras Laffan LNG', at: [25.92, 51.58], qatar: true },
  ],
  destinations: [
    { dest: 'Europe', port: 'Rotterdam (Gate)', hub: 'TTF', at: [51.95, 4.05] },
    // app.js draws every place on three copies of the world, so Tokyo Bay also appears at -220.2°,
    // where the Panama route arrives across the Pacific.
    { dest: 'Asia', port: 'Tokyo Bay', hub: 'JKM', at: [35.30, 139.80] },
    { dest: 'Egypt', short: 'Egypt', port: 'Ain Sokhna', hub: 'tender', price: 'TTF + $1.50', at: [29.65, 32.36], tender: true, always: true },   // shown even when the backend doesn't price it
    { dest: 'South Asia', short: 'S. Asia', port: 'Dahej', hub: 'WIM', price: 'JKM − $0.38 (West India Marker)', at: [21.71, 72.56], tender: true },
  ],
  chokepoints: [
    // far: the label sits away from the canal on a short leader line, so ships in the canal stay visible
    { id: 'panama', name: 'Panama', at: [9.1, -79.7], dir: 'left', far: true },
    { id: 'suez', name: 'Suez', at: [30.6, 32.4], dir: 'left' },
    { id: 'hormuz', name: 'Hormuz', at: [26.5, 56.4], dir: 'right' },
  ],
};

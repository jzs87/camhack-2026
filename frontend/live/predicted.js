/* Predicted positions of LNG carriers out at sea, from satellite sightings (Global Fishing Watch, about
   4 days delayed) moved on along their US route to now: GET /api/predicted (engine/predict.py).
   Faded grey ships with a dotted line back to the last sighting, not clickable, and kept out of every
   count and number. Remove by deleting this file's script tag in index.html. */
(() => {
  const C_GREY = getComputedStyle(document.documentElement).getPropertyValue('--outside').trim() || '#8a9ea6';
  let list = [];
  window.EXTRA_SHIPS = () => list.map((p, i) => ({
    mmsi: -(i + 1), name: p.name, lat: p.lat, lon: p.lon, heading: p.heading, trail: null,
    color: C_GREY, estimated: true, estTrack: p.track,
    sub: `predicted · seen by satellite ${Math.round(p.hours_since / 24)}d ago`,
    title: `${p.name} · LNG carrier, likely US cargo to ${p.dest} (${p.route === 'Direct' ? 'direct' : 'via ' + p.route}). `
      + `Last seen by satellite ${p.last_sighting.at.slice(0, 16).replace('T', ' ')} UTC; position now predicted at `
      + `${p.speed_kn} kn along the route, give or take ${p.uncertainty_nm} nm. Data: Global Fishing Watch.` }));

  function note() {
    let el = document.getElementById('predNote');
    const host = document.getElementById('shipsUs');
    if (!host) return;
    if (!el) { el = document.createElement('p'); el.id = 'predNote'; el.className = 'pred-note'; host.after(el); }
    const eu = list.filter(p => p.dest === 'Europe').length;
    el.hidden = !list.length;
    el.innerHTML = list.length ? `<i class="pred-dot"></i><b>${list.length} more LNG carriers at sea</b>, predicted from satellite sightings `
      + `about 4 days old (${eu} to Europe, ${list.length - eu} to Asia). Grey and faded on the map; not counted above. `
      + `<span class="muted">Data: Global Fishing Watch.</span>` : '';
  }

  async function load() {
    if (document.body.classList.contains('mode-2022')) return;
    try { list = await API.predicted(); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    note();
    if (window.LiveApp) window.LiveApp.drawShips();
  }
  // after the app has loaded its own data
  window.addEventListener('load', () => { setTimeout(load, 2500); setInterval(load, 5 * 60000); });
})();

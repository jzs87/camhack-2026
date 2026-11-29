/* Predicted positions of LNG carriers out at sea, from satellite sightings (Global Fishing Watch, about
   4 days delayed) moved on along their US route to now: GET /api/predicted (engine/predict.py).
   The ships are priced and drawn by app.js from /api/ships (position "predicted": faded, with a dotted
   line back to the last sighting); this adds the note under the ship list. Remove by deleting this file's script tag in index.html. */
(() => {
  let list = [];
  // The ships themselves now come priced in /api/ships (position "predicted"); this only adds the note.

  function note() {
    let el = document.getElementById('predNote');
    const host = document.getElementById('shipsUs');
    if (!host) return;
    if (!el) { el = document.createElement('p'); el.id = 'predNote'; el.className = 'pred-note'; host.after(el); }
    const eu = list.filter(p => p.dest === 'Europe').length;
    el.hidden = !list.length;
    el.innerHTML = list.length ? `<i class="pred-dot"></i><b>${list.length} of these ships were seen by satellite</b> about 4 days ago `
      + `(${eu} to Europe, ${list.length - eu} to Asia) and are shown faded at their predicted position now, priced like the rest. `
      + `<span class="muted">Data: Global Fishing Watch.</span>` : '';
  }

  async function load() {
    if (document.body.classList.contains('mode-2022')) return;
    try { list = await API.predicted(); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    note();
  }
  // after the app has loaded its own data
  window.addEventListener('load', () => { setTimeout(load, 2500); setInterval(load, 5 * 60000); });
})();

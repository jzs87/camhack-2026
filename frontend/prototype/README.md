# Frontend prototype (simulated data)

Single-page interface prototype for the LNG Navigator. Everything here runs on **fake data**: a simulated fleet of 14 carriers and illustrative forward curves. It is for testing the interface, not the numbers.

Live version: https://claude.ai/artifact/FwYbS6T6rYFvHnQHz8Wpxd

## Open it

Open `lng-navigator.standalone.html` in a browser. Leaflet loads from cdnjs, so you need an internet connection.

## Files

| File | What it is |
|---|---|
| `src/model.js` | Pure model: sea-lane graph, shortest routes with canal closures, netback per destination, per-ship verdict. No DOM, so it ports to Python (`netback.py` / `routes.py`). |
| `src/data-fake.js` | Fake inputs: sea-lane nodes and edges, fleet, forward curves, default parameters. **Swap this for real feeds:** `getFleet()` becomes the AIS feed, `curveTable` becomes the futures data. |
| `src/index.template.html` | The interface: map, fleet list, selected-cargo panel, curve chart, scenarios, assumptions. |
| `build.js` | Inlines everything into one file: `node build.js` |
| `lng-navigator.html` | Built page body (the published artifact) |
| `lng-navigator.standalone.html` | Same page as a full HTML document, for opening from disk |
| `vendor/` | Leaflet 1.9.4 CSS (BSD-2, see `LEAFLET-LICENSE`) and Natural Earth 1:110m land outline (public domain), inlined at build time |

Edit files in `src/`, then run `node build.js` to rebuild both HTML files.

## Not real

All prices in `data-fake.js` are illustrative, and the JKM curve is deliberately backwardated so the spot vs arrival flip happens. Real figures are in `data/market_data_2026-11-28.json` and are very different, for example TTF and JKM both around $28/MMBtu.

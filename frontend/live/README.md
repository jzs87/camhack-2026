# Live mode

Step 1 of the live UI: dark map with the US Gulf export terminals, Ras Laffan, the two destinations (Rotterdam for TTF, Tokyo Bay for JKM), the three chokepoints and every route line, coloured by destination and dashed when a chokepoint is restricted or closed.

## Quickest: double-click

Open `live-standalone.html` (double-click it, or drag it into Chrome). No Terminal or server needed. It tries the backend in `config.js` first and falls back to the example files built into it. It needs an internet connection for the map tiles. It's generated, so after changing the page or the mocks run `python3 frontend/live/build_standalone.py` from the repo root.

## Run it with a server

Browsers block `fetch` from `file://`, so serve the repo root:

```
python3 -m http.server 8080
```

### Point it at the teammate's backend

1. On the teammate's laptop, `ipconfig getifaddr en0` prints its address, e.g. `192.168.1.20`.
2. Put it in `config.js`: `API_BASE: 'http://192.168.1.20:8000'`.
3. Reload the page. The badge turns green and shows the address.

If the backend doesn't answer within 2.5 s (venue Wi-Fi often blocks laptop-to-laptop traffic), the page falls back to the example files and the badge turns amber: "couldn't reach ...". Get both laptops on the same phone hotspot and reload.

You can also override `config.js` from the link. Open one of:

- `http://localhost:8080/frontend/live/` uses `config.js` (example files while `API_BASE` is empty)
- `http://localhost:8080/frontend/live/?api=mock` always uses the example files
- `http://localhost:8080/frontend/live/?api=http://TEAMMATE-ADDRESS:8000` uses the teammate's backend on the same network
- `http://localhost:8080/frontend/live/?api=http://localhost:8000` uses a backend on this laptop (`python3 -m backend.devserver`)

The badge in the top right says which source is in use. Chrome may ask to allow access to devices on your local network the first time you use `?api=`: allow it.

## Files

- `config.js`: the backend address
- `api.js`: one function per endpoint; mock files or real API, same JSON either way
- `places.js`: terminals (copied from `backend/ais_lng_test.py`), destinations, chokepoint label positions
- `app.js`: map, side panel, and the box that opens beside a ship you click
- `style.css`: projector-first styling

## Next

Ships and trails (`API.ships()`), chokepoint toggles (`API.setRoutes()`), netback table (`API.recommendations()`), "why" card (`API.explain()`).

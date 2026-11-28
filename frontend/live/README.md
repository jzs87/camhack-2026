# Live mode

Step 1 of the live UI: dark map with the US Gulf export terminals, Ras Laffan, the two destinations (Rotterdam for TTF, Tokyo Bay for JKM), the three chokepoints and every route line, coloured by destination and dashed when a chokepoint is restricted or closed.

## Run it

Browsers block `fetch` from `file://`, so serve the repo root:

```
python3 -m http.server 8080
```

Then open one of:

- `http://localhost:8080/frontend/live/` uses the example files in `mock/`
- `http://localhost:8080/frontend/live/?api=http://TEAMMATE-ADDRESS:8000` uses the teammate's backend on the same network
- `http://localhost:8080/frontend/live/?api=http://localhost:8000` uses a backend on this laptop (`python3 -m backend.devserver`)

The badge in the top right says which source is in use. Chrome may ask to allow access to devices on your local network the first time you use `?api=`: allow it.

## Files

- `api.js`: one function per endpoint; mock files or real API, same JSON either way
- `places.js`: terminals (copied from `backend/ais_lng_test.py`), destinations, chokepoint label positions
- `app.js`: map and side panel
- `style.css`: projector-first styling

## Next

Ships and trails (`API.ships()`), chokepoint toggles (`API.setRoutes()`), netback table (`API.recommendations()`), "why" card (`API.explain()`).

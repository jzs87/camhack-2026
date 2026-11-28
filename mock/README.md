# Mock API responses

Example responses for every endpoint in the build plan's JSON contract, so the UI can be built before the backend is live.

**The ships are made up** (names start with `EXAMPLE`, MMSIs start with `999`). The netbacks and "why" cards are real model output for those ships on the 28 Nov market snapshot. `event_2022.json` is hand-written with **placeholder numbers**: never show it as data.

| File | Endpoint |
|---|---|
| `ships.json` | `GET /api/ships` |
| `routes.json` | `GET /api/routes` (and the reply to `POST /api/routes`) |
| `route_lines.json` | `GET /api/route_lines` |
| `recommendations.json` | `GET /api/recommendations?mmsi=` (first ship the model disagrees with) |
| `explain.json` | `GET /api/explain?mmsi=` (same ship) |
| `by_mmsi/*_<mmsi>.json` | the same two endpoints for every example ship, covering each card variant: disagreement, agreement, `FOR ORDERS`, Egypt (outside the model), Panama watch, Hormuz watch |
| `event_2022.json` | `GET /api/events/2022` |
| `prices.json` | `GET /api/prices` (today's HH, TTF and JKM; here from the 28 Nov snapshot, since the generator runs with live prices off) |

Regenerate from the backend after it changes (run from the repo root):

```
python3 -m mock.make_mocks
```

It needs the backend from `main` (with `/api/prices`). On 28 Nov these files were generated from `main` at 6cd6be2, where the live toggles start with Suez and Hormuz restricted.

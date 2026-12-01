# Mock API responses

Example responses for every endpoint in the build plan's JSON contract, so the UI can be built before the backend is live.

**The ships are made up** (names start with `EXAMPLE`, MMSIs start with `999`). The netbacks and "why" cards are real model output for those ships on the 28 Nov market snapshot. `event_2022.json` and `event_2026.json` are the real history replays (sourced). `make_mocks` doesn't touch them.

| File | Endpoint |
|---|---|
| `ships.json` | `GET /api/ships` |
| `routes.json` | `GET /api/routes` (and the reply to `POST /api/routes`) |
| `route_lines.json` | `GET /api/route_lines` |
| `recommendations.json` | `GET /api/recommendations?mmsi=` (first ship the model disagrees with) |
| `explain.json` | `GET /api/explain?mmsi=` (same ship) |
| `by_mmsi/*_<mmsi>.json` | the same two endpoints for every example ship, covering each card variant: disagreement, agreement, `FOR ORDERS`, Egypt (outside the model), Panama watch, Hormuz watch |
| `event_2022.json` | `GET /api/events/2022` |

Regenerate from the backend after it changes (run from the repo root):

```
python3 -m mock.make_mocks
```

## The saved snapshot (snapshot/)

`python3 -m mock.make_snapshot` saves the live API's answers on the real recorded ships into `snapshot/` (see the docstring for the layout). The page uses it when the backend can't be reached, so the public demo works with the laptop off. Unlike the files here, those ships are real.

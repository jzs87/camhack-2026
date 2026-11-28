# LNG Arbitrage Navigator — CamHack 2026

**Theme: "out of sync."** Gas prices move in seconds, but LNG ships take 2–6 weeks to cross an ocean. We build a live map of LNG carriers leaving the US Gulf. It shows where each ship is going, where the economics say it *should* go, and **why the two differ**. A history mode replays past crises (2022 Europe, 2026 Hormuz) to show the lag between the price signal and the cargo response.

## Who owns what

| Area | Owner | Files |
|---|---|---|
| Engine: netback model, routes, "why" explainer, historical data | TBD | `netback.py`, `routes.py`, `explain.py`, `history/`, `data/` |
| Live AIS feed, FastAPI backend, Leaflet map | TBD | `backend/`, `frontend/` |

The contract between the two halves is the Python `evaluate()` interface and the JSON formats in [`docs/teammate_handover_model_and_history.md`](docs/teammate_handover_model_and_history.md).

## Docs

- [`docs/teammate_handover_model_and_history.md`](docs/teammate_handover_model_and_history.md): model, routes, explainer, history and checkpoints
- [`docs/LNG_Navigator_MVP_handover.md`](docs/LNG_Navigator_MVP_handover.md): spec for the single-page HTML prototype
- [`data/market_data_2026-11-28.json`](data/market_data_2026-11-28.json): price snapshot with sources (refresh before the demo)

## Working together

1. Clone the repo: `git clone https://github.com/jzs87/camhack-2026.git`
2. Before you start, run `git pull`.
3. Commit small and often, then `git push`. If a push is rejected, `git pull` first and resolve any conflicts.
4. Stick to your own files where you can. That keeps merge conflicts rare.

## Rules

- Never invent a number. Mark estimated or illustrative values with `"estimate": true` so the UI can label them.
- Every historical data point carries a `source_url`.
- Keep API keys (`.env`) and `*.sqlite` out of git. `.gitignore` already covers them.

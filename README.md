# LNG Arbitrage Navigator — CamHack 2026

**Theme: "out of sync."** Gas prices move in seconds, but LNG ships take 2–6 weeks to cross an ocean. We build a live map of LNG carriers leaving the US Gulf. It shows where each ship is going, where the economics say it *should* go, and **why the two differ**. A history mode replays past crises (2022 Europe, 2026 Hormuz) to show the lag between the price signal and the cargo response.

## Who owns what

The work splits by language. The contract between the two halves is the JSON in [`docs/teammate_handover_ui_and_data.md`](docs/teammate_handover_ui_and_data.md); the UI builds against mock files in `mock/` until the backend serves the real thing.

| Area | Owner | Files |
|---|---|---|
| Python: live AIS feed, FastAPI backend, netback model, routes, "why" explainer, event logic | jzs87 | `backend/`, `engine/`, `tests/` |
| UI (live and history modes) and historical data collection | neeravssoni | `frontend/`, `mock/`, `data/*.csv` |

## Docs

- [Build plan](https://claude.ai/artifact/FBvHtHrMc9FpFkYTF3fSM3) (Claude doc): schedule, checkpoints, risks, demo script
- [`docs/handover_python_side.md`](docs/handover_python_side.md): **start here if you're a new Claude session on the Python side**: what's done, what's running, gotchas, next tasks
- [`docs/engine_spec_model_and_explainer.md`](docs/engine_spec_model_and_explainer.md): the Python side: model, routes, explainer, history logic
- [`docs/teammate_handover_ui_and_data.md`](docs/teammate_handover_ui_and_data.md): the UI side: screens, API contract with mock examples, data to collect
- [`docs/LNG_Navigator_MVP_handover.md`](docs/LNG_Navigator_MVP_handover.md): original single-page prototype spec (superseded, kept for reference)
- [`data/market_data_2026-11-28.json`](data/market_data_2026-11-28.json): price snapshot with sources (refresh before the demo)

## Running things

- Live AIS recorder: `python backend/ais_lng_test.py --minutes 120` (needs `pip install websockets certifi`, `AISSTREAM_API_KEY` and, on macOS, `export SSL_CERT_FILE=$(python3 -m certifi)`)
- Model demo on today's prices: `python -m engine.demo`
- API (all six endpoints from the build plan's contract), from the repo root:
  - zero-install: `AIS_DB="/path/to/ais_lng.sqlite" python3 -m backend.devserver` -> http://localhost:8000/api/ships
  - or FastAPI: `pip install fastapi uvicorn`, then `AIS_DB=... uvicorn backend.app:app --reload --port 8000`
- History events: computed live by the API from `data/prices_monthly.csv` and `data/doe_flows_monthly.csv`; `python -m engine.events build` also writes `data/events/<id>.json`. Blank templates for every data file are in `data/templates/`.
- Tests: `python -m pytest tests`
- Advanced pricing is **on by default**. Each part runs when its data is there and falls back to standard pricing on its own when the data is missing or the part fails; `GET /api/prices` reports what is actually in use (`pricing_used`). `PRICING=standard` in front of the API command switches all of it off (the old default). It
  - blends neighbouring futures months by arrival day (a ship arriving 30 Dec is priced partly on January) when live curves are loaded;
  - runs history mode on the futures prices known when each cargo loaded (no hindsight; `basis` in the event JSON). If that finds no clean switch (2026 does not), the event falls back to the standard view with a `basis_note`. 2022 on this basis: gap opens Dec 2021, ~$8.4bn left on the table (standard: Feb 2022, ~$9.3bn);
  - adds `value_of_waiting` to `/api/recommendations`: a Monte Carlo (5,000 paths built from 3 years of real JKM-TTF moves) of the chance the other destination wins by arrival, and whether waiting 7/14/30 days before choosing pays. Code: `engine/uncertainty.py`.
  - The LNG discount to TTF was already in the standard model (`Params.regas_fee` = $0.58, sourced).

Deadline: submissions close **14:30 Sunday 29 November**; feature freeze 11:30 Sunday.

## Working together

1. Clone the repo: `git clone https://github.com/jzs87/camhack-2026.git`
2. Before you start, run `git pull`.
3. Commit small and often, then `git push`. If a push is rejected, `git pull` first and resolve any conflicts.
4. Stick to your own files where you can. That keeps merge conflicts rare.

## Rules

- Never invent a number. Mark estimated or illustrative values with `"estimate": true` so the UI can label them.
- Every historical data point carries a `source_url`.
- Keep API keys (`.env`) and `*.sqlite` out of git. `.gitignore` already covers them.

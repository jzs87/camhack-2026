# Handover: LNG Arbitrage Navigator, Python side (as of Sat 28 Nov 2026, 13:20)

You're picking up the **Python side** of a two-person CamHack 2026 entry mid-hackathon. Read this, then the repo README, then the build plan. Don't redo anything listed as done.

## The essentials

- **Hackathon:** CamHack 2026, theme "out of sync". Hacking started **10:00 Sat 28 Nov**. **Submissions close 14:30 Sun 29 Nov.** Feature freeze 11:30 Sun; aim to submit by 14:00.
- **Team:** the person you're helping owns everything in Python (GitHub `jzs87`). Teammate **Neerav** (`neeravssoni`) owns the UI and collects the historical data. He works on the `live-ui` branch.
- **Repo:** `jzs87/camhack-2026` (private). The user's Claude account has GitHub connected with push access; attach the repo to your session and clone it. On the user's Mac it's cloned at `~/Documents/camhack-2026`.
- **Build plan (Claude doc, source of truth for schedule and the JSON contract):** https://claude.ai/artifact/FBvHtHrMc9FpFkYTF3fSM3. The section "Teammate handover: the JSON contract" plus the "Agreed"/"Added" notes under it are the API contract. **The contract wins over any example in older docs.**
- **Claude project:** "CamHack 2026" holds the market snapshot, the engine spec and the UI handover.

## The product

A live map of LNG carriers leaving the US Gulf that shows where each ship is going, where the netback model says it should go, and **why the two differ** ("why" cards, labelled "possible reasons"). A history mode replays the 2022 European energy crisis and the 2026 Strait of Hormuz closure: when the price gap opened, when cargoes followed, the lag, and the reasons in **months and dollars**. Chokepoint toggles (Panama, Suez/Red Sea, Hormuz; open / restricted / closed) change routes and netbacks live. Pitch line: "Gas prices tell ships where to go. We check whether they listened, and when they didn't, we explain why."

## Market context (gathered 28 Nov 2026; see `data/market_data_2026-11-28.json` for sources)

Henry Hub Dec-26 settled $3.269; TTF about EUR 85-88/MWh (about $28/MMBtu at EURUSD ~1.097); JKM Jan-27 $28.40; Atlantic charter about $31k/day (13 Nov, falling since). Europe and Asia are nearly level, so voyage time, freight and route closures decide the destination. 2026 context: the Strait of Hormuz was effectively closed early in the year (US/Israel-Iran conflict; QatarEnergy halted LNG). Flows have partly recovered since. EU storage is about 67% vs a five-year norm in the high 80s. Golden Pass LNG has been exporting since April 2026. **Open question:** current Red Sea status for LNG carriers.

## What's done (all in the repo, 50 tests passing: `python3 -m pytest tests`)

| Area | Files | Notes |
|---|---|---|
| Netback model | `engine/netback.py`, `engine/routes.py`, `engine/prices.py` | 7 routes (US Gulf and Qatar to Europe/Asia), 3 chokepoints x 3 states, netback on spot and arrival-date prices, out-of-sync detection. `python3 -m engine.demo` prints scenarios. Today Europe beats Asia-via-Panama by ~$0.66/MMBtu |
| API | `backend/service.py` (logic), `backend/devserver.py` (stdlib server), `backend/app.py` (FastAPI wrapper) | Endpoints: `/api/ships`, `/api/recommendations?mmsi=`, `GET/POST /api/routes`, `/api/route_lines`, `/api/explain?mmsi=`, `/api/events/{2022,2026}`. Ships carry a `region` field (`us_gulf`/`panama`/`hormuz`) |
| Live prices, what-if, replay | `backend/live_prices.py`, `backend/replay.py` | `GET /api/prices` (live HH/TTF/JKM, ~10 min delayed, 5-min refresh; markets shut at weekends so it shows Friday's close), `POST /api/prices` `{"ttf": 20}` = percent "what if" shock on every model output (`{"reset": true}` clears), `GET /api/replay` = model re-run hourly over the last 5 trading days (JKM path interpolated, flagged) ending on the live frame. All extra endpoints: no existing contract field changed |
| Destination guessing | `backend/destinations.py` | AIS text to Europe/Asia/Egypt/Other; course fallback. Egypt/Other never "disagree" (Egypt is history-only; see the plan's Africa note) |
| Live "why" cards | `Service.explain` | Measured: arrival vs spot prices, route constraints, freight (needs `data/freight_points.csv`), decision lag (model re-run on `data/prices_monthly.csv` 45 days before today, with 30/60-day picks in the signal; needs rows for the last 2-3 months). Listed without numbers: contracts |
| AIS recorder | `backend/ais_lng_test.py` | aisstream.io WebSocket, 3 areas (`--regions` to choose), SQLite. LNG rule: LIKELY = on names list, OR moored (<1 kn) within 6 km of a terminal with known length ≥250 m, OR LNG-shaped tanker declaring a US LNG port (arriving to load). POSSIBLE = LNG-shaped tanker |
| Diagnostic | `backend/diagnose.py` | Ships near each terminal and why they count |
| History events | `engine/events.py` | gap_opened (model pick switches for 2+ months), flows_shifted (target share crosses the before/after midpoint), lag, `why` with `gap`, `gap_total_usd`, reasons with `effect_months` and `effect`. Computed live by the API once `data/prices_monthly.csv` and `data/doe_flows_monthly.csv` exist. Tested on synthetic data only |
| Data templates | `data/templates/` | Header-only versions of every data file Neerav fills |
| Docs | `docs/engine_spec_model_and_explainer.md`, `docs/teammate_handover_ui_and_data.md` | Engine spec and UI handover |

## What's running on the user's Mac right now

| Terminal window | Command | Notes |
|---|---|---|
| Recorder | `caffeinate -i python3 ais_lng_test.py --minutes 1800` in `~/Documents/CamHack 2026` (a copy of the repo's recorder, with its own `.venv`) | Writes `~/Documents/CamHack 2026/ais_lng.sqlite`. Started 13:13, all 3 areas. **Never stop it** except to upgrade: then `cp ~/Documents/camhack-2026/backend/ais_lng_test.py ~/Documents/CamHack\ 2026/` and rerun the same command in the same tab (the env vars live there) |
| API | `AIS_DB="$HOME/Documents/CamHack 2026/ais_lng.sqlite" python3 -m backend.devserver` in `~/Documents/camhack-2026` | localhost:8000. After a `git pull`: Ctrl+C and rerun. The traceback on Ctrl+C is normal |
| Spare | — | For diagnostics, git, `--report` |

Neerav reaches the API at `http://<user's IP>:8000` (`ipconfig getifaddr en0`); if venue Wi-Fi isolates clients, use a phone hotspot. The IP changes on reconnect.

## Gotchas already solved (don't rediscover them)

- **The user's Mac runs Python 3.15.** FastAPI/pydantic may not install, so use `backend.devserver` (no dependencies). The recorder's venv only needs `websockets` and `certifi`.
- **`SSLCertVerificationError`:** in the recorder tab, `export SSL_CERT_FILE=$(python3 -m certifi)`. Also `export AISSTREAM_API_KEY=...` (the user has the key; **never** ask them to paste it in chat or put it in the repo). Both must be re-exported in any new Terminal tab.
- **aisstream times out** 4-5 times on every (re)connect, then connects. The recorder retries automatically, so be patient.
- **Free AIS coverage:** good around Sabine Pass/Cameron; **none at Freeport or Plaquemines**, little at Corpus Christi. Live map = "the Sabine Pass corridor". Ships at US terminals broadcast the US port, so `guessed_dest` is null until they depart. "Disagrees" fires on departing ships and Panama ships.
- **Git on the Mac** uses a GitHub personal access token (classic, `repo` scope) as the password, stored in Keychain. No `gh` CLI installed.
- **Commits** from your session: end messages with the attribution lines your session asks for. Push with `git -c push.negotiate=true push origin HEAD:main`.
- **The user is a student** working fast and wants **exact step-by-step instructions** ("tell me exactly what to do"), with copy-paste commands, which Terminal window to use, and what they should see.

## Next tasks (in order)

1. **Unblock data with Neerav.** He fills `data/` from `data/templates/` (formats are also in the plan's "Data files the backend reads" table). Priority: `prices_monthly.csv` and `doe_flows_monthly.csv` for 2021-22, then `forward_curves.json`, then `route_status.csv` (verified dates) and `lng_carriers.txt`.
2. **~14:00:** check `/api/ships` for departures, Panama and Hormuz ships with real destinations; tune the LNG rule if needed (use `backend/diagnose.py`). Check whether Hormuz has any coverage.
3. **Decision-lag reason on live cards:** re-run the model on prices ~45 days before the ship's load date. Needs price history (monthly CSV or forward curves).
4. **When the 2022 CSVs land:** `python3 -m engine.events build`, sanity-check gap_opened, flows_shifted and lag against what's known (EIA: US LNG to Europe +141% in 2022, Europe 64% of US exports; Asia led in 2020-21), and tune `PERSIST_MONTHS` / `DECISION_LAG_MONTHS` if the result is silly. Then the 2026 event.
5. **Help merge Neerav's `live-ui` branch** with the real API; check every field against the contract.
6. Optional if both checkpoints are hit (18:00 Sat: live ships on the map with best_dest; 23:00 Sat: one live disagreement explained, 2022 data in): Claude-written card summaries, Africa region (TTF + premium, labelled estimate), MarineCadastre track replay (`tracks` stays null otherwise), Monte Carlo (dropped from scope unless way ahead).
7. **Sun:** backup recording of the live feed for the demo, check every on-screen number against its source, Devpost write-up. Freeze 11:30, submit by 14:00.

## Rules the team agreed

Never invent a number; label estimates (`estimate`/`estimated` flags); every historical row has a `source_url`; keep API keys and `*.sqlite` out of git; stick to your own files to avoid merge conflicts; no new contract fields without telling Neerav (note them under the plan's contract).

| Voyage recorder | Second recorder for mid-voyage spots (Florida Straits, Yucatan, Gibraltar, Channel, Cape): run from the repo with `--regions voyage --db ~/Documents/CamHack\ 2026/ais_voyage.sqlite`. The API reads it when `AIS_DB_EXTRA` points at that file. Positions are throttled to one per ship per 30 s and small craft are skipped. LNG-shaped ships declaring a European or Asian import port now count as LIKELY. Ships in these areas with draught under 10.5 m are treated as empty (shown, not priced) |

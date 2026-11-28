# Handover: LNG Arbitrage Navigator - UI and historical data

You (or your Claude) own **everything on screen** plus the **historical data** behind it. Your teammate owns everything in Python: the live AIS feed, the netback model, the explainer and the FastAPI backend. The only contract between you is the JSON below. **Build against the mock files from the start**, so you never wait for the backend, then switch to the real API at the Saturday 18:00 checkpoint.

Full plan: "LNG Arbitrage Navigator: Build Plan" doc in the CamHack 2026 project. Submission closes **14:30 Sunday 29 November**.

## The product in one paragraph

CamHack 2026, theme **"out of sync"**. Gas prices move in seconds; LNG ships take 2-6 weeks to cross. We build a live map of LNG carriers leaving the US Gulf that shows where each ship is going, where the economics say it should go, and **why the two differ**. A history mode replays past crises (2022 Europe, 2026 Hormuz) to show when the price gap opened, when cargoes changed direction, and the lag between them.

Right now Europe (about $28/MMBtu) and Asia (JKM $28.40) pay almost the same, while US gas costs about $3.30. That's why voyage time, freight and route closures decide where a cargo should go.

## Your scope

1. **The web app**: one page, two modes (Live and History), built with Leaflet. Plain HTML/JS or React + Vite, whichever you're fastest in.
2. **Historical data**: fill the CSVs in `data/` described below, with a source URL on every row.
3. **Route-status research**: when each chokepoint was open, restricted or closed.
4. **Story**: event write-ups, slides and the demo script (with your teammate).

## Screens

### Live mode

- **Map (about 70% of the width)**, dark basemap (e.g. CartoDB Dark Matter). Markers for the export terminals (Sabine Pass, Cameron, Calcasieu Pass, Freeport, Corpus Christi, Plaquemines) and the two destinations (Rotterdam, Tokyo Bay).
- **Ships**: one marker per LNG carrier with a short trail. Colour = whether the ship's likely destination matches the model's pick (agree / disagree / undecided). Click a ship to open its "why" card.
- **Routes**: every route as a line. The model's best route is bright and thick, other open routes thin, closed routes dashed red, restricted routes dashed amber.
- **Side panel**:
  - Origin selector (US Gulf / Qatar), load date
  - **Chokepoint toggles**: Panama, Suez/Red Sea, Hormuz, each open / restricted / closed. Changing one re-calls the API and redraws.
  - A results table: destination, route, days, voyage cost, netback on today's prices, netback on arrival-date prices, with the best one highlighted
  - A **freight slider** (charter $/day) for "what if freight spikes?"
  - An **"out of sync" callout** whenever the spot and arrival-date rankings disagree, e.g. "On today's prices this cargo goes to Asia; on prices at arrival (day 24), Europe pays $0.40 more."

### "Why" card (opens on a ship)

- Headline: "Heading to Europe; model prefers Asia by $0.84/MMBtu"
- The ranked factors as horizontal bars (each factor's $/MMBtu effect) with a one-line evidence note under each
- Flags as small chips: "Contract cargo likely", "FOR ORDERS", "EU storage low"
- Footer label, always shown: "Possible reasons - we can't see private contracts"

### History mode

- **Event picker**: 2022 European energy crisis, 2026 Strait of Hormuz closure
- **Timeline chart** under the map: monthly prices (Henry Hub, TTF, JKM) on top; US LNG export share to Europe vs Asia below. Mark the **signal month** (the model flips) and the **response month** (flows follow), with the **lag in months** labelled between them. **This chart is the money shot of the demo.**
- **Map**: the chokepoint toggles are set automatically from the route-status table for the selected month (the user can still flip them for a "what if?"). Optional: replay ship tracks near the US coast.
- **Write-up panel**: two or three sentences per event, with sources

### Design notes

- It's shown on a projector: large type, high contrast, one accent colour for "the model's pick" and one for "disagreement".
- Anything estimated (JKM history, freight between reported points) carries a small "estimate" tag.
- Build for the 3-minute demo first and polish second.

## API contract (and your mock files)

> **Source of truth:** the JSON contract now lives in the build plan doc (section "Teammate handover: the JSON contract", https://claude.ai/artifact/FBvHtHrMc9FpFkYTF3fSM3). Where this file differs, the plan wins. Route line shapes for the map are in `data/route_lines.json` (each route has `dest` and `route` labels matching the contract).

Save each example as a file in `mock/` and point the UI at it until 18:00. **All values below are made-up placeholders for the mocks, not real data.**

`GET /api/ships/live`
```json
[
  {"mmsi": 123456789, "name": "EXAMPLE GAS", "lat": 29.74, "lon": -93.87, "sog": 0.1, "cog": 90,
   "destination_declared": "FOR ORDERS", "destination_inferred": "undecided",
   "model_best": "nw_europe", "agreement": "undecided", "lng_label": "LIKELY",
   "last_seen": "2026-11-28T12:30:00Z",
   "trail": [[29.70, -93.80], [29.72, -93.84], [29.74, -93.87]]}
]
```

`GET /api/routes`
```json
[
  {"id": "usg_asia_panama", "origin": "us_gulf", "destination": "ne_asia",
   "chokepoints": ["panama"], "distance_nm": 9200,
   "waypoints": [[29.73, -93.87], [21.8, -85.8], [9.35, -79.9], [8.9, -79.55], [25.0, -160.0], [35.3, -220.2]]}
]
```
Note the last point: the Panama-Tokyo line crosses 180 degrees, so the backend sends continuous longitudes (Tokyo as -220.2) and Leaflet draws it across the Pacific.

`GET /api/recommend?origin=us_gulf&load_date=2026-11-28&panama=open&suez=restricted&hormuz=restricted&charter=31000`
```json
{
  "options": [
    {"destination": "nw_europe", "route_id": "usg_eu_atlantic", "laden_days": 11.9,
     "arrival_date": "2026-12-10", "price_spot": 28.1, "price_arrival": 27.6,
     "voyage_cost_usd": 1900000, "netback_spot": 26.9, "netback_arrival": 26.4, "rank": 1, "available": true},
    {"destination": "ne_asia", "route_id": "usg_asia_panama", "laden_days": 23.9,
     "arrival_date": "2026-12-22", "price_spot": 28.4, "price_arrival": 27.9,
     "voyage_cost_usd": 3300000, "netback_spot": 26.6, "netback_arrival": 26.1, "rank": 2, "available": true}
  ],
  "best": "usg_eu_atlantic",
  "out_of_sync": false,
  "estimates": ["jkm_forward"]
}
```

`GET /api/explain?mmsi=123456789`
```json
{
  "actual_destination": "nw_europe", "model_best": "ne_asia", "gap_usd_mmbtu": 0.84,
  "factors": [
    {"factor": "decision_lag", "label": "Sold at older prices", "effect_usd_mmbtu": 0.61,
     "evidence": "45 days ago Europe paid $1.10 more"},
    {"factor": "freight", "label": "Freight costs", "effect_usd_mmbtu": 0.20,
     "evidence": "Charter $54k/day vs 90-day median $38k"}
  ],
  "flags": ["for_orders"],
  "label": "Possible reasons - we can't see private contracts"
}
```

`GET /api/events` and `GET /api/events/europe_2022`
```json
{
  "id": "europe_2022", "title": "2022 European energy crisis",
  "timeline": [
    {"month": "2021-09", "hh": 5.1, "ttf": 23.0, "jkm": 20.0, "jkm_estimate": true,
     "model_best": "ne_asia", "share_europe": 0.35, "share_asia": 0.45}
  ],
  "signal_month": "2021-12", "response_month": "2022-02", "lag_months": 2,
  "route_states_by_month": {"2021-09": {"panama": "open", "suez": "open", "hormuz": "open"}},
  "narrative": "Two or three sentences.",
  "sources": ["https://www.eia.gov/todayinenergy/detail.php?id=55920"]
}
```

If you need a field that isn't here, add it to the mock and tell your teammate. The mock files are the contract.

## Historical data to collect

Put these in `data/`. Every row has a `source_url`. Never type a number you didn't read from a source; if you estimate, set `estimate=true`.

| File | Columns | Where to get it |
|---|---|---|
| `prices_monthly.csv` | month, hh_usd, ttf_eur_mwh, eurusd, jkm_usd, jkm_estimate, source_url | Henry Hub: EIA monthly history. TTF: Investing.com history (free login). JKM: reported monthly or weekly figures from news (Reuters, S&P Global Platts commentary); otherwise TTF plus a spread, marked as an estimate |
| `doe_flows_monthly.csv` | month, region (europe / asia / other), bcf, cargoes, spot_share, source_url | DOE *Natural Gas Imports and Exports Monthly* reports on energy.gov (exports by region, plus a spot-share figure) |
| `route_status.csv` | chokepoint, state, start_date, end_date, note, source_url | News sources; see the starting points below |
| `freight_points.csv` | date, basin (atlantic / pacific), usd_per_day, source_url | Spark Commodities figures quoted by Reuters and LNG Prime |

Periods: Jan 2021 - Dec 2022 for the 2022 event; Jan 2026 - latest for the 2026 event.

### Starting points (verify every date and number before it goes in)

- **2022:** [EIA](https://www.eia.gov/todayinenergy/detail.php?id=55920) reports US LNG exports to Europe rose 141% vs 2021, and Europe took 64% of US exports in 2022, after Asia led in 2020-21.
- **2026 Hormuz:** Lloyd's List reported the effective closure of the Strait of Hormuz and QatarEnergy's halt of LNG output early in 2026, with Atlantic spot freight spiking to $161,750/day. Flows partly recovered later; Qatari exports are still below pre-conflict levels. DOE reports show Egypt as the top single destination for US LNG by August 2026, with Europe taking 52.3% that month.
- **Red Sea / Suez:** LNG carriers largely avoided the Red Sea from about January 2024. **Today's status is an open question: check it.**
- **Panama:** drought restrictions on transits, roughly 2023 into 2024.
- **Freight 2022:** LNG Prime reported Atlantic rates above $480,000/day in an October; it appears to be October 2022, so confirm the year.

## Checkpoints

| By | Your deliverable |
|---|---|
| Sat 14:00 | Mock files agreed with your teammate; map shows terminals, destinations and route lines |
| Sat 18:00 | Live mode works on the real API: ships, toggles, results table |
| Sat 23:00 | "Why" card shows one real disagreement; 2022 CSVs filled |
| Sun 08:00 | History mode plays both events; 2026 CSVs and route-status table filled |
| Sun 11:30 | Feature freeze; every number on screen checked against its source |
| Sun 14:00 | Slides and demo ready; submit (deadline 14:30) |

## Rules

- Commit to the shared GitHub repo often; keep API keys and `*.sqlite` out of git.
- Label every estimate on screen.
- If the backend is late, demo from the mocks swapped for real recorded data, never from made-up numbers.

# Engine spec: LNG Arbitrage Navigator - model, routes, explainer and history logic

This is **your** spec (the Python side). You own the netback model, the shipping-route logic, the explainer that answers "why is this out of sync?", the lag calculation for historical events, the live AIS pipeline and the FastAPI backend. Your teammate owns the UI and collects the historical data into the CSVs described here. The JSON formats the UI expects are in the build plan doc ("Teammate handover: the JSON contract"); that contract wins over any example in this file.

Full plan: "LNG Arbitrage Navigator: Build Plan" doc in the CamHack 2026 project.
Today's prices with sources: `market_data_2026-11-28.json` in the same project.

## The product in one paragraph

CamHack 2026, theme **"out of sync"**. Gas prices move in seconds; LNG ships take 2-6 weeks to cross. We build a live map of LNG carriers leaving the US Gulf that shows where each ship is going, where the economics say it should go, and **why the two differ**. A history mode replays past crises (2022 Europe, 2026 Hormuz) to show when the price gap opened, when cargoes changed direction, and the lag between them.

## What you're building

1. `netback.py` - the model (needed first; the UI runs on mock JSON until it is ready)
2. `routes.py` - chokepoints, routes and their open / restricted / closed state, including a status-by-date table
3. `explain.py` - factor-by-factor attribution behind each "why" card
4. `history/` - data and timelines for the 2022 and 2026 events
5. Simple loaders for prices, freight and DOE flows from the CSVs your teammate fills in `data/`
6. FastAPI endpoints that serve all of the above in the formats in the UI handover

Keep the model as plain Python functions; the FastAPI layer only wraps them.

## 1. Netback model

### Origins, destinations, routes

Origins: `us_gulf` (Sabine Pass, 29.73, -93.87) and `qatar` (Ras Laffan, 25.90, 51.60).
Destinations: `nw_europe` (priced on TTF, Rotterdam/Gate 51.95, 4.05) and `ne_asia` (priced on JKM, Tokyo Bay 35.30, 139.80).

| Origin -> destination | Route id | Chokepoints used | Approx. distance (nm) |
|---|---|---|---|
| US Gulf -> Europe | `usg_eu_atlantic` | none | ~5,000 |
| US Gulf -> Asia | `usg_asia_panama` | panama | ~9,200 |
| US Gulf -> Asia | `usg_asia_suez` | suez | ~14,500 |
| US Gulf -> Asia | `usg_asia_cape` | none (Cape) | ~16,000 |
| Qatar -> Europe | `qat_eu_suez` | hormuz, suez | ~6,300 |
| Qatar -> Europe | `qat_eu_cape` | hormuz | ~11,000 |
| Qatar -> Asia | `qat_asia_malacca` | hormuz | ~6,500 |

Distances are approximate reference values; good enough for the model. The UI needs waypoints to draw these: serve a `routes.json` with `id`, `chokepoints`, `distance_nm` and `waypoints: [[lat, lon], ...]`.

### Chokepoint states

Three chokepoints: `panama`, `suez` (Suez plus Red Sea / Bab el-Mandeb) and `hormuz`. Each is `open`, `restricted` or `closed`. The Cape of Good Hope is always open.

| State | Effect |
|---|---|
| open | normal fee + normal waiting days |
| restricted | extra waiting days + extra fee + war-risk insurance (editable parameters) |
| closed | every route using it is unavailable |

Defaults (editable): Panama fee $500k per transit, 2 days wait; Suez fee $600k per transit, 1 day wait. "Restricted" means something different at each chokepoint (`routes.RESTRICTED_OPTIONS`, one-line meaning at `GET /api/route_notes`); each leg takes the cheaper way through, a day valued at charter (+ cargo boil-off when laden):
- Panama (slot shortage): queue +15 days (17 total, Argus via Bloomberg/OilPrice 19 Sep 2026) or buy an auction slot (~$1m, Aug 2026 average). Laden buys the slot, ballast queues.
- Suez / Red Sea (attack risk): no queue; war-risk cover 0.5% of hull value per crossing (Bab al-Mandeb, S&P via Al Jazeera 23 Jul 2026), both ways.
- Hormuz (war): war-risk cover 7.5% of hull value (6-9%, Reuters via Insurance Journal 25 Sep 2026), one ~7-day policy per trip into the Gulf, charged on the laden leg.
- Hull value $225m (ADNOC L&S ordered four 175k m3 carriers for ~$900m, World Oil 10 Jul 2026).

Qatari ships (the Hormuz AIS box) are priced from Ras Laffan; Qatar gas cost = $1.60/MMBtu variable production cost (Rystad, Qatargas 1 Train 1, via Petroleum Economist 2021; estimate). It is the same for every route, so it moves profit but not the pick. Live mode defaults Panama, Suez and Hormuz to restricted.

Closing **Hormuz** doesn't reroute anything: it removes Qatari supply. Its effect on prices and freight comes through the historical data, not the routing.

### Formula

```
laden_days   = distance_nm / (speed_kn * 24) + sum(wait_days for each chokepoint)
ballast_days = laden_days                                  # return leg, toggle default ON
arrival_date = load_date + laden_days

price_spot    = spot price at destination on load_date
price_arrival = forward price for the month containing arrival_date

delivered    = cargo_mmbtu * (1 - boiloff_per_day * laden_days)
voyage_cost  = charter_per_day * (laden_days + ballast_days) + fuel_per_day * ballast_days   (laden, the ship burns its boil-off)
             + sum(fees and insurance per transit) * transits    # transits = 2 with return leg
             + port_fees
netback(price) = (delivered * (price - regas_fee) - voyage_cost) / cargo_mmbtu   (regas_fee only for TTF; JKM is a delivered ex-ship price)
margin         = netback - fob_cost(origin)        # US Gulf: 1.15 * Henry Hub
```

Return both `netback_spot` and `netback_arrival`. **The flip between them is the core "out of sync" signal.**

Defaults: cargo 3,600,000 MMBtu (174k m3 ship), speed 17.5 kn, boil-off 0.10%/day, fuel $25k/day, port fees $500k, regas $0.58/MMBtu (NWE ex-ship vs TTF, Reuters 16 Oct 2026, TTF only), charter from the freight data (today about $31k/day Atlantic as of 13 Nov, falling since).

### Prices

Use `market_data_2026-11-28.json` for today: Henry Hub Dec-26 settled $3.269; TTF about EUR 87/MWh (about $28/MMBtu at EURUSD 1.097; usd = eur_mwh * fx / 3.412); JKM Jan-27 $28.40.

Still to collect: the **TTF futures curve Jan-Jun 2027** (Investing.com / TradingView delayed ICE quotes). **JKM futures aren't free**, so build `jkm_forward(month) = ttf_forward(month) + spread(month)`, with the spread from recent reported JKM-TTF differences, and label it as an estimate everywhere it appears.

### Interface

```python
evaluate(origin: str, load_date: date, route_states: dict[str, str],
         prices: PriceSource, params: Params) -> list[Option]
# Option fields: destination, route_id, chokepoints, distance_nm, laden_days,
# arrival_date, price_spot, price_arrival, boiloff_pct, voyage_cost_usd,
# netback_spot, netback_arrival, margin_arrival, rank
best(options) -> Option   # highest netback_arrival among available routes
```

`PriceSource` must work for any past date too, because history mode calls the same function with past dates.

## 2. Route status by date

`data/route_status.csv` with columns `chokepoint, state, start_date, end_date, note, source_url`. History mode sets the toggles from this table; live mode starts from today's row.

Your teammate researches and fills the rows; you load the table and apply it by date. **Verify every date against a source before using it; the ones below are rough starting points only:**

- hormuz: closed from about early March 2026 (US/Israel-Iran conflict; QatarEnergy halted LNG), partial reopening about April 2026, restricted since. Lloyd's List reported the effective closure and the freight spike.
- suez: LNG carriers largely stopped using the Red Sea route from about January 2024 (Houthi attacks). **Today's status is an open question, so check it.**
- panama: drought restrictions on transits, roughly 2023 into 2024.

## 3. Explainer ("why" cards)

Two cases:

- **Live:** a ship heading to destination A while the model's best is B.
- **History:** the lag between the price signal and the flow response.

### Attribution method (live)

```
gap = best.netback_arrival - netback_arrival(actual_destination)
for each factor f:
    counterfactual_gap = gap recomputed with f switched to its alternative
    effect_f = gap - counterfactual_gap      # how much f explains
rank factors by effect_f, biggest first
```

| Factor | Switched to | What it captures |
|---|---|---|
| `arrival_vs_spot` | spot prices instead of arrival-date forwards | ship followed today's spread |
| `decision_lag` | prices from 30 and 60 days before load_date | cargo was sold earlier, at old prices |
| `freight` | 90-day median charter rate | a freight spike or dip changed the ranking |
| `routes` | all chokepoints open | a closure or restriction forced a longer route |

Add qualitative flags that carry no dollar value, shown as evidence lines:

- `contract`: the DOE monthly spot share for US LNG (low spot share = most cargoes are pre-committed)
- `for_orders`: the AIS destination is blank or vague ("FOR ORDERS", "TBA", "OPL")
- `storage`: the EU storage level vs its seasonal norm (e.g. about 67% on 25-26 Nov 2026 vs high 80s normally)

Output:

```json
{
  "mmsi": 123456789, "actual_destination": "nw_europe", "model_best": "ne_asia",
  "gap_usd_mmbtu": 0.84,
  "factors": [
    {"factor": "decision_lag", "effect_usd_mmbtu": 0.61, "evidence": "45 days ago Europe paid $1.10 more"},
    {"factor": "freight", "effect_usd_mmbtu": 0.20, "evidence": "Charter rate $54k/day vs 90-day median $38k"}
  ],
  "flags": ["for_orders"],
  "label": "Possible reasons - we can't see private contracts"
}
```

The numbers above are made up for illustration. Optional: pass the factor table to Claude to write a two-sentence summary. **Every number must come from the model, never from the language model.**

## 4. Historical events

### 2022 European energy crisis (build first)

Facts with sources: [EIA](https://www.eia.gov/todayinenergy/detail.php?id=55920) reports US LNG exports to Europe rose 141% (+4.0 Bcf/d) vs 2021, and Europe took 64% (6.8 Bcf/d) of US exports in 2022, up from Asia leading in 2020-21.

Data (your teammate collects it into the CSVs in the UI handover):

- Monthly Henry Hub (EIA), TTF (Investing.com) and a JKM estimate for Jan 2021 - Dec 2022
- Monthly US LNG exports by region from the DOE *Natural Gas Imports and Exports Monthly* reports (energy.gov)

**Lag definition (check it's robust and adjust if needed):**

- Signal month = the first month the model's best destination for a US cargo (all routes open) switches from Asia to Europe and stays there for 2+ months
- Response month = the first month Europe's share of US LNG exports crosses the midpoint between its 2021 average and its 2022 average
- Lag = response month - signal month. DOE data is monthly, so state the lag in months on screen.

Output for the frontend:

```json
{
  "id": "europe_2022", "title": "2022 European energy crisis",
  "timeline": [{"month": "2021-09", "hh": 5.1, "ttf": 23.0, "jkm": 20.0,
                "model_best": "ne_asia", "share_europe": 0.35, "share_asia": 0.45}],
  "signal_month": "YYYY-MM", "response_month": "YYYY-MM", "lag_months": 0,
  "route_states_by_month": {"2021-09": {"panama": "open", "suez": "open", "hormuz": "open"}},
  "factors": [], "narrative": "two or three sentences", "sources": ["url", "url"]
}
```

The values in that example are placeholders, not data.

### 2026 Strait of Hormuz closure (second)

Sources to start from: Lloyd's List on the effective closure and record freight spike; DOE monthly reports (by August 2026 Egypt was the top single destination for US LNG, and Europe took 52.3% that month); Reuters weekly Asia spot reports (JKM reached 45-month highs in autumn 2026). Show Hormuz closed, Qatari routes unavailable, freight up, and Europe vs Asia competing for US cargoes.

### Stretch: 2023-24 Panama drought + Red Sea

Only if both checkpoints are hit on time.

## Checkpoints (submission closes 14:30 Sunday)

| By | Deliverable |
|---|---|
| Sat 14:00 | `evaluate()` works on today's prices with all three chokepoint states |
| Sat 18:00 | FastAPI serves live ships, routes and recommendations; the UI switches from mocks to the real API |
| Sat 23:00 | `explain()` returns ranked factors and the UI shows one live disagreement |
| Sun 08:00 | 2022 and 2026 event JSON complete (lag computed, route states by month) |
| Sun 11:30 | Feature freeze |
| Sun 14:00 | Submit |

## Rules

- Never invent a number. If a value is estimated or illustrative, label it in the data (`"estimate": true`) so the UI can show it.
- Keep a `source_url` on every historical data point or table.
- Commit to the shared GitHub repo often. Keep API keys and `*.sqlite` out of git.

### Realism layers (28 Nov)
- **Speed choice.** Each route is priced at speeds 14-19.5 kn and the most valuable one is kept (`speed_kn`). Engine fuel per day scales with speed cubed. Laden, natural boil-off covers propulsion at 17.5 kn; faster burns extra cargo (forced boil-off). Ballast speed minimises charter + fuel: v = 17.5 x (charter / (2 x fuel))^(1/3), about 14.9 kn at today's rates; at $200k/day charter ships race at 19.5 kn.
- **Cost of capital.** Sale proceeds arrive `days` after loading; `financing_usd` = revenue x 4.5%/yr x days / 365 (illustrative rate). Penalises long routes.
- **Flip risk** (`flip_risk` in /api/recommendations): chance the other destination pays more by arrival, if the JKM-TTF spread moves as it has month to month over the last 3 years (real JKM months only), volatility scaled by sqrt(voyage months). Normal approximation; labelled estimated.
- **Diversion** (`engine/diversion.py`): for a ship more than 30 nm from Sabine Pass, each destination is re-priced from its latest AIS position on the remaining voyage only (sunk costs ignored): miles to the nearest waypoint of each route + the rest of it, canals still ahead, ballast trip home, port fees. `/api/recommendations?mmsi=` returns `diversion` {heading_to, best_dest, best_route, divert, gain, gain_usd, options}. In `/api/ships`, at-sea ships are judged against this (their `best_dest` and `disagrees`), and `divert_gain_usd` is set when turning round pays. `/api/explain` says so too.
- **Estimated positions** (`engine/deadreckon.py`): an LNG ship at sea, last reported under way (≥5 kn) more than 30 minutes ago, with a known heading (Europe/Asia), is moved along the open route to that destination that passes closest to its last report, at its last speed. `/api/ships` then gives `position: "estimated"`, `lat/lon` = the estimate, `last_seen` {lat, lon, at} and `est_track` (dashed line from the last report). The diversion check uses the estimate. A real report replaces it.

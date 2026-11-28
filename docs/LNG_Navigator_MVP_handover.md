# Handover: LNG Arbitrage Navigator — MVP prototype

You are building a **quick prototype** so a two-person student team can decide whether this hackathon idea (CamHack 2026, theme **"out of sync"**) is worth pursuing. Optimise for speed and clarity. This is not the final hackathon entry. Keep the code clean enough that the model logic can be ported to Python later.

## The idea in one paragraph

Gas prices in the US (Henry Hub), Europe (TTF) and Asia (JKM) differ a lot, and the gap is visible instantly. But an LNG ship takes 2–6 weeks to cross, so the gap may have closed by the time it arrives. **Prices are out of sync with physical reality.** The tool works out where a cargo should sail to make the most money, using prices expected **at arrival** (futures), not today's prices. It also lets users close the Panama or Suez canal and watch routes and profits change.

## What to build

**One self-contained HTML page** (Leaflet from a CDN such as unpkg, no build step, all JS inline). If you can publish artifacts, publish it as one. Keep the model code in its own clearly marked section of the script (pure functions, no DOM access).

### Layout
- **Map (left, about 70%)**: dark basemap (e.g. CartoDB Dark Matter tiles). Markers for the origins and destination hubs. A polyline for every candidate route: the best route is thick and bright, the others thin and faded, and closed-canal routes are hidden or dashed red. Each destination shows a label with its netback in $/MMBtu.
- **Control panel (right)**:
  - Origin selector: **US Gulf (Sabine Pass)** or **Qatar (Ras Laffan)**
  - Canal toggles: **Panama open/closed**, **Suez open/closed**
  - Load date (default: today)
  - Sliders: ship speed (14–19.5 kn, default 17.5), charter rate ($20k–$200k/day, default $60k), boil-off (0.05–0.20%/day, default 0.10), regas fee ($0.20–1.00/MMBtu, default 0.50)
  - Price inputs: spot plus a 6-month forward curve for HH, TTF and JKM (editable table)
  - Toggle: **"Price on: Today's spot / Arrival-date futures"**
  - **Scenario preset buttons** (see below)
- **Results table**: one row per (destination, route) with distance, days, boil-off loss, voyage cost, netback, margin, and best/second marked.
- **"Out of sync" callout**: a sentence like *"On today's prices you'd send this cargo to **Asia**. On prices at arrival (day 34), **Europe** pays $0.80/MMBtu more."* Highlight it whenever the spot decision and the forward decision differ. **This is the heart of the pitch, so make it prominent.**

## The model

All prices are in $/MMBtu. For each origin → destination → route that is currently open:

```
laden_days   = distance_nm / (speed_kn * 24) + canal_wait_days(route)
ballast_days = laden_days                      // assume return by same route (toggle: include return leg, default ON)
arrival_date = load_date + laden_days

price_dest   = spot[dest]                     if mode == "spot"
             = forward(dest, arrival_date)    if mode == "futures"   // month containing arrival; linear interpolation between months is a nice-to-have

delivered    = cargo_mmbtu * (1 - bor_per_day * laden_days)
revenue      = delivered * (price_dest - regas_fee)
voyage_cost  = (charter_per_day + fuel_per_day) * (laden_days + ballast_days)
             + canal_fee(route) * transits    // transits = 2 if return leg included, else 1
             + port_fees
netback      = (revenue - voyage_cost) / cargo_mmbtu          // $/MMBtu, FOB-equivalent at origin
margin       = netback - fob_cost(origin)
```

- Best route per destination = highest netback among open routes. Best destination = highest netback overall.
- If every route to a destination is closed, show it as unreachable.
- `fob_cost`: US Gulf = 1.15 × Henry Hub (+ optional tolling fee, default $0 because it's sunk for a spot decision; show it as a parameter). Qatar = an editable fixed FOB cost (default $6.00, illustrative).

### Default parameters (illustrative, so label them in the UI)

| Parameter | Default |
|---|---|
| Cargo loaded | 3,600,000 MMBtu (≈174k m³ carrier) |
| Fuel cost | $25,000/day |
| Port fees (total) | $500,000 |
| Panama fee | $500,000 per transit, +2 days waiting |
| Suez fee | $600,000 per transit, +1 day waiting |
| Regas fee | $0.50/MMBtu (both destinations) |
| EUR/USD | 1.08 (TTF is quoted in €/MWh: $/MMBtu = €/MWh × EURUSD ÷ 3.412) |

### Prices
If you have web search, look up **current** Henry Hub, TTF and JKM front-month prices and forward curves, and note the date and source in the UI. Otherwise use this **illustrative** fallback and label it "illustrative, not live":

| Hub | Spot | M+1 | M+2 | M+3 | M+4 | M+5 | M+6 |
|---|---|---|---|---|---|---|---|
| HH | 3.50 | 3.60 | 3.70 | 3.60 | 3.40 | 3.30 | 3.30 |
| TTF | 11.0 | 11.4 | 11.8 | 11.6 | 10.8 | 10.2 | 10.0 |
| JKM | 12.0 | 12.3 | 12.0 | 11.4 | 10.9 | 10.5 | 10.3 |

(The JKM curve is deliberately backwardated relative to TTF so that the "out of sync" flip can happen with plausible numbers. Tune it until it does.)

## Locations and routes

Coordinates (lat, lon):
- Sabine Pass 29.73, −93.87 · Ras Laffan 25.90, 51.60
- Rotterdam / Gate 51.95, 4.05 · Tokyo Bay 35.30, 139.80
- Chokepoints: Florida Straits 24.3, −81.5 · Yucatán Channel 21.8, −85.8 · Colón 9.35, −79.90 · Balboa 8.90, −79.55 · Gibraltar 36.0, −5.6 · Port Said 31.3, 32.3 · Suez 29.9, 32.55 · Bab el-Mandeb 12.6, 43.3 · Hormuz 26.5, 56.5 · south of Sri Lanka 5.8, 80.5 · Singapore 1.3, 103.8 · Luzon Strait 21.0, 121.0 · Cape of Good Hope −35.0, 18.5 · Sunda Strait −6.0, 105.8 · English Channel 49.8, −4.0

Candidate routes (build each polyline from waypoints, and add open-ocean waypoints so lines don't cross land):

| Origin → Dest | Route | Uses | Approx. distance (nm) |
|---|---|---|---|
| US Gulf → Europe | Direct Atlantic | — | ~5,000 |
| US Gulf → Japan | Panama | Panama | ~9,200 |
| US Gulf → Japan | Suez | Suez | ~14,500 |
| US Gulf → Japan | Cape of Good Hope | — | ~16,000 |
| Qatar → Europe | Suez | Suez | ~6,300 |
| Qatar → Europe | Cape of Good Hope | — | ~11,000 |
| Qatar → Japan | Malacca | — | ~6,500 |

Use these reference distances directly (they're approximate). Optionally compute a haversine sum over the waypoints as a sanity check. **Antimeridian:** the Panama → Tokyo route crosses 180°, so use continuous longitudes on that polyline (e.g. Tokyo as −220.2) so Leaflet draws it across the Pacific rather than the wrong way round the world.

## Scenario presets (one-click, for the demo)
1. **Normal**: both canals open, default prices.
2. **Panama drought (2023-style)**: Panama closed. US cargoes to Asia must go via Suez or the Cape, so Europe should win.
3. **Red Sea crisis (2024-style)**: Suez closed, origin Qatar. Europe-bound cargo reroutes via the Cape and the netback drops visibly.
4. **Out of sync**: origin US, both open, prices set so spot says Asia but arrival-date futures say Europe. The callout should fire.

## Acceptance checks
- Toggling a canal immediately redraws routes and updates the table and labels.
- Each preset produces the outcome described above. Adjust the illustrative numbers if one doesn't.
- The spot/futures toggle changes the result in the "Out of sync" preset, and the callout explains why in one sentence.
- Numbers are plausible: voyage cost roughly $0.5–3/MMBtu, boil-off loss a few percent on long routes, netbacks positive under defaults.
- No console errors. Works when opened as a plain file.

## Out of scope (don't build)
Live ship tracking (AIS), Monte Carlo / option value, any backend, user accounts, real-time price feeds. These are the team's stretch goals for the real event.

## What the team wants to learn from this prototype
1. Is the canal toggle visually compelling on a map?
2. Does the spot-vs-futures flip happen with **plausible** numbers, or does it need contrived inputs?
3. Can someone unfamiliar with energy markets understand the screen in about 30 seconds?

When you finish, report back briefly on all three, plus any parameter you had to tune to make a preset work.

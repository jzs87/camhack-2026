# Extra destinations: Egypt and South Asia (opt-in)

Added 29 Nov 2026. **Off by default.** Turn on with `EXTRA_DESTINATIONS=1` when starting the backend:

```
EXTRA_DESTINATIONS=1 AIS_DB=... python3 -m backend.devserver
```

or `Params(extra_destinations=True)` in code. History mode and the backtest never use them.

## Why off by default

With these prices **Egypt beats every other market in every chokepoint state** (about +$3.9m a cargo over Europe at 28-29 Nov prices), so switched on, the model sends every US ship to Egypt and most ships turn red. That isn't realistic:

- Egypt buys a limited, seasonal volume: S&P forecasts Q4 2026 imports down 54%, and Cairo asked suppliers to push 5 November cargoes into 2027.
- Part of Egypt's premium pays for 6-12 months of deferred payment, so the cash-equivalent premium is lower.
- The model has no demand cap, so it can't see either.

Use it as a "what if Egypt and India were open markets?" view, not as the default.

## What's modelled

| Destination | Terminal | Price (estimate) | Routes from the US Gulf |
|---|---|---|---|
| Egypt | Ain Sokhna, Gulf of Suez (29.65 N, 32.36 E), ~80% of Egypt's cargoes (Kpler) | **TTF + $1.25** (reported 2024-26 deals: +0.70 to +1.90) | Via Gibraltar and a full Suez Canal transit, ~6,850 nm, ~17 days |
| South Asia | Dahej, India (21.67 N, 72.54 E) | **JKM + $0.30** (West India Marker; 2026 range -0.45 to +1.00) | Via the Cape ~12,600 nm (30 days); via Suez ~9,700 nm (23 days) |

- **Egypt is "canal only":** it pays the Suez toll and wait but not the Red Sea war-risk or avoidance cost, because ships reach Ain Sokhna from the north and never pass Bab el-Mandeb. A *closed* Suez still shuts it.
- **No regas deduction:** both prices are for LNG delivered by ship.
- **AIS destinations:** India, Pakistan and Bangladesh ports now count as "South Asia", not "Asia".
- **Flip risk** uses the JKM-TTF spread volatility for any pair of markets (an approximation).

## Sources (all read through search summaries; check before quoting)

- Egypt premium: Q4 2024 tender +1.5 to +1.9 (Platts, Reuters); Q1 2025 +0.80 to +1.00; 2025-26 deal +0.70 to +0.75 with 9-month deferred payment; ~+1.50 in Jul 2026 talks with Shell, TotalEnergies and BP (Reuters). No 2026 tender award price found.
- Egypt distance: Searoutes Houston-Port Said 6,732 nm, plus ~100 nm of canal and ~23 nm to Ain Sokhna (derived estimate).
- West India Marker: JKM -0.23 to -0.44 (2024-25); +0.21 and +0.97 (Aug 2026); Indian tender at JKM +0.30-0.35 (Sep 2026).
- India voyage times: GECF, Jul 2026 (30 days via the Cape, 23 via Suez); distances back-calculated at 17.5 kn.
- Full notes: the research reports on Neerav's side (not in the repo).

## Code

- `engine/routes.py`: `DESTINATIONS` (egypt, south_asia), routes `usg_egypt_suez`, `usg_sasia_cape`, `usg_sasia_suez` with `extra=True`; `Route.canal_only`; `routes_from(origin, extra)`, `dest_labels(extra)`.
- `engine/prices.py`: `DERIVED_HUBS` and `hub_spot` / `hub_arrival` (a spread to TTF or JKM, always flagged as an estimate).
- `engine/netback.py`: `Params.extra_destinations`.
- `backend/service.py`: `EXTRA_DESTINATIONS` env var; `model_dests` replaces the hard-coded Europe/Asia lists.
- `frontend/live`: colours and labels for Egypt and South Asia, drawn only when the backend returns their routes.

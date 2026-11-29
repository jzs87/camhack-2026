# Egypt and South Asia as priced destinations ("tender markets")

Added Sun 29 Nov 2026 (overnight). On by default; switch off with `EXTRA_DESTINATIONS=0` when starting the backend.

## What it does

- The model now prices two more destinations from the US Gulf:
  - **Egypt** (Ain Sokhna, Gulf of Suez), via Gibraltar and a full Suez Canal transit, ~6,630 nm. About 80% of Egypt's cargoes land there (Kpler, 2026); Damietta's FSRU was hit by a drone on 29 Jul 2026 and Kpler reported no cargo unloaded there since. The route is *canal only*: it pays the Suez toll and wait both ways (~$1.5m) but none of the Red Sea war-risk or avoidance cost, because ships arrive from the north and never pass Bab el-Mandeb. A *closed* Suez shuts it. Switched from Damietta on 29 Nov 12:00; backup of the Damietta version: branch `backup/main-before-ain-sokhna`.
  - **South Asia** (Dahej, India; stands in for India, Pakistan and Bangladesh), via the Cape or via Suez.
- **The tender rule:** Egypt and South Asia buy a limited number of cargoes, mostly by tender, so they
  only count as a ship's best option **when it is already heading there**. A ship heading to Europe or
  Asia is never told "go to Egypt instead" (you can't divert into a tender you haven't won).
- **Effect:** ships heading to Egypt or South Asia are judged (green / red with a "why" card) instead of
  grey "outside the model". Ships heading to Europe or Asia are judged exactly as before. With the
  example fleet: EXAMPLE EMBER (Egypt) turns green (Egypt ~$89.2m vs Europe ~$82.6m on that cargo);
  the same two ships as before are red.
- **History mode is unchanged** (2022 and 2026 replays still compare Europe and Asia only).
- In the UI: Egypt and South Asia markers on the map ("· est."), and in each ship's profit table their
  rows are tagged "tender · est." and listed after the others (dimmed unless the ship is heading there),
  with a one-line explanation under the table.

## Prices (estimates, labelled on screen)

| Destination | Price | Source |
|---|---|---|
| Egypt | **TTF + $1.50** | Reuters (Jul 2026): Egypt's recent deals priced at a premium of about $1.5 over TTF ([LNG Industry](https://www.lngindustry.com/liquid-natural-gas/22072026/reuters-egypt-in-talks-with-energy-majors-for-multi-year-lng-supply-deal/)). Low end: TTF + $0.70-0.75 for its 2025 package of cargoes through end-2026 ([Offshore Technology](https://www.offshore-technology.com/news/egypt-secures-160-lng-cargoes/)). |
| South Asia | **JKM - $0.38** | Platts West India Marker, 10 Nov 2026: Dec WIM $27.563 vs Dec JKM $27.939 ([Nukta](https://nukta.com/pakistan-lng-tender-december-january)). Earlier: -$0.20 (Apr 2026), -$0.175 (Feb 2026). |

Both are delivered ex-ship prices, so no regas fee is taken off (as for JKM; Europe's TTF has $0.58 taken off).
Caveat for judges: Egypt's deals came with months of deferred payment, a cost to the seller the model doesn't count.

Distances: no published port-to-port figures found, so they're the waypoint lengths x 0.99 (the existing
US routes are 0.97-1.00 of their waypoint lengths): Egypt 6,490 nm; South Asia 12,710 nm via the Cape,
9,620 nm via Suez (Suez route pays the Red Sea costs; the Egypt route doesn't need the canal).
South Asian ports (DAHEJ, HAZIRA, PORT QASIM, ..., country codes IN / PK / BD) now map to "South Asia"
instead of "Asia" (back to "Asia" when switched off).

## Code

- `engine/routes.py`: destinations, routes, `EXTRA_DESTINATIONS`, `TENDER_DESTS`, `PRICED_DESTS`, `CORE_DESTS`.
- `engine/prices.py`: `DERIVED_HUBS` (egypt = TTF + 1.50, wim = JKM - 0.376), always flagged as estimates.
- `engine/netback.py`: `eligible()`, `best(..., heading_to=)`, tender markets listed last; recommendations
  gain `tender` and `estimated_price` fields (additions only).
- `engine/diversion.py`, `engine/deadreckon.py`, `engine/events.py`, `backend/service.py`,
  `backend/destinations.py`, `backend/ais_lng_test.py`: use the destination list instead of Europe/Asia.
- Tests: `tests/test_tender_markets.py` (9 new). All 118 pass; with `EXTRA_DESTINATIONS=0`, the original 109 pass.
- Example data (`mock/`) regenerated with `python3 -m mock.make_mocks`; the 2022 replay is untouched.

## Turning it off / going back

- Quickest: start the backend with `EXTRA_DESTINATIONS=0` (the model is Europe vs Asia only, as before).
- Full restore of the code from before this change: the branch **`backup/main-before-egypt`** is `main`
  exactly as it was (commit 4993606). To put it back:
  `git checkout main && git reset --hard origin/backup/main-before-egypt && git push --force-with-lease origin main`
  (or open a pull request from that branch).

"""Save a full snapshot of the live API, so the public demo works when the laptop is off.

Run from the repo root, with the same AIS databases the live API uses:

    AIS_DB="$HOME/Documents/CamHack 2026/ais_lng.sqlite" \
    AIS_DB_EXTRA="$HOME/Documents/CamHack 2026/ais_voyage.sqlite:$HOME/Documents/CamHack 2026/ais_ocean.sqlite:$HOME/Documents/CamHack 2026/ais_asia.sqlite" \
    python3 -m mock.make_snapshot

Prices: live delayed quotes (backend/live_prices.py) when they can be fetched, otherwise the
quotes in --quotes FILE (a JSON {symbol: price} file, same symbols as live_prices), otherwise
the snapshot in data/. The satellite sightings come from GFW_DIR (default ~/Documents/CamHack 2026/gfw).

It writes snapshot/ (read by frontend/live/api.js when the live API can't be reached):
  meta.json                         when it was taken, how many ships, where prices came from
  routes.json, route_lines.json, contract.json, predicted.json, event_2022.json, event_2026.json
  ships.json                        /api/ships with today's chokepoints and no what-if
  states/<shock>/<p>-<s>-<h>.json   what changes for every chokepoint setting and "what if"
                                    price shock: {ships: {mmsi: changed fields}, sync, route_notes, prices}
  ship/<shock>/<mmsi>.json          /api/recommendations and /api/explain for every chokepoint setting,
                                    each distinct answer stored once: {v: [[rec, explain]...], i: {"<p>-<s>-<h>": index}}

Every number is real model output on real recorded ships at the time it was taken.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "snapshot"
STATES = ("open", "partial", "restricted", "closed")
# The "What if…" buttons in frontend/live/crisis.js (price shocks only; their chokepoints are
# covered by the per-state files). Keep the ids and sizes in step with crisis.js.
SHOCKS = {"none": {}, "russia": {"ttf": 150}, "cold": {"jkm": 80}, "hormuz": {"ttf": 40, "jkm": 60}}


def build_service(quotes: dict | None, now: datetime):
    from backend.live_prices import LivePrices, Quote
    from backend.service import Service, snapshot_eurusd

    db = os.environ.get("AIS_DB", str(ROOT / "backend" / "ais_lng.sqlite"))
    svc = Service(Path(db), live=False, pricing=os.environ.get("PRICING", "advanced").strip().lower())
    extra = os.environ.get("AIS_DB_EXTRA", "")
    svc.extra_dbs = [Path(x) for x in extra.split(os.pathsep) if x]
    svc.gfw_dir = Path(os.environ.get("GFW_DIR") or Path.home() / "Documents" / "CamHack 2026" / "gfw")
    svc._now = now
    if quotes:
        when = now.isoformat(timespec="seconds")
        fetch = lambda s: Quote(float(quotes[s]), when, None) if s in quotes else None
        lp = LivePrices(svc.base_prices, snapshot_eurusd(svc.data_dir), fetch=fetch)
    else:
        lp = LivePrices(svc.base_prices, snapshot_eurusd(svc.data_dir))
    lp.refresh()
    if lp.status.get("live"):
        svc.live = lp
    return svc


def compact(obj) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(compact(obj) + "\n", encoding="utf-8")


def state_key(st: dict) -> str:
    return f"{st['panama']}-{st['suez']}-{st['hormuz']}"


def run_shock(args):
    """One worker: every chokepoint setting under one price shock."""
    shock_id, quotes, now_iso, base_ships = args
    svc = build_service(quotes, datetime.fromisoformat(now_iso))
    svc.set_shocks({"reset": True, **SHOCKS[shock_id]})
    base = {s["mmsi"]: s for s in base_ships}
    mmsis = list(base)
    per_ship: dict[int, dict] = {m: {} for m in mmsis}
    states_out = {}
    for pa in STATES:
        for su in STATES:
            for ho in STATES:
                svc.set_route_states({"panama": pa, "suez": su, "hormuz": ho})
                key = f"{shock_id}/{pa}-{su}-{ho}"
                ships = svc.ships()
                diff = {}
                for s in ships:
                    b = base.get(s["mmsi"])
                    if b is None:
                        continue
                    d = {k: v for k, v in s.items() if b.get(k) != v}
                    if d:
                        diff[s["mmsi"]] = d
                states_out[key] = {"ships": diff, "sync": svc.sync(), "route_notes": svc.route_notes(),
                                   "prices": svc.price_status()}
                for m in mmsis:
                    per_ship[m][key] = compact([svc.recommendations(m), svc.explain(m)])
        print(f"  {shock_id}: panama {pa} done", flush=True)
    return states_out, per_ship


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quotes", help="JSON {symbol: price} to use instead of fetching live quotes")
    ap.add_argument("--workers", type=int, default=min(4, os.cpu_count() or 1))
    args = ap.parse_args()
    quotes = json.loads(Path(args.quotes).read_text()) if args.quotes else None
    now = datetime.now(timezone.utc).replace(microsecond=0)
    sys.path.insert(0, str(ROOT))

    svc = build_service(quotes, now)
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    ships = svc.ships()
    prices = svc.price_status()
    write(OUT / "ships.json", ships)
    write(OUT / "routes.json", svc.get_route_states())
    write(OUT / "route_lines.json", svc.route_lines())
    write(OUT / "contract.json", svc.contract_pricing())
    write(OUT / "predicted.json", svc.predicted())
    for ev in ("2022", "2026"):
        e = svc.event(ev)
        if e is not None:
            write(OUT / f"event_{ev}.json", e)
    write(OUT / "meta.json", {
        "taken_at": now.isoformat(),
        "ships": len(ships),
        "satellite_ships": sum(1 for s in ships if s.get("position") == "predicted"),
        "default_states": svc.get_route_states(),
        "prices_live": bool(prices.get("live")),
        "pricing": svc.pricing,
        "shocks": SHOCKS,
    })
    print(f"{len(ships)} ships; prices {'live quotes' if prices.get('live') else 'from the data/ snapshot'}")

    jobs = [(sid, quotes, now.isoformat(), ships) for sid in SHOCKS]
    all_ship: dict[int, dict] = {}
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for states_out, per_ship in pool.map(run_shock, jobs):
            for key, obj in states_out.items():
                write(OUT / "states" / f"{key}.json", obj)
            for m, d in per_ship.items():
                all_ship.setdefault(m, {}).update(d)
    for m, d in all_ship.items():
        for sid in SHOCKS:          # one file per ship and shock, so a click loads ~20 kB gzipped
            variants, index, seen = [], {}, {}
            for key, text in d.items():
                if not key.startswith(sid + "/"):
                    continue
                if text not in seen:
                    seen[text] = len(variants)
                    variants.append(json.loads(text))
                index[key.split("/", 1)[1]] = seen[text]
            write(OUT / "ship" / sid / f"{m}.json", {"v": variants, "i": index})
    size = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print(f"wrote {OUT} ({size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()

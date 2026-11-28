"""Regenerate the mock API responses in mock/ from the real backend.

Run from the repo root:  python3 -m mock.make_mocks

It builds a throwaway AIS database of EXAMPLE ships (fake names, fake MMSIs),
runs backend.service.Service on it, and writes what each endpoint returns.
So the field names always match the backend, and the netbacks / explainer
numbers are real model output on today's market snapshot.

The ships are made up. event_2022.json is hand-written with placeholder
numbers (the backend has no event logic yet). Never present either as data.
"""
from __future__ import annotations

import json
import shutil
import math
import sqlite3
import tempfile
from datetime import date, datetime, timezone
from pathlib import Path

from backend.service import Service

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "mock"
TODAY = date(2026, 11, 28)
NOW = datetime(2026, 11, 28, 11, 45, tzinfo=timezone.utc)
HOURS_SILENT = {999000009: 6}     # mmsi -> hours since the last AIS report, beyond the others

# name, mmsi, AIS destination, last (lat, lon), course, speed kn, at a terminal?
SHIPS = [
    ("EXAMPLE ARC",     999000001, "JP FTT",       (28.95, -92.40), 135, 16.5, False),  # Asia -> disagrees
    ("EXAMPLE BRIGHT",  999000002, "NL RTM",       (28.30, -90.10),  95, 17.0, False),  # Europe -> agrees
    ("EXAMPLE CORAL",   999000003, "FOR ORDERS",   (29.74, -93.87),   0,  0.1, True),   # at Sabine Pass, undecided
    ("EXAMPLE DUNE",    999000004, "USCRP>KRINC",  (27.60, -96.20), 110, 15.0, False),  # Asia -> disagrees
    ("EXAMPLE EMBER",   999000005, "EG SOK",       (28.60, -91.20), 120, 16.0, False),  # Egypt, outside the model
    ("EXAMPLE FJORD",   999000006, "GB GRAIN",     (30.04, -93.33),   0,  0.0, True),   # at Cameron, Europe
    ("EXAMPLE GALE",    999000007, "KR PTK",       ( 9.20, -79.70), 165,  8.0, False),  # Panama watch
    ("EXAMPLE HARBOUR", 999000008, "IN DAHEJ",     (26.30, 54.80),   70, 14.5, False),  # Hormuz watch (Qatari)
    ("EXAMPLE IRIS",    999000009, "FR MTX",       (28.60, -78.40),  45, 17.0, False),  # left AIS range: estimated position
    ("EXAMPLE JADE",    999000010, "IT RAV",       (36.00, -6.20),   90, 16.0, False),  # passing Gibraltar into the Med
]
TRAIL = 12            # positions per ship
STEP_HOURS = 0.5      # time between positions


def build_db(path: Path) -> None:
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE positions (mmsi INTEGER, ts TEXT, lat REAL, lon REAL,
                                sog REAL, cog REAL, nav_status INTEGER, name TEXT);
        CREATE TABLE static (mmsi INTEGER PRIMARY KEY, name TEXT, imo INTEGER, ship_type INTEGER,
                             length REAL, beam REAL, draught REAL, destination TEXT, eta TEXT,
                             updated TEXT);
    """)
    for name, mmsi, dest, (lat, lon), cog, sog, _ in SHIPS:
        db.execute("INSERT INTO static VALUES (?,?,?,?,?,?,?,?,?,?)",
                   (mmsi, name, None, 84, 295.0, 46.0, 11.5, dest, None, "2026-11-28T12:00:00+00:00"))
        # walk backwards along the course so the trail ends at the last position
        nm_per_step = sog * STEP_HOURS
        dlat = -nm_per_step / 60 * math.cos(math.radians(cog))
        dlon = -nm_per_step / 60 * math.sin(math.radians(cog)) / math.cos(math.radians(lat))
        for k in range(TRAIL - 1, -1, -1):
            minute = 30 * (TRAIL - 1 - k)
            start = 6 - HOURS_SILENT.get(mmsi, 0)      # reports run 06:00-11:30, earlier if out of range
            ts = f"2026-11-28T{start + minute // 60:02d}:{minute % 60:02d}:00+00:00"
            db.execute("INSERT INTO positions VALUES (?,?,?,?,?,?,?,?)",
                       (mmsi, ts, round(lat + dlat * k, 4), round(lon + dlon * k, 4), sog, cog, 0, name))
    db.commit()
    db.close()


def event_2022() -> dict:
    """Shape from the build plan's contract. EVERY NUMBER IS A PLACEHOLDER."""
    months = []
    for i in range(24):
        y, m = 2021 + i // 12, i % 12 + 1
        t = i / 23
        months.append({
            "month": f"{y}-{m:02d}",
            "hh": round(3 + 4 * t, 1),
            "ttf": round(6 + 40 * t, 1),
            "jkm": round(8 + 30 * t, 1),
            "jkm_estimated": True,
            "flows": {"Europe": round(0.3 + 0.35 * min(1, max(0, (i - 13) / 4)), 2),
                      "Asia": round(0.5 - 0.3 * min(1, max(0, (i - 13) / 4)), 2),
                      "Other": 0.2},
        })
    for mo in months:   # keep shares summing to 1
        mo["flows"]["Other"] = round(1 - mo["flows"]["Europe"] - mo["flows"]["Asia"], 2)
    return {
        "id": "2022",
        "title": "2022 European energy crisis",
        "months": months,
        "routes_by_date": [{"date": "2021-01-01", "panama": "open", "suez": "open", "hormuz": "open"}],
        "gap_opened": "2022-01",
        "flows_shifted": "2022-04",
        "lag_months": 3,
        "tracks": None,
        "why": {
            "lag_months": 3, "gap": 2.4, "gap_total_usd": 1200000000, "estimated": True,
            "reasons": [
                {"factor": "Contracts", "effect_months": 2, "effect": 1.6,
                 "signal": "Spot share of US cargoes was 30% that month"},
                {"factor": "Decision lag", "effect_months": 1, "effect": 0.8,
                 "signal": "Cargoes sold 1 to 3 months before loading"},
            ],
            "summary": "Possible reasons: ...",
        },
    }


STATES = ("open", "partial", "restricted", "closed")


def write(name: str, obj, compact: bool = False) -> None:
    p = OUT / name
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, separators=(",", ":")) if compact else json.dumps(obj, indent=2)
    p.write_text(text + "\n", encoding="utf-8")
    if not compact:
        print("wrote", p.relative_to(ROOT))


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "example_ais.sqlite"
        build_db(db)
        # A copy of data/ whose lng_carriers.txt names the example ships, so they all count as
        # likely LNG carriers (the UI hides "possible" ones) and every card variant stays visible.
        data = Path(tmp) / "data"
        shutil.copytree(ROOT / "data", data)
        (data / "lng_carriers.txt").write_text("\n".join(name for name, *_ in SHIPS) + "\n", encoding="utf-8")
        svc = Service(db, data_dir=data, today=TODAY)
        # Pin the clock: ships last heard from at 11:30 are current; EXAMPLE IRIS went quiet six
        # hours earlier, so the backend dead-reckons it (position "estimated", est_track).
        if hasattr(svc, "_now"):
            svc._now = NOW
        ships = svc.ships()
        write("ships.json", ships)
        write("routes.json", svc.get_route_states())
        if hasattr(svc, "route_notes"):
            write("route_notes.json", svc.route_notes())
        write("prices.json", svc.price_status())
        write("route_lines.json", svc.route_lines())

        # Plan's single-file mocks use the first ship the model disagrees with.
        pick = next(s["mmsi"] for s in ships if s["disagrees"])
        write("recommendations.json", svc.recommendations(pick))
        write("explain.json", svc.explain(pick))
        # One file per ship too, so the UI can test every card variant.
        for s in ships:
            write(f"by_mmsi/recommendations_{s['mmsi']}.json", svc.recommendations(s["mmsi"]))
            write(f"by_mmsi/explain_{s['mmsi']}.json", svc.explain(s["mmsi"]))

        # Every combination of chokepoint states, so the UI's toggles change the numbers in mock
        # mode just as they would on the backend: by_state/<panama>-<suez>-<hormuz>/...
        # Compact JSON to keep the double-click build small.
        default = svc.get_route_states()
        for pa in STATES:
            for su in STATES:
                for ho in STATES:
                    svc.set_route_states({"panama": pa, "suez": su, "hormuz": ho})
                    key = f"by_state/{pa}-{su}-{ho}"
                    write(f"{key}/ships.json", svc.ships(), compact=True)
                    if hasattr(svc, "route_notes"):
                        write(f"{key}/route_notes.json", svc.route_notes(), compact=True)
                    for s in ships:
                        write(f"{key}/recommendations_{s['mmsi']}.json", svc.recommendations(s["mmsi"]), compact=True)
                        write(f"{key}/explain_{s['mmsi']}.json", svc.explain(s["mmsi"]), compact=True)
        svc.set_route_states(default)
    write("event_2022.json", event_2022())


if __name__ == "__main__":
    main()

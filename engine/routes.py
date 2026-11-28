"""Shipping routes, chokepoints and their open / restricted / closed states.

Distances are approximate reference values. Waypoints are rough sketches for
drawing lines on the map, not navigation tracks. Longitudes on the Panama-Tokyo
route run past -180 so Leaflet draws it across the Pacific.
"""
from __future__ import annotations

import csv
import json
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path

OPEN, RESTRICTED, CLOSED = "open", "restricted", "closed"
STATES = (OPEN, RESTRICTED, CLOSED)


@dataclass(frozen=True)
class Chokepoint:
    id: str
    name: str
    fee_usd: float          # per transit (illustrative)
    wait_days: float        # normal waiting time per transit (illustrative)


CHOKEPOINTS: dict[str, Chokepoint] = {
    "panama": Chokepoint("panama", "Panama Canal", 500_000, 2.0),
    "suez": Chokepoint("suez", "Suez Canal and Red Sea", 600_000, 1.0),
    "hormuz": Chokepoint("hormuz", "Strait of Hormuz", 0, 0.0),
}

# Extra cost of a restricted chokepoint, per transit (editable).
RESTRICTED_EXTRA_WAIT_DAYS = 5.0
RESTRICTED_EXTRA_COST_USD = 300_000   # extra fees + war-risk insurance (illustrative)
# Per-chokepoint overrides: (extra wait days, extra cost per transit).
# Panama 2026: one LNG slot a day, waits of up to 11 days without a reservation, and slot
# auctions up to $5.3m (Argus via Hellenic Shipping News, 27 Aug 2026). A spot cargo without a
# slot waits rather than paying the auction, so restricted Panama = 2 + 9 = 11 days.
RESTRICTED_EXTRA = {"panama": (9.0, 0.0)}
RESTRICTED_SOURCES = {"panama": "https://www.hellenicshippingnews.com/sk-gas-pays-record-panama-canal-transit-fee/"}

TERMINALS = {
    "us_gulf": {"name": "Sabine Pass", "lat": 29.73, "lon": -93.87},
    "qatar": {"name": "Ras Laffan", "lat": 25.90, "lon": 51.60},
}
DESTINATIONS = {
    "nw_europe": {"name": "Rotterdam / Gate", "label": "Europe", "lat": 51.95, "lon": 4.05, "hub": "ttf"},
    "ne_asia": {"name": "Tokyo Bay", "label": "Asia", "lat": 35.30, "lon": 139.80, "hub": "jkm"},
}


@dataclass(frozen=True)
class Route:
    id: str
    origin: str
    destination: str
    chokepoints: tuple[str, ...]
    distance_nm: float
    waypoints: tuple[tuple[float, float], ...] = field(default=())

    @property
    def label(self) -> str:
        """Route name used in the API contract: Direct, Panama, Suez or Cape."""
        if "panama" in self.chokepoints:
            return "Panama"
        if "suez" in self.chokepoints:
            return "Suez"
        if self.id.endswith("_cape"):
            return "Cape"
        return "Direct"

    @property
    def dest_label(self) -> str:
        return DESTINATIONS[self.destination]["label"]

    def to_dict(self) -> dict:
        d = asdict(self)
        d["route"] = self.label
        d["dest"] = self.dest_label
        d["chokepoints"] = list(self.chokepoints)
        d["waypoints"] = [list(p) for p in self.waypoints]
        return d


_USG = (29.73, -93.87)
_FLORIDA = ((27.5, -90.0), (24.3, -83.0), (24.3, -81.5), (25.5, -79.8))
_ROTTERDAM_APPROACH = ((48.5, -6.0), (49.8, -4.0), (51.0, 1.6), (51.95, 4.05))
_RED_SEA_NORTHBOUND = ((12.6, 43.3), (20.0, 38.5), (27.5, 34.0), (29.9, 32.55), (31.5, 32.3))
_MED_WESTBOUND = ((34.0, 20.0), (37.0, 10.0), (35.95, -5.6), (38.0, -10.0), (43.5, -10.0))
_INDIAN_OCEAN_TO_TOKYO = ((5.2, 80.5), (6.0, 94.0), (3.0, 100.5), (1.3, 103.8),
                          (10.0, 112.0), (21.0, 121.0), (30.0, 135.0), (35.3, 139.8))
_QATAR_OUT = ((25.9, 51.6), (26.3, 54.0), (26.5, 56.5), (24.5, 58.5), (22.0, 60.0))

ROUTES: tuple[Route, ...] = (
    Route("usg_eu_atlantic", "us_gulf", "nw_europe", (), 5_000,
          (_USG, *_FLORIDA, (30.0, -77.0), (38.0, -55.0), (45.0, -30.0), *_ROTTERDAM_APPROACH)),
    Route("usg_asia_panama", "us_gulf", "ne_asia", ("panama",), 9_200,
          (_USG, (27.0, -90.5), (21.8, -85.8), (17.0, -81.5), (9.35, -79.9), (8.9, -79.55),
           (7.0, -80.0), (12.0, -100.0), (20.0, -130.0), (28.0, -160.0), (33.0, -190.0),
           (35.0, -215.0), (35.3, -220.2))),
    Route("usg_asia_suez", "us_gulf", "ne_asia", ("suez",), 14_500,
          (_USG, *_FLORIDA, (32.0, -60.0), (36.0, -20.0), (35.95, -5.6), (37.0, 10.0),
           (34.0, 20.0), (31.5, 32.3), (29.9, 32.55), (27.5, 34.0), (20.0, 38.5), (12.6, 43.3),
           (12.0, 51.0), *_INDIAN_OCEAN_TO_TOKYO)),
    Route("usg_asia_cape", "us_gulf", "ne_asia", (), 16_000,
          (_USG, *_FLORIDA, (30.0, -75.0), (10.0, -35.0), (-10.0, -25.0), (-30.0, 0.0),
           (-35.0, 18.5), (-36.0, 25.0), (-30.0, 60.0), (-15.0, 95.0), (-6.0, 105.8),
           (-3.0, 107.0), (5.0, 109.0), (12.0, 113.0), (21.0, 121.0), (30.0, 135.0),
           (35.3, 139.8))),
    Route("qat_eu_suez", "qatar", "nw_europe", ("hormuz", "suez"), 6_300,
          (*_QATAR_OUT, (14.0, 52.0), *_RED_SEA_NORTHBOUND, *_MED_WESTBOUND, *_ROTTERDAM_APPROACH)),
    Route("qat_eu_cape", "qatar", "nw_europe", ("hormuz",), 11_000,
          (*_QATAR_OUT, (-10.0, 55.0), (-28.0, 50.0), (-35.0, 25.0), (-35.0, 18.5),
           (-25.0, 5.0), (0.0, -15.0), (20.0, -22.0), (36.0, -15.0), (43.5, -10.0),
           *_ROTTERDAM_APPROACH)),
    Route("qat_asia_malacca", "qatar", "ne_asia", ("hormuz",), 6_500,
          (*_QATAR_OUT, (15.0, 65.0), (7.0, 73.0), *_INDIAN_OCEAN_TO_TOKYO)),
)
ROUTES_BY_ID = {r.id: r for r in ROUTES}


def default_states() -> dict[str, str]:
    return {c: OPEN for c in CHOKEPOINTS}


def normalise_states(states: dict[str, str] | None) -> dict[str, str]:
    """Fill in missing chokepoints as open and reject unknown values."""
    out = default_states()
    for k, v in (states or {}).items():
        if k not in CHOKEPOINTS:
            raise ValueError(f"unknown chokepoint {k!r}")
        if v not in STATES:
            raise ValueError(f"state for {k} must be one of {STATES}, got {v!r}")
        out[k] = v
    return out


def is_available(route: Route, states: dict[str, str]) -> bool:
    return all(states.get(c, OPEN) != CLOSED for c in route.chokepoints)


def closed_by(route: Route, states: dict[str, str]) -> list[str]:
    return [c for c in route.chokepoints if states.get(c, OPEN) == CLOSED]


def wait_days_one_way(route: Route, states: dict[str, str]) -> float:
    total = 0.0
    for c in route.chokepoints:
        total += CHOKEPOINTS[c].wait_days
        if states.get(c, OPEN) == RESTRICTED:
            total += RESTRICTED_EXTRA.get(c, (RESTRICTED_EXTRA_WAIT_DAYS, 0))[0]
    return total


def transit_cost_one_way(route: Route, states: dict[str, str]) -> float:
    total = 0.0
    for c in route.chokepoints:
        total += CHOKEPOINTS[c].fee_usd
        if states.get(c, OPEN) == RESTRICTED:
            total += RESTRICTED_EXTRA.get(c, (0, RESTRICTED_EXTRA_COST_USD))[1]
    return total


def routes_from(origin: str) -> list[Route]:
    return [r for r in ROUTES if r.origin == origin]


# ---------- route status by date (history mode) ----------

def load_status_table(path: str | Path) -> list[dict]:
    """Rows: chokepoint, state, start_date, end_date (blank = ongoing), note, source_url."""
    p = Path(path)
    if not p.exists():
        return []
    with p.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def states_on(day: date, table: list[dict], base: dict[str, str] | None = None) -> dict[str, str]:
    """Chokepoint states on a given day; the latest-starting matching row wins.
    Chokepoints with no matching row keep their state in `base` (default: all open)."""
    states = normalise_states(base)
    best_start: dict[str, date] = {}
    for row in table:
        start = date.fromisoformat(row["start_date"])
        end = date.fromisoformat(row["end_date"]) if row.get("end_date") else None
        if start <= day and (end is None or day <= end):
            c = row["chokepoint"]
            if c in states and (c not in best_start or start >= best_start[c]):
                states[c] = row["state"]
                best_start[c] = start
    return states


def export_routes_json(path: str | Path) -> None:
    """Write routes.json for the UI (served at GET /api/routes)."""
    Path(path).write_text(json.dumps([r.to_dict() for r in ROUTES], indent=1), encoding="utf-8")

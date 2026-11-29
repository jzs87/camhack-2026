"""Shipping routes, chokepoints and their open / restricted / closed states.

Distances are approximate reference values. Waypoints are rough sketches for
drawing lines on the map, not navigation tracks. Longitudes on the Panama-Tokyo
route run past -180 so Leaflet draws it across the Pacific.
"""
from __future__ import annotations

import csv
import json
import os
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path

OPEN, PARTIAL, RESTRICTED, CLOSED = "open", "partial", "restricted", "closed"
STATES = (OPEN, PARTIAL, RESTRICTED, CLOSED)   # partial = partly restricted (milder 2026 level)


@dataclass(frozen=True)
class Chokepoint:
    id: str
    name: str
    fee_usd: float          # toll per transit, laden
    wait_days: float        # normal waiting time per transit
    home_fee_usd: float | None = None   # toll per transit in ballast (default: same as laden)


CHOKEPOINTS: dict[str, Chokepoint] = {
    # Panama, 174k m3 LNG carrier, ACP tariff from 1 Jan 2025: $300k + $2.05/m3 laden = $656.7k;
    # ballast pays 85% = $558.2k. Normal wait about 2 days (Argus Feb 2026, Lloyd's List Mar 2026).
    "panama": Chokepoint("panama", "Panama Canal", 656_700, 2.0, 558_200),
    # Suez, LNG carrier: about $0.80m laden / $0.68m ballast after the SCA raised the LNG surcharge
    # to 19% from 15 Jul 2026 (Splash247). Estimate: assumes ~100k Suez net tonnage. ~1 day in convoy.
    "suez": Chokepoint("suez", "Suez Canal and Red Sea", 800_000, 1.0, 680_000),
    "hormuz": Chokepoint("hormuz", "Strait of Hormuz", 0, 0.0),
}

# What each state costs at each chokepoint beyond the toll and normal wait above, from 2026 reports
# (editable). "open" only adds Hormuz's peacetime war-risk cover. Each has one or more ways through:
# (extra wait days, extra cost, what the ship does).
# The model takes whichever costs less for that leg, valuing a day at charter rate (+ the cargo
# boiling off when laden). "closed" means no ship can use the route at all.
HULL_VALUE_USD = 225_000_000   # 175k m3 LNG carrier: ADNOC L&S ordered four for ~$900m (World Oil, 10 Jul 2026)
# Model assumption, not a quoted price: what it takes for the model to avoid restricted Suez the way
# real LNG carriers do, even at crisis charter rates ($5m per round trip; without it the model would
# send Qatari cargoes through the Red Sea once charter tops ~$120k/day). Per crossing.
SUEZ_AVOIDANCE_USD = 2_500_000
# Toll rebates by route: the SCA's 75% rebate for LNG carriers bound for Port Klang and east, laden and
# ballast (GAC; extended to 30 Jun 2026, renewal to Jun 2027 reported but unconfirmed).
TOLL_REBATES = {"usg_asia_suez": {"suez": 0.75}}

LEVELS = {
    OPEN: {
        # Hormuz before the 2026 war: hull war cover 0.15-0.25% (Lloyd's List), 0.1-0.15% or lower
        # (insurers via S&P Global, 30 Mar 2026), 0.25% headline (Marsh via Insurance Journal,
        # 6 Mar 2026). 0.2% central. One 7-day policy covers a normal Gulf call: once per round trip.
        "hormuz": ((0.0, 0.002 * HULL_VALUE_USD, "peacetime war-risk cover"),),
    },
    PARTIAL: {
        # Panama, Mar-May 2026 (canal full at 36-38 transits/day): unbooked waits 5.5-6.1 days
        # (Lloyd's List, Apr 2026). Neopanamax auctions averaged $385k over Mar-Apr, peak weekly
        # average $1.7m (Argus, week to 17 Apr): $0.8m central. Queueing is cheaper either way.
        "panama": ((4.0, 0.0, "queue"), (0.0, 800_000.0, "auction slot")),
        # Red Sea, Sep 2026: tankers with no Saudi link pay 0.2-0.3% of value (Reuters).
        "suez": ((0.0, 0.0025 * HULL_VALUE_USD, "war-risk cover"),),
        # Hormuz, late Mar-Apr 2026: premiums eased to about 1% (0.8% for some transits).
        "hormuz": ((0.0, 0.01 * HULL_VALUE_USD, "war-risk cover"),),
    },
    RESTRICTED: {
        # Panama, Aug-Oct 2026 (drought + Hormuz demand, Neopanamax cut to 9/day): waits 8.5-17 days,
        # but by direction: <4 days southbound (laden US -> Asia) vs >10 northbound in Aug 2026. So
        # +8 days laden, +11 empty heading back (HOME_WAIT_DAYS). Neopanamax slots averaged ~$2.5m in
        # Aug (Argus; the ~$1m figure was the smaller Panamax locks). Record $5.3m (LPG, 1 Sep).
        "panama": ((8.0, 0.0, "queue"), (0.0, 2_500_000.0, "auction slot")),
        # Red Sea: Bab al-Mandeb war-risk cover 0.5% of value per crossing (Marsh via S&P Global /
        # Al Jazeera, Jul 2026; range 0.5-1%), plus an avoidance cost: almost no LNG carrier has
        # passed Bab el-Mandeb since Jan 2024 (one in Feb 2025, one in Jul 2026), because owners,
        # charterers and crews refuse it. See SUEZ_AVOIDANCE_USD.
        "suez": ((0.0, 0.005 * HULL_VALUE_USD + SUEZ_AVOIDANCE_USD, "war-risk cover and avoidance cost"),),
        # Hormuz war-risk cover: 7.5% central, range 5-10%: Marsh 7.5-10% (Jul 2026), brokers to the FT
        # 6-10% (Oct), Wood Mackenzie "as much as 5%, sometimes higher" (25 Nov 2026). Plus a queue:
        # 1 day laden on the way out of the Gulf; 4 days empty waiting east of the strait to come in
        # (HOME_WAIT_DAYS). Fujairah median wait 5.97 days incl. port time (Portcast, 15-21 Nov 2026);
        # ~21 inbound transits/day (UKMTO, week to 18 Nov) against ~218 ships at anchor, many bunkering.
        "hormuz": ((1.0, 0.075 * HULL_VALUE_USD, "war-risk cover and queue"),),
    },
}
RESTRICTED_OPTIONS = LEVELS[RESTRICTED]
# Waits that differ on the ballast trip back (`home`). On Qatari routes the laden leg leaves the Gulf
# and the ballast leg enters it, and the Hormuz queue is ships waiting outside to come in.
HOME_WAIT_DAYS = {RESTRICTED: {"hormuz": 4.0, "panama": 11.0}}   # replaces only the queueing option
# One Hormuz policy (about 7 days) covers the ship in and out of the Gulf: charged once per round trip.
ONE_POLICY_PER_ROUND_TRIP = {"hormuz"}
SOURCES = {
    OPEN: {
        "panama": "https://pancanal.com/en/maritime-services/maritime-tariff/",
        "suez": "https://splash247.com/suez-canal-to-impose-steeper-transit-charges-from-mid-july/",
        "hormuz": "https://www.insurancejournal.com/news/international/2026/03/06/860842.htm",
    },
    PARTIAL: {
        "panama": "https://www.lloydslist.com/LL1156994/Hormuz-crisis-drives-up-Panama-Canal-delays-and-auction-prices",
        "suez": "https://www.insurancejournal.com/news/international/2026/09/25/886769.htm",
        "hormuz": "https://ibtimes.com.au/strait-hormuz-war-risk-insurance-costs-soar-millions-per-transit-amid-ongoing-middle-east-tensions-1866519",
    },
    RESTRICTED: {
        "panama": "https://www.argusmedia.com/en/news-and-insights/latest-market-news/2868137-panama-canal-tightens-transit-capacity-with-slot-cuts",
        "suez": "https://www.lloydslistintelligence.com/resources/blog/red-sea-brief---12-november-2026",
        "hormuz": "https://boereport.com/2026/11/25/qatar-lng-exports-hit-post-war-high-despite-rising-insurance-costs/",
    },
}
RESTRICTED_SOURCES = {**SOURCES[RESTRICTED],
                      "hull_value": "https://worldoil.com/news/2026/7/10/adnoc-l-s-orders-four-lng-carriers-to-expand-global-shipping-fleet/"}
# One line per chokepoint and state, for the UI and the judges.
STATE_NOTES = {
    "panama": {OPEN: "Open: about 2 days, toll ~$0.66m laden / $0.56m empty",
               PARTIAL: "Partly restricted: busy canal. Queue about 6 days, or buy a slot (~$0.8m) (spring 2026 level)",
               RESTRICTED: "Restricted: drought and slot cuts. Queue about 10 days laden heading south, 13 empty heading north, or buy a slot (~$2.5m)",
               CLOSED: "Closed: no transits, ships go round"},
    "suez": {OPEN: "Open: about 1 day, toll ~$0.8m laden / $0.68m empty (75% rebate for cargoes to Asia)",
             PARTIAL: "Partly restricted: some attack risk. War-risk cover ~0.25% of ship value (~$0.6m) per crossing",
             RESTRICTED: "Restricted: attacks in the Red Sea. War-risk cover ~0.5% of ship value (~$1.1m) per crossing, plus an avoidance cost: almost no LNG carrier has used it since Jan 2024",
             CLOSED: "Closed: no transits, ships go via the Cape"},
    "hormuz": {OPEN: "Open: no toll, no wait. Peacetime war-risk cover ~0.2% of ship value (~$0.45m) per trip into the Gulf",
               PARTIAL: "Partly restricted: tension. War-risk cover ~1% of ship value (~$2.3m) per trip into the Gulf",
               RESTRICTED: "Restricted: war. War-risk cover ~7.5% of ship value (~$17m, range 5-10%) per trip into the Gulf, plus about 4 days queueing to enter and 1 to leave",
               CLOSED: "Closed: no LNG leaves the Gulf"},
}


def state_notes(states: dict[str, str]) -> dict[str, str]:
    return {c: STATE_NOTES[c][states.get(c, OPEN)] for c in CHOKEPOINTS}


def state_source(chokepoint: str, state: str) -> str | None:
    return SOURCES.get(state, {}).get(chokepoint)


def passage(chokepoints, states: dict[str, str], day_cost: float = 0.0,
            home: bool = False, route_id: str | None = None,
            canal_only: tuple[str, ...] = ()) -> tuple[float, float, list[str]]:
    """(wait days, fees, choices) through `chokepoints`, taking the cheaper way through each
    partly restricted or restricted one when a day is worth `day_cost` dollars. `home` = the
    ballast trip back, where a chokepoint whose cover was bought on the way out (Hormuz) costs
    nothing extra."""
    wait, fees, choices = 0.0, 0.0, []
    for c in chokepoints:
        wait += CHOKEPOINTS[c].wait_days
        cp = CHOKEPOINTS[c]
        toll = cp.home_fee_usd if home and cp.home_fee_usd is not None else cp.fee_usd
        fees += toll * (1 - TOLL_REBATES.get(route_id, {}).get(c, 0.0))
        state = states.get(c, OPEN)
        # canal_only: the route uses the canal but not the waters the restriction is about
        # (Egypt-bound ships transit Suez from the north and never pass Bab el-Mandeb), so only the
        # toll and normal wait apply. A closed canal still shuts the route (is_available).
        opts = None if c in canal_only else LEVELS.get(state, {}).get(c)
        if opts:
            if home and c in HOME_WAIT_DAYS.get(state, {}):   # only the options that queue
                opts = tuple((HOME_WAIT_DAYS[state][c] if d > 0 else d, cost, what) for d, cost, what in opts)
            if home and c in ONE_POLICY_PER_ROUND_TRIP:
                opts = tuple((d, 0.0, what + " (already paid)") for d, _, what in opts)
            d, cost, what = min(opts, key=lambda o: o[0] * day_cost + o[1])
            wait += d
            fees += cost
            choices.append(f"{c}: {what}")
    return wait, fees, choices


TERMINALS = {
    "us_gulf": {"name": "Sabine Pass", "lat": 29.73, "lon": -93.87},
    "qatar": {"name": "Ras Laffan", "lat": 25.90, "lon": 51.60},
}
DESTINATIONS = {
    "nw_europe": {"name": "Rotterdam / Gate", "label": "Europe", "lat": 51.95, "lon": 4.05, "hub": "ttf"},
    "ne_asia": {"name": "Tokyo Bay", "label": "Asia", "lat": 35.30, "lon": 139.80, "hub": "jkm"},
}
# Egypt and South Asia (India, Pakistan, Bangladesh): tender markets. They buy a limited number of
# cargoes, mostly through tenders, at a premium (Egypt) or near JKM (South Asia), so they're priced
# but only count as a ship's best option when it is already heading there (you can't divert into a
# tender you haven't won). See TENDER_DESTS and netback.best(). Prices: engine/prices.py DERIVED_HUBS.
# Switch off with EXTRA_DESTINATIONS=0 (then the model is Europe vs Asia only, as before).
EXTRA_DESTINATIONS = os.environ.get("EXTRA_DESTINATIONS", "1") != "0"
EXTRA_DEST_INFO = {
    # Ain Sokhna, Gulf of Suez: ~80% of Egypt's LNG cargoes land at its FSRUs (Kpler, 2026). Damietta's
    # FSRU (Energos Winter) was hit by a drone on 29 Jul 2026 and Kpler reported no cargo unloaded
    # there since, so the model uses Ain Sokhna: a full Suez Canal transit from the north.
    "egypt": {"name": "Ain Sokhna", "label": "Egypt", "lat": 29.65, "lon": 32.36, "hub": "egypt", "tender": True},
    # Dahej (Petronet LNG), India's largest LNG import terminal; stands in for India, Pakistan, Bangladesh.
    "south_asia": {"name": "Dahej", "label": "South Asia", "lat": 21.71, "lon": 72.56, "hub": "wim", "tender": True},
}
if EXTRA_DESTINATIONS:
    DESTINATIONS.update(EXTRA_DEST_INFO)
CORE_DESTS = ("Europe", "Asia")                     # history mode and the Europe-vs-Asia meters stay on these
TENDER_DESTS = frozenset(d["label"] for d in DESTINATIONS.values() if d.get("tender"))
PRICED_DESTS = tuple(dict.fromkeys(d["label"] for d in DESTINATIONS.values()))   # every destination the model prices


@dataclass(frozen=True)
class Route:
    id: str
    origin: str
    destination: str
    chokepoints: tuple[str, ...]
    distance_nm: float
    waypoints: tuple[tuple[float, float], ...] = field(default=())
    canal_only: tuple[str, ...] = ()   # chokepoints used only for the canal itself (see passage)

    @property
    def label(self) -> str:
        """Route name used in the API contract: Direct, Panama, Suez or Cape."""
        if "panama" in self.chokepoints:
            return "Panama"
        if "suez" in self.chokepoints and "suez" not in self.canal_only:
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
# Egypt and South Asia routes. No published port-to-port figures found, so distances are the waypoint
# lengths x 0.99 (the US routes above are 0.97-1.00 of their waypoint lengths). Estimates.
_MED_EASTBOUND = ((32.0, -60.0), (36.0, -20.0), (35.95, -5.6), (37.0, 10.0), (34.0, 20.0))
_DAHEJ_APPROACH = ((20.5, 70.0), (20.6, 71.6), (21.3, 72.4), (21.71, 72.56))
EXTRA_ROUTES: tuple[Route, ...] = (
    # Ain Sokhna via Gibraltar and a full southbound Suez transit: pays the canal toll and wait both
    # ways but none of the Red Sea war-risk or avoidance cost (canal_only). 6,630 nm = waypoints x 0.99
    # (cross-check: Searoutes Houston-Port Said 6,732 nm + canal + Gulf of Suez = ~6,850 nm).
    Route("usg_egypt_sokhna", "us_gulf", "egypt", ("suez",), 6_630,
          (_USG, *_FLORIDA, *_MED_EASTBOUND, (31.5, 32.3), (29.9, 32.55), (29.65, 32.36)),
          canal_only=("suez",)),
    Route("usg_sasia_cape", "us_gulf", "south_asia", (), 12_710,
          (_USG, *_FLORIDA, (30.0, -75.0), (10.0, -35.0), (-10.0, -25.0), (-30.0, 0.0),
           (-35.0, 18.5), (-36.0, 25.0), (-28.0, 45.0), (-12.0, 55.0), (5.0, 62.0), (18.0, 67.0),
           *_DAHEJ_APPROACH)),
    Route("usg_sasia_suez", "us_gulf", "south_asia", ("suez",), 9_620,
          (_USG, *_FLORIDA, *_MED_EASTBOUND, (31.5, 32.3), (29.9, 32.55), (27.5, 34.0), (20.0, 38.5),
           (12.6, 43.3), (12.0, 51.0), (16.0, 60.0), *_DAHEJ_APPROACH)),
)
if EXTRA_DESTINATIONS:
    ROUTES = ROUTES + EXTRA_ROUTES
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


def wait_days_one_way(route: Route, states: dict[str, str], day_cost: float = 0.0) -> float:
    return passage(route.chokepoints, states, day_cost)[0]


def transit_cost_one_way(route: Route, states: dict[str, str], day_cost: float = 0.0) -> float:
    return passage(route.chokepoints, states, day_cost)[1]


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

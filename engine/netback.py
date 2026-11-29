"""Netback model: what a cargo is worth at each destination after shipping.

netback = (delivered volume x (price - regas fee) - voyage cost) / loaded volume
(regas fee only for TTF; JKM is already a delivered ex-ship price)

It's computed twice: on today's spot prices and on prices for the arrival
month. When the two pick different destinations, the cargo is "out of sync".
All defaults are illustrative and live in Params, so the UI can expose them.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
from datetime import date, timedelta

from . import routes as R


@dataclass(frozen=True)
class Params:
    cargo_mmbtu: float = 3_600_000      # ~174k m3 carrier
    speed_kn: float = 17.5              # reference speed: laden, natural boil-off just covers propulsion
    optimise_speed: bool = True         # pick the most valuable speed per route (slow steaming vs racing)
    speed_options: tuple = (14.0, 15.0, 16.0, 17.0, 17.5, 18.0, 19.0, 19.5)   # typical LNG carrier range
    cost_of_capital: float = 0.045      # per year: cargo revenue arrives later on longer routes (illustrative)
    boiloff_per_day: float = 0.0010     # 0.10 %/day while laden
    charter_per_day: float = 31_000     # Atlantic spot, Spark via Reuters, 13 Nov 2026
    fuel_per_day: float = 25_000        # ballast leg only: laden, the ship burns its own boil-off,
                                        # which is already taken off the delivered volume
    port_fees_usd: float = 500_000
    regas_fee: float = 0.58             # $/MMBtu: NW Europe ex-ship LNG traded $0.58 under front-month
                                        # TTF (Spark/S&P/Argus via Reuters, 16 Oct 2026) ...
    regas_hubs: tuple = ("ttf",)        # ... only where the hub price is for gas already regasified
                                        # (TTF). JKM is a delivered ex-ship (DES) price: no regas.
    return_leg: bool = True             # charterer pays the ballast trip back
    hh_multiplier: float = 1.15         # US FOB cost = 1.15 x Henry Hub ...
    tolling_fee: float = 0.0            # ... + tolling fee (sunk for a spot decision)
    qatar_fob: float = 1.60             # Qatar's cost to make one more cargo: variable cost of LNG
                                        # production $1.60/MMBtu (Rystad, Qatargas 1 Train 1, via
                                        # Petroleum Economist 2021). Estimate; same for every route,
                                        # so it moves profit but never the pick.

    def with_(self, **kw) -> "Params":
        return replace(self, **kw)


@dataclass
class Option:
    route_id: str
    origin: str
    dest: str            # contract label: "Europe" / "Asia"
    route: str           # contract label: "Direct" / "Panama" / "Suez" / "Cape"
    chokepoints: list[str]
    available: bool
    closed_by: list[str]
    distance_nm: float
    days: float          # laden days incl. chokepoint waits
    arrival: str         # ISO date
    price_spot: float | None = None
    price_arrival: float | None = None
    boiloff_pct: float | None = None
    voyage_cost_usd: float | None = None
    netback_spot: float | None = None
    netback: float | None = None         # on arrival-date prices (the headline number)
    margin: float | None = None
    speed_kn: float | None = None        # chosen speed (knots)
    financing_usd: float | None = None   # cost of waiting for the sale proceeds
    estimates: list[str] = field(default_factory=list)
    rank: int | None = None

    def to_dict(self) -> dict:
        return asdict(self)


def fob_cost(origin: str, prices, load_day: date, p: Params) -> float:
    if origin == "us_gulf":
        return p.hh_multiplier * prices.spot("hh", load_day).price + p.tolling_fee
    if origin == "qatar":
        return p.qatar_fob
    raise ValueError(f"unknown origin {origin!r}")


def ballast_speed(p: Params) -> float:
    if not p.optimise_speed or p.fuel_per_day <= 0:
        return p.speed_kn
    v = p.speed_kn * (p.charter_per_day / (2 * p.fuel_per_day)) ** (1 / 3)
    return round(min(max(v, min(p.speed_options)), max(p.speed_options)), 1)


def voyage(route: R.Route, states: dict[str, str], p: Params,
           speed: float | None = None, price: float | None = None) -> tuple[float, float, float]:
    """Returns (laden_days, boiloff_fraction, voyage_cost_usd) at `speed` knots (default p.speed_kn).

    Engine fuel per day rises with the cube of speed. Laden, the ship burns its boil-off: at the
    reference speed natural boil-off is enough; faster, extra cargo is burned (forced boil-off).
    Ballast, it buys fuel at fuel_per_day x (speed / reference)^3.
    At a restricted chokepoint each leg takes the cheaper way through (queue or pay): laden, a day
    costs charter + the cargo boiling off (at `price`); empty, just charter."""
    v = speed or p.speed_kn
    k = (v / p.speed_kn) ** 3
    laden_day = p.charter_per_day + p.boiloff_per_day * p.cargo_mmbtu * (price or 0.0)
    wait, laden_fees, _ = R.passage(route.chokepoints, states, laden_day, route_id=route.id, canal_only=route.canal_only)
    sea_days = route.distance_nm / (v * 24)
    laden_days = sea_days + wait
    boiloff = p.boiloff_per_day * (sea_days * max(1.0, k) + wait)
    # Empty on the way back, so only charter vs fuel matters: the cheapest speed solves
    # d/dv [(charter + fuel (v/v0)^3) / v] = 0  ->  v = v0 (charter / (2 fuel))^(1/3)
    vb = ballast_speed(p)
    home_wait, home_fees, _ = R.passage(route.chokepoints, states, p.charter_per_day, home=True,
                                        route_id=route.id, canal_only=route.canal_only)
    ballast_sea = route.distance_nm / (vb * 24)
    ballast_days = (ballast_sea + home_wait) if p.return_leg else 0.0
    ballast_fuel = p.fuel_per_day * (ballast_sea * (vb / p.speed_kn) ** 3 + home_wait) if p.return_leg else 0.0
    cost = (p.charter_per_day * (laden_days + ballast_days) + ballast_fuel
            + laden_fees + (home_fees if p.return_leg else 0.0)
            + p.port_fees_usd)
    return laden_days, boiloff, cost


def financing_cost(price: float, boiloff: float, days: float, p: Params, hub: str = "ttf") -> float:
    """$ lost because the sale proceeds arrive `days` after loading (simple interest)."""
    return _revenue(price, boiloff, p, hub) * p.cost_of_capital * days / 365


def _revenue(price: float, boiloff: float, p: Params, hub: str) -> float:
    regas = p.regas_fee if hub in p.regas_hubs else 0.0
    return p.cargo_mmbtu * (1 - boiloff) * (price - regas)


def netback_at(price: float, boiloff: float, cost: float, p: Params, hub: str = "ttf",
               days: float = 0.0) -> float:
    return (_revenue(price, boiloff, p, hub) - financing_cost(price, boiloff, days, p, hub) - cost) / p.cargo_mmbtu


def evaluate(origin: str, load_day: date, route_states: dict[str, str] | None,
             prices, params: Params | None = None) -> list[Option]:
    """Every route from `origin`, ranked by netback on arrival-date prices.

    Closed routes are returned with available=False so the UI can draw them dashed.
    """
    p = params or Params()
    states = R.normalise_states(route_states)
    fob = fob_cost(origin, prices, load_day, p)
    out: list[Option] = []
    for route in R.routes_from(origin):
        hub = R.DESTINATIONS[route.destination]["hub"]
        speeds = p.speed_options if p.optimise_speed and R.is_available(route, states) else (p.speed_kn,)
        best_opt = None
        for v in speeds:
            opt = _option(route, origin, hub, v, load_day, states, prices, p, fob)
            if best_opt is None or (opt.netback or 0) > (best_opt.netback or 0):
                best_opt = opt
        opt = best_opt
        out.append(opt)
    # Best first; tender markets (Egypt, South Asia) after the others, since they're never the pick
    # for a ship that isn't already heading there (see best()).
    ranked = sorted((o for o in out if o.available), key=lambda o: (o.dest in R.TENDER_DESTS, -o.netback))
    for i, o in enumerate(ranked, 1):
        o.rank = i
    return ranked + [o for o in out if not o.available]


def _option(route, origin, hub, speed, load_day, states, prices, p: Params, fob: float) -> Option:
    laden_days, boiloff, cost = voyage(route, states, p, speed, prices.spot(hub, load_day).price)
    arrival = load_day + timedelta(days=round(laden_days))
    opt = Option(route_id=route.id, origin=origin, dest=route.dest_label, route=route.label,
                 chokepoints=list(route.chokepoints), available=R.is_available(route, states),
                 closed_by=R.closed_by(route, states), distance_nm=route.distance_nm,
                 days=round(laden_days, 1), arrival=arrival.isoformat(), speed_kn=speed)
    if opt.available:
        spot_q = prices.spot(hub, load_day)
        arr_q = prices.arrival(hub, arrival, load_day)
        opt.price_spot = round(spot_q.price, 3)
        opt.price_arrival = round(arr_q.price, 3)
        opt.boiloff_pct = round(boiloff * 100, 2)
        opt.voyage_cost_usd = round(cost)
        opt.financing_usd = round(financing_cost(arr_q.price, boiloff, laden_days, p, hub))
        opt.netback_spot = round(netback_at(spot_q.price, boiloff, cost, p, hub, laden_days), 3)
        opt.netback = round(netback_at(arr_q.price, boiloff, cost, p, hub, laden_days), 3)
        opt.margin = round(opt.netback - fob, 3)
        opt.estimates = [n for n in (spot_q.note, arr_q.note) if n] + \
                        [f"{hub}_estimate"] * (spot_q.estimate or arr_q.estimate)
    return opt


def eligible(dest: str, heading_to: str | None = None) -> bool:
    """Tender markets (Egypt, South Asia) only count as a ship's best option when it is already
    heading there: their cargoes are bought by tender, so a ship can't just divert into one."""
    return dest not in R.TENDER_DESTS or dest == heading_to


def best(options: list[Option], on: str = "netback", heading_to: str | None = None) -> Option | None:
    avail = [o for o in options if o.available and getattr(o, on) is not None and eligible(o.dest, heading_to)]
    return max(avail, key=lambda o: getattr(o, on)) if avail else None


def best_by_dest(options: list[Option], on: str = "netback") -> dict[str, Option]:
    """Best available route to each destination."""
    out: dict[str, Option] = {}
    for o in options:
        if o.available and (o.dest not in out or getattr(o, on) > getattr(out[o.dest], on)):
            out[o.dest] = o
    return out


def out_of_sync(options: list[Option]) -> dict | None:
    """If today's prices and arrival-date prices pick different destinations, say how."""
    b_spot, b_arr = best(options, "netback_spot"), best(options, "netback")
    if not b_spot or not b_arr or b_spot.dest == b_arr.dest:
        return None
    by = best_by_dest(options)
    return {"spot_pick": b_spot.dest, "arrival_pick": b_arr.dest,
            "arrival_days": b_arr.days,
            "extra_usd_mmbtu": round(b_arr.netback - by[b_spot.dest].netback, 3)}


def recommendations(origin: str, load_day: date, route_states, prices, params=None,
                    heading_to: str | None = None) -> list[dict]:
    """Shape for GET /api/recommendations: available options, best first. Tender markets the ship
    isn't heading to come last, marked "tender": true (shown for comparison, never the pick)."""
    p = params or Params()
    fob = fob_cost(origin, prices, load_day, p)
    opts = [o for o in evaluate(origin, load_day, route_states, prices, p) if o.available]
    opts.sort(key=lambda o: (not eligible(o.dest, heading_to), -o.netback))   # eligible first, then best first
    # profit = netback - what the US gas costs (same for every route, so the ranking is the same).
    # profit_usd is for one standard cargo, the easiest number to read on screen.
    return [{"dest": o.dest, "route": o.route, "netback": o.netback, "days": o.days,
             "arrival": o.arrival, "profit": o.margin, "profit_usd": round(o.margin * p.cargo_mmbtu),
             "us_gas_cost": round(fob, 3), "voyage_cost_usd": o.voyage_cost_usd,
             "financing_usd": o.financing_usd, "speed_kn": o.speed_kn,
             "tender": o.dest in R.TENDER_DESTS, "estimated_price": any(e.endswith("_estimate") for e in o.estimates)
                                                                    or o.dest in R.TENDER_DESTS}
            for o in opts]

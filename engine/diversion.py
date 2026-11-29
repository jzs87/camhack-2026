"""Diversion: for a laden ship already at sea, what is each destination worth from where it is now?

Costs already paid (the miles sailed, the gas burned so far) are sunk, so only what's ahead counts:
  remaining distance = sea miles to the nearest waypoint of each route + the rest of that route
  (route lengths are scaled so a full route matches its reference distance)
  remaining cost     = charter + boil-off + financing for the rest of the laden voyage,
                       canals still ahead, the ballast trip home (same as at loading) and port fees.
The option with the highest remaining netback is where the cargo should go now. If that's not
where the ship is heading, diverting would earn `gain_usd` more on this cargo.
"""
from __future__ import annotations

import math
from datetime import date, timedelta

from . import routes as R
from .netback import Params, ballast_speed, eligible, financing_cost, _revenue

CHOKEPOINT_POS = {"panama": (9.1, -79.7), "suez": (30.5, 32.3), "hormuz": (26.5, 56.3)}
MIN_NM_FROM_TERMINAL = 30      # closer than this, the ship is treated as still loading / just left


def haversine_nm(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 3440.065 * math.asin(math.sqrt(min(1.0, h)))


def _norm(p):
    """Waypoints past -180 (the Pacific crossing) back into the usual range."""
    lat, lon = p
    return (lat, (lon + 540) % 360 - 180)


def remaining_on_route(route: R.Route, pos: tuple[float, float]) -> tuple[float, int]:
    """(nautical miles still to sail, index of the waypoint joined) from `pos` via `route`."""
    pts = [_norm(p) for p in route.waypoints]
    legs = [haversine_nm(a, b) for a, b in zip(pts, pts[1:])]
    scale = route.distance_nm / sum(legs) if legs and sum(legs) else 1.0
    # Join at the nearest waypoint (a straight line to a far-off waypoint would cross land).
    i = min(range(len(pts)), key=lambda j: haversine_nm(pos, pts[j]))
    return haversine_nm(pos, pts[i]) + sum(legs[i:]) * scale, i


def chokepoints_ahead(route: R.Route, joined_at: int) -> list[str]:
    pts = [_norm(p) for p in route.waypoints]
    ahead = []
    for c in route.chokepoints:
        nearest = min(range(len(pts)), key=lambda i: haversine_nm(pts[i], CHOKEPOINT_POS[c]))
        if nearest >= joined_at:
            ahead.append(c)
    return ahead


# Every US Gulf export terminal (as in backend/ais_lng_test.py): a ship near any of them is loading.
US_TERMINALS = [(29.74, -93.87), (29.76, -93.93), (30.04, -93.33), (29.78, -93.34),
                (28.94, -95.31), (27.89, -97.27), (29.60, -89.90)]


def at_sea(origin: str, pos: tuple[float, float] | None) -> bool:
    if not pos or None in pos:
        return False
    terminals = US_TERMINALS if origin == "us_gulf" else [(R.TERMINALS[origin]["lat"], R.TERMINALS[origin]["lon"])]
    return min(haversine_nm(pos, t) for t in terminals) > MIN_NM_FROM_TERMINAL


def options_from(origin: str, pos: tuple[float, float], today: date, states, prices,
                 params: Params | None = None) -> list[dict]:
    p = params or Params()
    states = R.normalise_states(states)
    out = []
    for route in R.routes_from(origin):
        if not R.is_available(route, states):
            continue
        hub = R.DESTINATIONS[route.destination]["hub"]
        nm, joined = remaining_on_route(route, pos)
        ahead = chokepoints_ahead(route, joined)
        spot = prices.spot(hub, today).price
        laden_day = p.charter_per_day + p.boiloff_per_day * p.cargo_mmbtu * spot
        wait, ahead_fees, _ = R.passage(ahead, states, laden_day, route_id=route.id, canal_only=route.canal_only)
        home_wait, home_fees, _ = R.passage(route.chokepoints, states, p.charter_per_day, home=True,
                                            route_id=route.id, canal_only=route.canal_only)
        sea = nm / (p.speed_kn * 24)
        days = sea + wait
        arrival = today + timedelta(days=round(days))
        price = prices.arrival(hub, arrival, today).price
        boiloff = p.boiloff_per_day * days
        vb = ballast_speed(p)
        home_sea = route.distance_nm / (vb * 24)
        cost = (p.charter_per_day * (days + (home_sea + home_wait if p.return_leg else 0))
                + (p.fuel_per_day * (home_sea * (vb / p.speed_kn) ** 3 + home_wait) if p.return_leg else 0)
                + ahead_fees + (home_fees if p.return_leg else 0)
                + p.port_fees_usd)
        fin = financing_cost(price, boiloff, days, p, hub)
        netback = (_revenue(price, boiloff, p, hub) - fin - cost) / p.cargo_mmbtu
        out.append({"dest": route.dest_label, "route": route.label, "tender": route.dest_label in R.TENDER_DESTS,
                    "remaining_nm": round(nm),
                    "days": round(days, 1), "arrival": arrival.isoformat(), "price": round(price, 3),
                    "netback": round(netback, 3), "chokepoints_ahead": ahead})
    return sorted(out, key=lambda o: o["netback"], reverse=True)


def diversion(origin: str, pos, heading_to: str | None, today: date, states, prices,
              params: Params | None = None) -> dict | None:
    """None while the ship is still at the terminal (then the loading decision applies)."""
    if not at_sea(origin, pos):
        return None
    p = params or Params()
    opts = options_from(origin, pos, today, states, prices, p)
    if not opts:
        return None
    # tender markets (Egypt, South Asia) only if it's already heading there
    best = next((o for o in opts if eligible(o["dest"], heading_to)), None)
    if best is None:
        return None
    current = next((o for o in opts if o["dest"] == heading_to), None) if heading_to else None
    gain = best["netback"] - current["netback"] if current else None
    return {"heading_to": heading_to, "best_dest": best["dest"], "best_route": best["route"],
            "divert": bool(current and best["dest"] != heading_to and gain > 0),
            "gain": round(gain, 3) if gain is not None else None,
            "gain_usd": round(gain * p.cargo_mmbtu) if gain is not None else None,
            "options": opts, "estimated": True,
            "method": "Remaining voyage only (sunk costs ignored), from the ship's latest AIS position"}

"""Estimated positions for ships out of AIS range (dead reckoning).

Free AIS is shore-based, so a ship vanishes about 50 nm offshore. If an LNG carrier was last
seen under way and we know where it's heading, we move it along that route at its last
reported speed for the time since. The estimate is replaced as soon as a real report arrives
(e.g. at Gibraltar or in the Channel).
"""
from __future__ import annotations

from . import routes as R
from .diversion import haversine_nm

STALE_MINUTES = 30        # no report for this long while under way -> estimate
MIN_SPEED_KN = 5.0        # slower than this, it's manoeuvring or at anchor: don't extrapolate
MAX_HOURS = 24 * 45       # don't extrapolate beyond any voyage we model


def route_for(origin: str, dest: str, pos: tuple[float, float], states) -> R.Route | None:
    """The open route to `dest` that passes closest to where the ship was last seen."""
    options = [r for r in R.routes_from(origin) if r.dest_label == dest and R.is_available(r, states)]
    if not options:
        return None
    return min(options, key=lambda r: min(haversine_nm(pos, tuple(p)) for p in r.waypoints))


def advance(route: R.Route, pos: tuple[float, float], nm: float) -> dict:
    """Move `nm` nautical miles along `route`, starting from the waypoint nearest `pos`.

    Returns {"lat", "lon", "track": [[lat, lon], ...] from the last report, "arrived": bool}.
    Waypoints keep their raw longitudes (the Pacific crossing runs past -180), as the map uses them."""
    pts = [tuple(p) for p in route.waypoints]
    i = min(range(len(pts)), key=lambda j: haversine_nm(pos, pts[j]))
    # if the nearest waypoint is behind the ship (it's between i and i+1), start from the next one
    if i + 1 < len(pts) and haversine_nm(pos, pts[i + 1]) < haversine_nm(pts[i], pts[i + 1]):
        i += 1
    track, here, left = [list(pos)], pos, nm
    for nxt in pts[i:]:
        leg = haversine_nm(here, nxt)
        if leg >= left:
            f = left / leg if leg else 0.0
            here = (here[0] + (nxt[0] - here[0]) * f, here[1] + (nxt[1] - here[1]) * f)
            track.append(list(here))
            return {"lat": round(here[0], 4), "lon": round(here[1], 4), "track": track, "arrived": False}
        left -= leg
        here = nxt
        track.append(list(here))
    return {"lat": here[0], "lon": here[1], "track": track, "arrived": True}


def estimate(origin: str, pos: tuple[float, float], sog: float | None, hours: float, dest: str | None,
             states) -> dict | None:
    """Estimated position now, or None when we shouldn't guess (fresh report, slow, no destination)."""
    if dest not in ("Europe", "Asia") or sog is None or sog < MIN_SPEED_KN or hours * 60 < STALE_MINUTES:
        return None
    route = route_for(origin, dest, pos, R.normalise_states(states))
    if route is None:
        return None
    est = advance(route, pos, sog * min(hours, MAX_HOURS))
    est.update(route=route.label, hours=round(hours, 1), speed_kn=round(sog, 1))
    return est

"""Predicted positions now for LNG carriers last sighted at sea by satellite (Global Fishing Watch).

Input (backend/gfw_sightings.py fetch -> sightings.json): for each LNG carrier, the TILE_DEG squares along
the US routes it was in, with the hour it entered and left each one (GFW data stops ~4 days back).

Method, per ship (every step an estimate; the output says so):
  1. Route: the US route (Europe direct, Asia via Panama, Cape or Suez) that passes through the most of
     the squares the ship was seen in, in the order it visited them.
  2. Direction: squares later in time must lie further along the route. Ships going the other way are
     sailing back to the US empty and are left out (the model prices cargoes, not ballast legs).
  3. Last sighting: where the route enters the latest square, moved on at the ship's speed for the hours
     it spent in that square (capped at where the route leaves the square).
  4. Speed: route distance between the entry points of its last two squares over the hours between
     those entries, kept between 10 and 20 knots (else GFW's mean speed, else 16 knots).
  5. Now: moved on along the route at that speed for the hours since the last sighting. Ships that would
     have arrived already are left out.
  Uncertainty: +-2 knots of speed over the hours since the sighting, plus half a square.
  US cargoes only: the ship must have been seen on the US side of its route (west of 40W in the
  Atlantic, Gulf or Caribbean; or the Pacific north of the equator for Panama), else it is more likely
  a Nigerian, Qatari or Australian cargo on a stretch of sea our routes share. And the squares must
  pick one destination: if a Europe route and an Asia route fit equally well, the ship is left out.
  Seen in only one square: its direction can't be told, so it is left out.
  Into the Mediterranean: Suez is restricted (Red Sea attacks), and US cargoes to Asia go round the Cape
  or through Panama, so a US ship heading for Gibraltar is taken to be bound for Mediterranean Europe
  (Spain, Italy, Greece, Turkey). It is moved on along the Suez route but stops at 28E, the Aegean.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

from . import routes as R

STEP_NM = 15.0
SPEED_RANGE = (10.0, 20.0)
DEFAULT_SPEED = 16.0
SPEED_ERR_KN = 2.0
MED_END_LON = 28.0            # Mediterranean cargoes: Aegean / Turkey, the far end of the usual landfalls
MIN_FROM_START_NM = 120.0     # still by the terminal at its last sighting: our own AIS covers the Gulf
ROUTE_PREF = ("usg_eu_atlantic", "usg_asia_panama", "usg_asia_cape", "usg_asia_suez")


def _nm(a, b) -> float:
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 3440.065 * math.asin(min(1.0, math.sqrt(h)))


def densify(waypoints) -> list[tuple[float, float, float]]:
    """(lat, lon, nm from start) every ~STEP_NM, straight lines in lat/lon as the map draws them."""
    out = [(waypoints[0][0], waypoints[0][1], 0.0)]
    s = 0.0
    for a, b in zip(waypoints, waypoints[1:]):
        leg = _nm(a, b)
        n = max(1, int(leg / STEP_NM))
        prev = a
        for k in range(1, n + 1):
            p = (a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)
            s += _nm(prev, p)
            out.append((p[0], p[1], s))
            prev = p
    return out


def _wrap(lon: float) -> float:
    return (lon + 180) % 360 - 180


def _in_tile(lat, lon, tile, deg) -> bool:
    la, lo = tile
    return la <= lat < la + deg and lo <= _wrap(lon) < lo + deg


def _segments(pts, tile, deg) -> list[tuple[float, float]]:
    """(entry nm, exit nm) of each stretch of the route inside a square."""
    segs, cur = [], None
    for lat, lon, s in pts:
        if _in_tile(lat, lon, tile, deg):
            cur = [s, s] if cur is None else [cur[0], s]
        elif cur is not None:
            segs.append(tuple(cur)); cur = None
    if cur is not None:
        segs.append(tuple(cur))
    return segs


def _at(pts, s) -> tuple[float, float]:
    s = max(0.0, min(s, pts[-1][2]))
    for (la1, lo1, s1), (la2, lo2, s2) in zip(pts, pts[1:]):
        if s2 >= s:
            f = (s - s1) / (s2 - s1) if s2 > s1 else 0.0
            return la1 + (la2 - la1) * f, lo1 + (lo2 - lo1) * f
    return pts[-1][0], pts[-1][1]


def _bearing(a, b) -> float:
    p1, p2, dl = math.radians(a[0]), math.radians(b[0]), math.radians(b[1] - a[1])
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return round((math.degrees(math.atan2(y, x)) + 360) % 360, 1)


def _ts(v) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None


def visits(rows: list[dict]) -> list[dict]:
    """One visit per square: earliest entry, latest exit, mean speed (DAILY rows are merged)."""
    by: dict[tuple, dict] = {}
    for r in rows:
        t = tuple(r["tile"])
        e, x = _ts(r.get("entryTimestamp")), _ts(r.get("exitTimestamp"))
        if e is None or x is None:
            continue
        v = by.setdefault(t, {"tile": t, "entry": e, "exit": x, "speeds": []})
        v["entry"], v["exit"] = min(v["entry"], e), max(v["exit"], x)
        if r.get("speed"):
            v["speeds"].append(float(r["speed"]))
    return sorted(by.values(), key=lambda v: (v["entry"], v["exit"]))


def _us_side(tile, rid, deg) -> bool:
    la, lo = tile
    if lo + deg <= -40 and la >= 0:                 # western Atlantic, Gulf of Mexico, Caribbean
        return lo >= -100
    return rid == "usg_asia_panama" and lo < -80 and la >= 0      # Pacific side, after the canal


def predict_one(vrows: list[dict], routes: dict, deg: int, now: datetime) -> dict | None:
    vs = visits(vrows)
    if not vs:
        return None
    best, scores = None, {}
    for rid in ROUTE_PREF:
        if rid not in routes:
            continue
        pts = routes[rid]
        hits = []
        for v in vs:
            segs = _segments(pts, v["tile"], deg)
            if segs:
                # the stretch that keeps the order: first one after the previous hit
                prev = hits[-1][1][0] if hits else -1
                seg = next((sg for sg in segs if sg[0] >= prev), segs[-1])
                hits.append((v, seg))
        if not hits:
            continue
        order_ok = all(b[1][0] >= a[1][0] for a, b in zip(hits, hits[1:]))
        score = (len(hits) / len(vs), order_ok, -ROUTE_PREF.index(rid))
        scores[rid] = score[:2]
        if best is None or score > best[0]:
            best = (score, rid, hits)
    if best is None or best[0][0] < 0.5:
        return None
    _, rid, hits = best
    if len(hits) < 2:
        return None                                   # one square: can't tell which way it was going
    dest = {r.id: r.dest_label for r in R.ROUTES}
    if any(dest[o] != dest[rid] and sc == scores[rid] for o, sc in scores.items()):
        return None                                   # Europe or Asia? the squares can't tell
    if not any(_us_side(v["tile"], rid, deg) for v, _ in hits):
        return None                                   # never seen on the US side: probably not a US cargo
    pts = routes[rid]
    if len(hits) >= 2 and hits[-1][1][0] < hits[0][1][0]:
        return None                                   # moving back towards the US: an empty ship
    last_v, last_seg = hits[-1]
    speed = None
    if len(hits) >= 2:
        (pv, pseg), (lv, lseg) = hits[-2], hits[-1]
        hrs = (lv["entry"] - pv["entry"]).total_seconds() / 3600
        if hrs > 2 and lseg[0] > pseg[0]:
            speed = (lseg[0] - pseg[0]) / hrs
    if speed is None or not (SPEED_RANGE[0] <= speed <= SPEED_RANGE[1]):
        sp = last_v["speeds"]
        speed = sum(sp) / len(sp) if sp else DEFAULT_SPEED
        speed = DEFAULT_SPEED if not (SPEED_RANGE[0] <= speed <= SPEED_RANGE[1]) else speed
    in_tile_h = (last_v["exit"] - last_v["entry"]).total_seconds() / 3600
    first_square = len(hits) == 1 or last_seg[0] <= pts[0][2] + 1
    s_seen = last_seg[1] if first_square and in_tile_h > 48 else min(last_seg[1], last_seg[0] + speed * in_tile_h)
    if s_seen < MIN_FROM_START_NM:
        return None
    hours = (now - last_v["exit"]).total_seconds() / 3600
    if hours < 0:
        return None
    s_now = s_seen + speed * hours
    end = pts[-1][2] - 30
    med = rid == "usg_asia_suez"
    if med:     # bound for Mediterranean Europe: the voyage ends in the Aegean, before Suez
        end = next((sp for la, lo, sp in pts if lo >= MED_END_LON), end)
        if s_seen >= end:
            return None                               # already past the Aegean: really going to Suez
    if s_now >= end:
        return None                                   # would have arrived by now
    seen, here = _at(pts, s_seen), _at(pts, s_now)
    track = [list(_at(pts, s_seen + (s_now - s_seen) * k / 20)) for k in range(21)]
    ahead = _at(pts, s_now + 30)
    route = next(r for r in R.ROUTES if r.id == rid)
    return {"lat": round(here[0], 3), "lon": round(here[1], 3), "heading": _bearing(here, ahead),
            "dest": "Europe" if med else route.dest_label,
            "route": "Mediterranean (via Gibraltar)" if med else route.label, "route_id": rid,
            "speed_kn": round(speed, 1), "hours_since": round(hours, 1),
            "uncertainty_nm": round(SPEED_ERR_KN * hours + deg * 60 / 4),
            "last_sighting": {"lat": round(seen[0], 3), "lon": round(seen[1], 3),
                              "at": last_v["exit"].isoformat(timespec="minutes")},
            "track": [[round(a, 3), round(b, 3)] for a, b in track],
            "squares_seen": len(hits)}


def predict(sightings: dict, now: datetime | None = None, exclude_mmsi: set | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    deg = int(sightings.get("tile_deg", 10))
    routes = {r.id: densify(r.waypoints) for r in R.ROUTES if r.id in ROUTE_PREF}
    rows_by: dict[str, list] = {}
    for r in sightings.get("rows", []):
        rows_by.setdefault(r.get("vesselId"), []).append(r)
    out = []
    for vid, rows in rows_by.items():
        info = sightings.get("vessels", {}).get(vid, {})
        mmsi = str(info.get("mmsi") or rows[0].get("mmsi") or "")
        if exclude_mmsi and mmsi and int(mmsi) in exclude_mmsi:
            continue                                   # our own AIS has a fresher position
        p = predict_one(rows, routes, deg, now)
        if p is None:
            continue
        p.update(mmsi=int(mmsi) if mmsi.isdigit() else None, name=info.get("name") or rows[0].get("shipName"),
                 imo=next((r.get("imo") for r in rows if r.get("imo")), None),
                 flag=next((r.get("flag") for r in rows if r.get("flag")), None),
                 length_m=info.get("length_m"), gt=info.get("gt"),
                 why_lng=info.get("why"), position="predicted", estimated=True,
                 source="Global Fishing Watch (satellite and shore AIS, ~4 days delayed); position now predicted")
        out.append(p)
    out.sort(key=lambda p: p["name"] or "")
    return out

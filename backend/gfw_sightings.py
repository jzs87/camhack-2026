"""Satellite sightings of LNG carriers from Global Fishing Watch (GFW), run on the Mac.

GFW publishes worldwide AIS presence (satellite and shore receivers) for all ship types, about 96 hours
behind real time. Free token for non-commercial use: https://globalfishingwatch.org/our-apis/tokens
Attribution required: "Data: Global Fishing Watch".

    python3 -m backend.gfw_sightings probe       # one-off: saves raw API answers so the parser can be checked
    python3 -m backend.gfw_sightings fetch       # the real run (written after the probe)

The token is read from GFW_TOKEN or asked for in the terminal. It is never written to disk.
Output goes to ~/Documents/CamHack 2026/gfw/ (override with --out).
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

API = "https://gateway.api.globalfishingwatch.org/v3"
PRESENCE = "public-global-presence:latest"
IDENTITY = "public-global-vessel-identity:latest"
DEFAULT_OUT = Path.home() / "Documents" / "CamHack 2026" / "gfw"
# LNG carriers we know (MMSI from AIS): used to test the API
PROBE_MMSI = ["241832000", "636023418", "538011693"]   # ASTERIX I, VENTURE GATOR, VENTURE IBERIA
ATLANTIC_TILE = [[-60, 30], [-50, 30], [-50, 40], [-60, 40], [-60, 30]]   # lon, lat: west of Bermuda-Azores track


def _ctx():
    for path in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt"):
        if os.path.exists(path):
            return ssl.create_default_context(cafile=path)
    return ssl.create_default_context()


class GFW:
    def __init__(self, token: str):
        self.token = token

    def call(self, path: str, params: list[tuple[str, str]] | None = None, body: dict | None = None,
             tries: int = 4) -> tuple[int, object]:
        url = f"{API}{path}" + ("?" + urllib.parse.urlencode(params) if params else "")
        data = json.dumps(body).encode() if body is not None else None
        for k in range(tries):
            req = urllib.request.Request(url, data=data, method="POST" if data else "GET", headers={
                "Authorization": f"Bearer {self.token}", "Content-Type": "application/json",
                "User-Agent": "camhack-lng-navigator"})
            try:
                with urllib.request.urlopen(req, timeout=120, context=_ctx()) as r:
                    raw = r.read()
                    try:
                        return r.status, json.loads(raw)
                    except ValueError:
                        return r.status, raw.decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                text = e.read().decode("utf-8", "replace")
                if e.code in (429, 502, 503, 524) and k < tries - 1:
                    time.sleep(3 * (k + 1))
                    continue
                return e.code, text
            except (urllib.error.URLError, TimeoutError) as e:
                if k < tries - 1:
                    time.sleep(3 * (k + 1))
                    continue
                return 0, str(e)
        return 0, "no answer"


def token() -> str:
    t = os.environ.get("GFW_TOKEN") or getpass.getpass("Global Fishing Watch API token (input hidden): ").strip()
    if not t:
        sys.exit("no token")
    return t


def save(out: Path, name: str, status: int, payload) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / name).write_text(json.dumps({"status": status, "body": payload}, indent=1, default=str)[:2_000_000])
    print(f"  {name}: HTTP {status}")


def probe(g: GFW, out: Path) -> None:
    """Try each call we need and save the raw answers (no token in them)."""
    end = datetime.now(timezone.utc).date() - timedelta(days=4)
    start = end - timedelta(days=3)
    dr = f"{start.isoformat()},{end.isoformat()}"
    print(f"Probing GFW, date range {dr}")
    # 1. identity: MMSI -> GFW vessel id, name, IMO, ship type
    vid = None
    for m in PROBE_MMSI:
        st, body = g.call("/vessels/search", [("query", m), ("datasets[0]", IDENTITY), ("limit", "5")])
        save(out, f"probe_search_{m}.json", st, body)
        if vid is None and isinstance(body, dict):
            try:
                vid = body["entries"][0]["selfReportedInfo"][0]["id"]
            except (KeyError, IndexError, TypeError):
                pass
    st, body = g.call("/vessels/search", [("query", "LNG"), ("datasets[0]", IDENTITY), ("limit", "50")])
    save(out, "probe_search_LNG.json", st, body)
    # 2. one vessel's hourly presence at high resolution = its track (filter by vessel id)
    world = {"type": "Polygon", "coordinates": [[[-180, -80], [180, -80], [180, 80], [-180, 80], [-180, -80]]]}
    if vid:
        for variant, extra in (("hourly_high", [("spatial-resolution", "HIGH")]),
                               ("hourly_high_alt", [("spatial-resolution", "high")])):
            st, body = g.call("/4wings/report", [
                ("datasets[0]", PRESENCE), ("format", "JSON"), ("temporal-resolution", "HOURLY"),
                ("spatial-aggregation", "false"), *extra, ("date-range", dr),
                ("filters[0]", f"vessel_id in ('{vid}')")], body={"geojson": world})
            save(out, f"probe_track_{variant}.json", st, body)
            if st == 200:
                break
    # 3. which vessels were in one Atlantic square (grouped by vessel)
    tile = {"type": "Polygon", "coordinates": [ATLANTIC_TILE]}
    st, body = g.call("/4wings/report", [
        ("datasets[0]", PRESENCE), ("format", "JSON"), ("temporal-resolution", "DAILY"),
        ("spatial-aggregation", "true"), ("group-by", "VESSEL_ID"), ("date-range", dr)], body={"geojson": tile})
    save(out, "probe_tile_vessels.json", st, body)
    print(f"Done. Files are in {out}. Tell Claude the probe finished.")


# ---------- fetch: which LNG carriers were where, along the US routes ----------

TILE_DEG = 10
ROUTE_IDS = ("usg_eu_atlantic", "usg_asia_panama", "usg_asia_cape", "usg_asia_suez")
# An LNG carrier, from GFW's identity data: a tanker 255-305 m long that can do 18+ knots
# (oil tankers that size, Suezmaxes, top out around 15-16 knots), or "LNG" in the name.
LNG_LEN_M = (255, 305)
LNG_MIN_MAX_SPEED_KN = 18.0
# LNG carriers are bulky for their length: ~90-120k GT at 275-300 m. Suezmax oil tankers of the same
# length are ~80-85k GT, so a GT figure below this rules a ship out (no figure: length and speed decide).
LNG_MIN_GT = 90000.0
MIN_MEAN_SPEED_KN = 11.0     # in the tile data: slower ships are waiting or are not laden LNG carriers


def wrap(lon: float) -> float:
    return (lon + 180) % 360 - 180


def route_tiles() -> list[tuple[int, int]]:
    """South-west corners (lat, lon) of the TILE_DEG squares the US routes pass through."""
    from engine import routes as R
    tiles = set()
    for r in R.ROUTES:
        if r.id not in ROUTE_IDS:
            continue
        wp = r.waypoints
        for (a, b), (c, d) in zip(wp, wp[1:]):
            n = max(2, int(max(abs(c - a), abs(d - b)) / 2) + 1)
            for k in range(n + 1):
                la, lo = a + (c - a) * k / n, wrap(b + (d - b) * k / n)
                tiles.add((int((la // TILE_DEG) * TILE_DEG), int((lo // TILE_DEG) * TILE_DEG)))
    return sorted(tiles)


def tile_geojson(la: int, lo: int) -> dict:
    a, b, c, d = lo, la, lo + TILE_DEG, la + TILE_DEG
    return {"type": "Polygon", "coordinates": [[[a, b], [c, b], [c, d], [a, d], [a, b]]]}


def rows_of(body) -> list[dict]:
    out = []
    for e in (body or {}).get("entries", []) if isinstance(body, dict) else []:
        for v in e.values():
            if isinstance(v, list):
                out.extend(x for x in v if isinstance(x, dict))
    return out


def is_lng(ident: dict, name: str, known: set[str]) -> tuple[bool, str]:
    if name and (name.upper() in known or "LNG" in name.upper().split()):
        return True, "name"
    c = (ident.get("combinedSourcesInfo") or [{}])[0]
    first = lambda k: (c.get(k) or [{}])[0].get("value")
    length, vmax, gt = first("bestLengthM"), first("maxSpeedKn"), first("bestTonnageGt")
    if gt and gt < LNG_MIN_GT:
        return False, ""
    if length and vmax and LNG_LEN_M[0] <= length <= LNG_LEN_M[1] and vmax >= LNG_MIN_MAX_SPEED_KN:
        return True, f"tanker {length:.0f} m, up to {vmax:.1f} kn"
    return False, ""


def fetch(g: GFW, out: Path, days: int) -> None:
    from backend.service import DATA
    known = set()
    names_file = DATA / "lng_carriers.txt"
    if names_file.exists():
        known = {l.split("#")[0].strip().upper() for l in names_file.read_text().splitlines()
                 if l.split("#")[0].strip()}
    end = datetime.now(timezone.utc).date() - timedelta(days=2)       # GFW stops ~96 h back; asking further is harmless
    start = end - timedelta(days=days)
    dr = f"{start.isoformat()},{end.isoformat()}"
    tiles = route_tiles()
    print(f"Fetching {len(tiles)} squares of {TILE_DEG} degrees along the US routes, {dr}. One at a time, so a few minutes.")
    seen: dict[str, dict] = {}
    raw = []
    out.mkdir(parents=True, exist_ok=True)
    tcache, icache = out / "cache_tiles.json", out / "cache_identity.json"
    if tcache.exists() and time.time() - tcache.stat().st_mtime < 6 * 3600:
        c = json.loads(tcache.read_text())
        raw, seen = c["rows"], c["seen"]
        print(f"Reusing the squares fetched {int((time.time() - tcache.stat().st_mtime) / 60)} min ago "
              f"(delete {tcache.name} to fetch them again).")
        tiles_todo = []
    else:
        tiles_todo = tiles
    for i, (la, lo) in enumerate(tiles_todo, 1):
        st, body = g.call("/4wings/report", [
            ("datasets[0]", PRESENCE), ("format", "JSON"), ("temporal-resolution", "ENTIRE"),
            ("spatial-aggregation", "true"), ("group-by", "VESSEL_ID"), ("date-range", dr)],
            body={"geojson": tile_geojson(la, lo)})
        if st != 200:   # ENTIRE not allowed? fall back to daily rows
            st, body = g.call("/4wings/report", [
                ("datasets[0]", PRESENCE), ("format", "JSON"), ("temporal-resolution", "DAILY"),
                ("spatial-aggregation", "true"), ("group-by", "VESSEL_ID"), ("date-range", dr)],
                body={"geojson": tile_geojson(la, lo)})
        rows = rows_of(body) if st == 200 else []
        tankers = [r for r in rows if (r.get("geartype") or "").upper() == "TANKER"
                   and (r.get("speed") or 0) >= MIN_MEAN_SPEED_KN]
        for r in tankers:
            raw.append({"tile": [la, lo], **{k: r.get(k) for k in (
                "vesselId", "mmsi", "imo", "shipName", "flag", "date", "entryTimestamp", "exitTimestamp",
                "hours", "speed")}})
            seen.setdefault(r.get("vesselId"), {"mmsi": r.get("mmsi"), "name": r.get("shipName")})
        print(f"  [{i}/{len(tiles)}] {la:+d},{lo:+d}: HTTP {st}, {len(rows)} ships, {len(tankers)} moving tankers")
    if tiles_todo:
        tcache.write_text(json.dumps({"rows": raw, "seen": seen}))
    print(f"{len(seen)} moving tankers in all. Checking which are LNG carriers...")
    ident_out = json.loads(icache.read_text()) if icache.exists() and time.time() - icache.stat().st_mtime < 24 * 3600 else {}
    if ident_out:
        print(f"  {len(ident_out)} already checked in an earlier run, skipping those.")
    for j, (vid, v) in enumerate(seen.items(), 1):
        if vid in ident_out:
            continue
        st, body = g.call("/vessels/search", [("query", str(v["mmsi"] or v["name"])), ("datasets[0]", IDENTITY),
                                               ("limit", "3")])
        ents = body.get("entries", []) if st == 200 and isinstance(body, dict) else []
        ident = next((e for e in ents if any(x.get("id") == vid for x in e.get("selfReportedInfo", []))),
                     ents[0] if ents else {})
        ok, why = is_lng(ident, v["name"] or "", known)
        c = (ident.get("combinedSourcesInfo") or [{}])[0]
        ident_out[vid] = {"lng": ok, "why": why, "name": v["name"], "mmsi": v["mmsi"],
                          "length_m": (c.get("bestLengthM") or [{}])[0].get("value"),
                          "max_speed_kn": (c.get("maxSpeedKn") or [{}])[0].get("value"),
                          "gt": (c.get("bestTonnageGt") or [{}])[0].get("value")}
        if j % 25 == 0:
            icache.write_text(json.dumps(ident_out))
            print(f"  checked {j}/{len(seen)}, LNG so far: {sum(x['lng'] for x in ident_out.values())}")
    lng = {k for k, v in ident_out.items() if v["lng"]}
    result = {"fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "date_range": dr,
              "tile_deg": TILE_DEG, "source": "Global Fishing Watch, public-global-presence (AIS from satellites and shore)",
              "vessels": {k: v for k, v in ident_out.items()},
              "rows": [r for r in raw if r["vesselId"] in lng]}
    out.mkdir(parents=True, exist_ok=True)
    (out / "sightings.json").write_text(json.dumps(result, indent=1))
    (out / "all_tankers.json").write_text(json.dumps({"rows": raw, "vessels": ident_out}, indent=1))
    print(f"Done: {len(lng)} LNG carriers found, saved to {out / 'sightings.json'}. Tell Claude it finished.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=["probe", "fetch"])
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--days", type=int, default=5, help="days of GFW data to read (fetch)")
    args = ap.parse_args()
    g = GFW(token())
    out = Path(args.out).expanduser()
    if args.stage == "probe":
        probe(g, out)
    else:
        fetch(g, out, args.days)


if __name__ == "__main__":
    main()

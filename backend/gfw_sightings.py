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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=["probe"])
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    g = GFW(token())
    if args.stage == "probe":
        probe(g, Path(args.out).expanduser())


if __name__ == "__main__":
    main()

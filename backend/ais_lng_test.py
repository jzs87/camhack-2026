#!/usr/bin/env python3
"""
ais_lng_test.py - CamHack 2026 feasibility test.

Question: can a free AIS feed (aisstream.io) show LNG carriers at the
US Gulf export terminals, with positions and declared destinations?

Setup:
    pip install websockets
    macOS/Linux:        export AISSTREAM_API_KEY="your-key"
    Windows PowerShell: $env:AISSTREAM_API_KEY="your-key"

Run:
    python ais_lng_test.py                # record until Ctrl+C
    python ais_lng_test.py --minutes 120  # record for 2 hours, then report
    python ais_lng_test.py --report       # summarise what has been recorded
    python -m backend.ais_lng_test --regions voyage --db ais_voyage.sqlite
    python -m backend.ais_lng_test --regions ocean --db ais_ocean.sqlite
    python -m backend.ais_lng_test --regions voyage,ocean,islands --db ais_voyage.sqlite   # one connection
                                          # second recorder: ships mid-voyage

Optional: put lng_carriers.txt next to this script, one ship name or MMSI
per line, to mark known LNG carriers.

Note: ship names, sizes and destinations are broadcast only every ~6 minutes,
so give it 10-15 minutes before judging.
"""
import argparse
import asyncio
import json
import math
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

URL = "wss://stream.aisstream.io/v0/stream"

# US Gulf coast, Corpus Christi (TX) to the Mississippi delta (LA).
# Format required by aisstream: [[lat1, lon1], [lat2, lon2]]
BOUNDING_BOX = [[27.0, -98.0], [30.5, -88.0]]

# Watched areas. us_gulf = US export cargoes (the core of the demo); the others are
# "chokepoint watch" areas: Qatari LNG through Hormuz, and ships transiting Panama.
REGIONS = {
    "us_gulf": BOUNDING_BOX,
    "hormuz": [[24.5, 50.5], [27.5, 57.5]],     # Ras Laffan to the Strait of Hormuz
    "panama": [[7.5, -81.0], [10.5, -78.5]],    # both canal approaches
    # Mid-voyage watch: coastal spots US cargoes pass on the way (free AIS is shore-based,
    # so open ocean is out of reach). Run these in a second recorder: --regions voyage
    "florida": [[23.0, -83.5], [26.5, -79.0]],      # Florida Straits: US Gulf -> Europe
    "yucatan": [[20.0, -87.5], [23.0, -84.5]],      # Yucatan Channel: US Gulf -> Panama
    "gibraltar": [[35.3, -7.0], [36.6, -5.0]],      # into the Med (Spain, Italy, Turkey)
    "channel": [[48.5, -6.0], [52.2, 4.3]],         # Western Approaches to Rotterdam / Gate
    "cape": [[-36.0, 16.5], [-33.5, 21.0]],         # Cape of Good Hope: Atlantic <-> Asia
    # Atlantic approaches to Europe (third recorder: --regions ocean)
    "biscay": [[43.3, -6.5], [48.5, -1.0]],         # Ushant, Montoir (France), Bilbao (Spain)
    "iberia": [[36.0, -10.5], [43.3, -8.0]],        # Portugal coast, Sines: to the Med and Suez
    "azores": [[36.5, -31.5], [40.0, -24.5]],       # mid-Atlantic islands, on the Med/Suez track
    # Atlantic islands near the routes out of the US Gulf (added to the Voyage recorder: --regions voyage,ocean,islands)
    "bermuda": [[31.0, -66.5], [33.5, -63.0]],      # US Gulf -> NW Europe, past Bermuda
    "antilles": [[14.0, -63.0], [19.0, -60.0]],     # Lesser Antilles: out of the Caribbean to the Cape or Brazil
    "madeira": [[32.0, -18.0], [33.5, -15.5]],      # on the way to Gibraltar
    "canaries": [[27.0, -19.0], [29.8, -13.0]],     # down the African coast to the Cape
    "cape_verde": [[14.5, -26.0], [17.5, -22.0]],   # Atlantic -> Cape of Good Hope
    # Asian LNG import hubs (fourth recorder: --regions asia). Context only: the API shows these
    # ships in grey as "origin unknown", because we can't tell whether a cargo loaded in the US.
    "singapore": [[0.9, 103.4], [1.6, 104.6]],      # Singapore Strait: Cape/Suez routes into Asia
    "tokyo_bay": [[34.9, 139.6], [35.7, 140.2]],    # Futtsu, Sodegaura, Negishi
    "osaka_bay": [[34.2, 134.6], [34.8, 135.5]],    # Senboku, Himeji
    "korea_south": [[34.6, 128.2], [35.3, 129.2]],  # Tongyeong, Busan
    "korea_west": [[36.7, 126.4], [37.6, 126.9]],   # Pyeongtaek, Incheon
    "taiwan": [[22.4, 119.8], [24.5, 120.8]],       # Yung-An (Kaohsiung), Taichung
    "shanghai": [[29.5, 121.5], [31.5, 122.6]],     # Yangshan, Zhoushan
}
REGION_GROUPS = {"voyage": ["florida", "yucatan", "gibraltar", "channel", "cape"],
                 "ocean": ["biscay", "iberia", "azores"],
                 "islands": ["bermuda", "antilles", "madeira", "canaries", "cape_verde"],
                 "asia": ["singapore", "tokyo_bay", "osaka_bay", "korea_south", "korea_west", "taiwan", "shanghai"],
                 "core": ["us_gulf", "hormuz", "panama"]}
MIN_POS_INTERVAL_S = 30        # busy areas: keep at most one position per ship every 30 s
SMALL_SHIP_M = 200             # don't store positions of ships known to be shorter than this


def region_of(lat, lon):
    for name, ((la1, lo1), (la2, lo2)) in REGIONS.items():
        if min(la1, la2) <= lat <= max(la1, la2) and min(lo1, lo2) <= lon <= max(lo1, lo2):
            return name
    return None

# Approximate LNG export terminal locations - check on a map and adjust.
TERMINALS = {
    "Sabine Pass LNG": (29.74, -93.87),
    "Golden Pass LNG": (29.76, -93.93),   # exporting since Apr 2026
    "Cameron LNG": (30.04, -93.33),
    "Calcasieu Pass LNG": (29.78, -93.34),
    "Freeport LNG": (28.94, -95.31),
    "Corpus Christi LNG": (27.89, -97.27),
    "Plaquemines LNG": (29.60, -89.90),
    "Ras Laffan LNG": (25.92, 51.58),     # Qatar
}
TERMINAL_RADIUS_KM = 6.0

HERE = Path(__file__).resolve().parent
DB_PATH = HERE / "ais_lng.sqlite"
NAMES_PATH = HERE / "lng_carriers.txt"


# ---------- storage ----------

def open_db(path=DB_PATH):
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS positions (
            mmsi INTEGER, ts TEXT, lat REAL, lon REAL,
            sog REAL, cog REAL, nav_status INTEGER, name TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_pos_mmsi ON positions(mmsi);
        CREATE TABLE IF NOT EXISTS static (
            mmsi INTEGER PRIMARY KEY, name TEXT, imo INTEGER, ship_type INTEGER,
            length REAL, beam REAL, draught REAL, destination TEXT, eta TEXT,
            updated TEXT
        );
        """
    )
    return db


def clean(s):
    if s is None:
        return None
    s = str(s).replace("@", " ").strip()
    return s or None


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


_last_pos = {}      # mmsi -> time of the last stored position (throttle)
_length = {}        # mmsi -> length from static data (skip small craft)


def handle_message(msg, db, throttle_s=None):
    """Store one aisstream message. Returns the message type it handled, or None.
    throttle_s: keep at most one position per ship per that many seconds, and skip ships
    known to be small (used by the live stream; tests store everything)."""
    mtype = msg.get("MessageType")
    meta = msg.get("MetaData") or {}
    body = (msg.get("Message") or {}).get(mtype) or {}
    mmsi = meta.get("MMSI") or body.get("UserID")
    if not mmsi:
        return None
    ts = clean(meta.get("time_utc")) or now_iso()

    if mtype == "PositionReport":
        lat = body.get("Latitude", meta.get("latitude"))
        lon = body.get("Longitude", meta.get("longitude"))
        if lat is None or lon is None or abs(lat) > 90 or abs(lon) > 180:
            return None
        if throttle_s:
            if (_length.get(mmsi) or 999) < SMALL_SHIP_M:
                return None
            now = time.time()
            if now - _last_pos.get(mmsi, 0) < throttle_s:
                return None
            _last_pos[mmsi] = now
        db.execute(
            "INSERT INTO positions VALUES (?,?,?,?,?,?,?,?)",
            (mmsi, ts, lat, lon, body.get("Sog"), body.get("Cog"),
             body.get("NavigationalStatus"), clean(meta.get("ShipName"))),
        )
        return mtype

    if mtype == "ShipStaticData":
        dim = body.get("Dimension") or {}
        length = (dim.get("A") or 0) + (dim.get("B") or 0) or None
        if length:
            _length[mmsi] = length
        beam = (dim.get("C") or 0) + (dim.get("D") or 0) or None
        eta = body.get("Eta") or {}
        eta_s = None
        if eta.get("Month"):
            eta_s = "{:02d}-{:02d} {:02d}:{:02d}".format(
                eta.get("Month", 0), eta.get("Day", 0),
                eta.get("Hour", 0), eta.get("Minute", 0))
        db.execute(
            "INSERT OR REPLACE INTO static VALUES (?,?,?,?,?,?,?,?,?,?)",
            (mmsi, clean(body.get("Name")) or clean(meta.get("ShipName")),
             body.get("ImoNumber"), body.get("Type"), length, beam,
             body.get("MaximumStaticDraught"), clean(body.get("Destination")),
             eta_s, ts),
        )
        return mtype
    return None


# ---------- classification ----------

def haversine_km(a, b):
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 6371 * 2 * math.asin(math.sqrt(h))


def nearest_terminal(lat, lon):
    best = min(TERMINALS.items(), key=lambda kv: haversine_km((lat, lon), kv[1]))
    return best[0], haversine_km((lat, lon), best[1])


def load_names(path=NAMES_PATH):
    if not path.exists():
        return set()
    out = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip().upper()
        if line:
            out.add(line)
    return out


# A US LNG export port in a ship's AIS destination (LOCODEs and plain names).
US_LNG_PORT_WORDS = ("USSAB", "USNSS", "USLCH", "USCRP", "USFPO", "USPTA", "SABINE", "GOLDEN PASS",
                     "CAMERON", "CALCASIEU", "HACKBERRY", "LAKE CHARLES", "FREEPORT", "QUINTANA",
                     "CORPUS", "PLAQUEMINES", "RAS LAFFAN", "QARLF")


def heading_to_import_region(dest):
    """'Europe' / 'Asia' / 'Egypt' / 'South Asia' if the destination is an LNG import market, else None (needs the repo)."""
    try:
        from backend.destinations import guess_dest
    except ImportError:
        try:
            from destinations import guess_dest
        except ImportError:
            return None
    region = guess_dest(dest)
    return region if region in ("Europe", "Asia", "Egypt", "South Asia") else None


def heading_to_lng_port(dest):
    d = (dest or "").upper().replace(" ", "")
    return any(w.replace(" ", "") in d for w in US_LNG_PORT_WORDS)


SUEZMAX_LENGTH_M = (270, 278)   # standard Suezmax crude tanker: 274-277 m long ...
SUEZMAX_MIN_BEAM_M = 47         # ... and 48-50 m wide


def suezmax_size(length, beam):
    return bool(length and beam and SUEZMAX_LENGTH_M[0] <= length <= SUEZMAX_LENGTH_M[1]
                and beam >= SUEZMAX_MIN_BEAM_M)


def classify(row, names):
    """row: dict with static + last position fields. Returns (label, reasons).

    LIKELY needs positive evidence: on the names list, or moored at an LNG terminal
    AND known to be a ship of LNG-carrier length, or LNG-carrier shaped AND declaring
    an LNG export port as its destination (arriving to load). Ships that haven't sent their size
    yet (tugs, pilot boats, launches) never count. POSSIBLE = right size and shape
    for an LNG carrier, wherever it is.
    """
    reasons = []
    name = (row.get("name") or "").upper()
    on_list = name in names or str(row.get("mmsi")) in names
    if on_list:
        reasons.append("on your LNG list")
    t, L, B, d = (row.get("ship_type"), row.get("length"),
                  row.get("beam"), row.get("draught"))
    # AIS type 0 means "not available": some transponders send it after a reset, so treat it as unknown
    unknown_type = t is None or t == 0
    tanker_or_unknown_type = unknown_type or 80 <= t <= 89
    big = L is not None and L >= 250 and tanker_or_unknown_type
    # A Suezmax crude tanker (about 274 x 48 m) is LNG-carrier sized. Found on 29 Nov: NORDIC FREEDOM,
    # MINERVA SYMPHONY and ZENITH SPIRIT (all crude) counted as LNG at Singapore. Modern LNG carriers
    # are longer and narrower (FLEX AURORA 297 x 46, HARMONIC BREEZE 295 x 46). Only the names list
    # can override this.
    suezmax = suezmax_size(L, B)
    if suezmax:
        reasons.append("Suezmax crude-tanker size ({:.0f}x{:.0f} m): not counted as LNG".format(L, B))
    moored = row.get("sog") is not None and row["sog"] < 1.0
    at_terminal = row.get("term_km") is not None and row["term_km"] <= TERMINAL_RADIUS_KM
    if at_terminal and big and moored and not suezmax:
        reasons.append("moored at {} ({:.1f} km)".format(row["terminal"], row["term_km"]))
    lng_shape = (tanker_or_unknown_type and L and 270 <= L <= 350 and B and 40 <= B <= 56
                 and (d is None or d <= 13) and not suezmax)
    if lng_shape:
        reasons.append("tanker with LNG-carrier size ({:.0f}x{:.0f} m)".format(L, B))
    arriving = bool(lng_shape) and heading_to_lng_port(row.get("destination"))
    if arriving:
        reasons.append("LNG-carrier size, heading to an LNG port ({})".format(row.get("destination")))
    delivering = bool(lng_shape) and heading_to_import_region(row.get("destination"))
    if delivering:
        reasons.append("LNG-carrier size, heading to {} ({})".format(delivering, row.get("destination")))
    if on_list or (at_terminal and big and moored and not suezmax) or arriving or delivering:
        return "LIKELY", reasons
    if reasons and not suezmax:      # a Suezmax isn't even a possible LNG carrier (reason kept for diagnose)
        return "POSSIBLE", reasons
    return None, reasons


def is_vague_destination(dest):
    if not dest:
        return True
    d = dest.upper()
    return any(k in d for k in ("ORDER", "TBA", "TBN", "UNKNOWN", "OPL"))


def summarise(db, names):
    rows = {}
    for mmsi, name, imo, t, L, B, d, dest, eta, upd in db.execute("SELECT * FROM static"):
        rows[mmsi] = dict(mmsi=mmsi, name=name, imo=imo, ship_type=t, length=L, beam=B,
                          draught=d, destination=dest, eta=eta, n_pos=0)
    for mmsi, n, ts, lat, lon, sog, pname in db.execute(
        """SELECT p.mmsi, c.n, p.ts, p.lat, p.lon, p.sog, p.name FROM positions p
           JOIN (SELECT mmsi, COUNT(*) n, MAX(rowid) r FROM positions GROUP BY mmsi) c
           ON p.rowid = c.r"""):
        r = rows.setdefault(mmsi, dict(mmsi=mmsi, name=pname))
        term, km = nearest_terminal(lat, lon)
        r.update(region=region_of(lat, lon))
        r.update(n_pos=n, last_ts=ts, lat=lat, lon=lon, sog=sog,
                 terminal=term, term_km=km)
        if not r.get("name"):
            r["name"] = pname
    out = []
    for r in rows.values():
        label, reasons = classify(r, names)
        r["label"], r["reasons"] = label, reasons
        out.append(r)
    return out


def print_report(db, names):
    rows = summarise(db, names)
    n_pos = db.execute("SELECT COUNT(*) FROM positions").fetchone()[0]
    tankers = [r for r in rows if r.get("ship_type") and 80 <= r["ship_type"] <= 89]
    lng = [r for r in rows if r["label"]]
    lng.sort(key=lambda r: (r["label"] != "LIKELY", r.get("name") or ""))

    print("\n=== AIS LNG feasibility report ({}) ===".format(now_iso()))
    print("Ships seen: {}   position reports: {}   tankers: {}   LNG candidates: {}"
          .format(len(rows), n_pos, len(tankers), len(lng)))
    by_region = {}
    for r in lng:
        by_region[r.get("region") or "?"] = by_region.get(r.get("region") or "?", 0) + 1
    if by_region:
        print("LNG candidates by area: " + ", ".join(f"{k} {v}" for k, v in sorted(by_region.items())))
    if not lng:
        print("No LNG candidates yet. Give it 15+ minutes (static data is sent every ~6 min).")
    for r in lng:
        print("\n[{}] {}  (MMSI {}, {})".format(r["label"], r.get("name") or "?", r["mmsi"],
                                              r.get("region") or "?"))
        print("   destination: {}{}   ETA: {}".format(
            r.get("destination") or "-",
            "  <- undecided/vague" if is_vague_destination(r.get("destination")) else "",
            r.get("eta") or "-"))
        if r.get("lat") is not None:
            print("   last seen {} at {:.3f}, {:.3f}, speed {} kn, {} position reports".format(
                r.get("last_ts"), r["lat"], r["lon"], r.get("sog"), r.get("n_pos")))
        print("   why: " + "; ".join(r["reasons"]))

    likely = [r for r in lng if r["label"] == "LIKELY"]
    moving = [r for r in lng if (r.get("n_pos") or 0) >= 3]
    with_dest = [r for r in lng if r.get("destination")]
    vague = [r for r in lng if is_vague_destination(r.get("destination"))]
    print("\n--- Verdict ---")
    print("Likely LNG carriers: {}   with 3+ position updates: {}   "
          "with a destination: {}   vague/undecided: {}"
          .format(len(likely), len(moving), len(with_dest), len(vague)))
    ok = len(likely) >= 3 and len(moving) >= 3 and len(with_dest) >= 1
    print("PASS: the feed is good enough for the demo." if ok else
          "NOT YET: keep recording, add names to lng_carriers.txt, or check terminal coordinates.")


# ---------- streaming ----------

def _ssl_context():
    """certifi if installed, else the macOS / Linux system bundle (python.org builds ship none)."""
    import ssl
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        pass
    for path in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt"):
        if os.path.exists(path):
            return ssl.create_default_context(cafile=path)
    return ssl.create_default_context()


async def stream(api_key, minutes, db, names, regions=None):
    import websockets  # pip install websockets

    sub = {
        "APIKey": api_key,
        "BoundingBoxes": [REGIONS[r] for r in (regions or REGIONS)],
        "FilterMessageTypes": ["PositionReport", "ShipStaticData"],
    }
    deadline = time.time() + minutes * 60 if minutes else None
    counts = {"PositionReport": 0, "ShipStaticData": 0}
    last_print = time.time()
    backoff = 2

    while deadline is None or time.time() < deadline:
        try:
            async with websockets.connect(URL, ping_interval=20, ping_timeout=20,
                                          ssl=_ssl_context()) as ws:
                await ws.send(json.dumps(sub))  # must be sent within 3 s of connecting
                print("Connected. Recording... (Ctrl+C to stop)")
                backoff = 2
                async for raw in ws:
                    msg = json.loads(raw)
                    if "error" in msg or "Error" in msg:
                        print("Server error:", msg)
                        print("Check that your API key is correct.")
                        return
                    t = handle_message(msg, db, throttle_s=MIN_POS_INTERVAL_S)
                    if t:
                        counts[t] += 1
                    if time.time() - last_print >= 60:
                        db.commit()
                        rows = summarise(db, names)
                        n_lng = sum(1 for r in rows if r["label"])
                        print("[{}] positions {}  static {}  ships {}  LNG candidates {}".format(
                            datetime.now().strftime("%H:%M"), counts["PositionReport"],
                            counts["ShipStaticData"], len(rows), n_lng))
                        last_print = time.time()
                    if deadline and time.time() >= deadline:
                        break
        except (OSError, asyncio.TimeoutError, Exception) as e:  # reconnect on drops
            if isinstance(e, KeyboardInterrupt):
                raise
            print("Connection dropped ({}: {}). Reconnecting in {} s...".format(
                type(e).__name__, str(e)[:120], backoff))
            db.commit()
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 60)
    db.commit()


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--report", action="store_true", help="summarise recorded data and exit")
    ap.add_argument("--minutes", type=float, default=None, help="stop after N minutes")
    ap.add_argument("--regions", default="core",
                    help="comma-separated areas or groups to watch: " + ", ".join(REGIONS)
                         + "; groups: core (us_gulf, hormuz, panama), voyage (mid-voyage spots), ocean (Atlantic approaches to Europe)")
    ap.add_argument("--db", default=str(DB_PATH),
                    help="SQLite file to write (run a second recorder into its own file)")
    args = ap.parse_args()

    db = open_db(args.db)
    names = load_names()
    if names:
        print("Loaded {} names from {}".format(len(names), NAMES_PATH.name))

    if args.report:
        print_report(db, names)
        return

    key = os.environ.get("AISSTREAM_API_KEY") or input("aisstream API key: ").strip()
    if not key:
        sys.exit("No API key given.")
    try:
        regions = [x for r in args.regions.split(",") if r.strip()
                   for x in REGION_GROUPS.get(r.strip(), [r.strip()])]
        unknown = [r for r in regions if r not in REGIONS]
        if unknown:
            sys.exit("Unknown region(s): {}. Choose from: {}".format(", ".join(unknown), ", ".join(REGIONS)))
        print("Watching: " + ", ".join(regions))
        asyncio.run(stream(key, args.minutes, db, names, regions))
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        db.commit()
        print_report(db, names)
        db.close()


if __name__ == "__main__":
    main()

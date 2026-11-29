"""Backend logic, framework-free: every API endpoint is one method returning plain dicts.

backend/app.py (FastAPI) and backend/devserver.py (standard library only) both
just call these methods, so the contract lives in one place.

Data it reads (all optional except the market snapshot):
  AIS_DB                      recorder SQLite (default: backend/ais_lng.sqlite)
  data/market_data_*.json     today's prices (newest file wins)
  data/forward_curves.json    futures curves (see the build plan, "Data files")
  data/route_status.csv       route states by date (history mode)
  data/freight_points.csv     reported charter rates (freight factor)
  data/prices_monthly.csv     monthly price history (decision-lag factor)
  data/events/<id>.json       history events, served as-is
"""
from __future__ import annotations

import copy
import csv
import json
import math
import os
import sqlite3
import statistics
import threading
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from engine.predict import predict
from engine.shipinfo import load_tonnage, ship_info
from engine import cargo as CG
from engine import routes as R
from engine.deadreckon import estimate
from engine.diversion import at_sea, diversion
from engine.events import build_event
from engine.uncertainty import value_of_waiting
from engine.netback import Params, best, best_by_dest, evaluate, out_of_sync, recommendations
from engine.prices import MonthlyPrices, SnapshotPrices, month_key, ttf_eur_mwh_to_usd_mmbtu

from . import ais_lng_test as rec
from .live_prices import LivePrices
from .replay import SHOCK_HUBS, ReplaySource, apply_shocks, build_replay
from .destinations import guess_dest, guess_from_course, is_undecided

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TRAIL_POINTS = 20
ORIGIN = "us_gulf"   # every ship we track is loading at a US Gulf terminal
# Live toggle defaults when data/route_status.csv has nothing for today (checked 28 Nov 2026).
# Suez: LNG carriers still mostly avoid the Red Sea; a Qatari cargo via Suez in Oct was "a rare
#   shipment" (oilprice.com, 19 Oct 2026), war-risk cover 1-2% (forwardernews.com, 19 Oct 2026).
# Hormuz: LNG flows still over 75% below pre-war levels (oilprice.com, 19 Oct 2026).
LIVE_DEFAULT_STATES = {"panama": "restricted", "suez": "restricted", "hormuz": "restricted"}
LIVE_DEFAULT_SOURCES = [
    "https://www.hellenicshippingnews.com/sk-gas-pays-record-panama-canal-transit-fee/",
    "https://pgjonline.com/news/2026/march/panama-canal-at-capacity-as-iran-war-drives-surge-in-lng-traffic",
    "https://oilprice.com/Latest-Energy-News/World-News/Qatari-LNG-Cargo-Heads-Through-Red-Sea-to-Europe-in-Rare-Suez-Run.html",
    "https://www.forwardernews.com/news/2026-10-18-red-sea-houthis-and-egypt-s-saudi-vote",
]
# Second recorder's areas (backend/ais_lng_test.py REGION_GROUPS["voyage"]). A laden LNG ship in
# one of them with no useful AIS destination is heading this way:
VOYAGE_REGIONS = ("florida", "yucatan", "gibraltar", "channel", "cape", "biscay", "iberia", "azores",
                  "bermuda", "antilles", "madeira", "canaries", "cape_verde")
# iberia/azores sit on both the Med (Europe) and Suez (Asia) tracks: only the AIS destination decides.
REGION_HEADING = {"florida": "Europe", "yucatan": "Asia", "gibraltar": "Europe", "channel": "Europe",
                  "biscay": "Europe", "bermuda": "Europe", "madeira": "Europe"}
LADEN_DRAUGHT_M = 10.5
# Asian import hubs (recorder --regions asia): shown for context only, never judged, because we
# can't tell whether a ship there loaded in the US (it could be Qatari, Australian, ...).
ASIA_REGIONS = tuple(rec.REGION_GROUPS.get("asia", ()))
DECISION_LAG_DAYS = 45           # cargoes are usually sold 1-3 months before loading
DECISION_LAG_CHECKS = (30, 60)   # also reported in the signal, so the card shows the range


def load_prices(data_dir: Path = DATA) -> SnapshotPrices:
    snaps = sorted(data_dir.glob("market_data_*.json"))
    if not snaps:
        raise FileNotFoundError(f"no market_data_*.json in {data_dir}")
    prices = SnapshotPrices.from_market_json(snaps[-1])
    fc = data_dir / "forward_curves.json"
    if fc.exists():
        d = json.loads(fc.read_text(encoding="utf-8"))
        fx = d.get("eurusd", 1.0)
        if "hh_usd" in d:
            prices.curves["hh"] = {k: float(v) for k, v in d["hh_usd"].items()}
        if "ttf_eur_mwh" in d:
            prices.curves["ttf"] = {k: ttf_eur_mwh_to_usd_mmbtu(float(v), fx)
                                    for k, v in d["ttf_eur_mwh"].items()}
        if "jkm_usd" in d:
            prices.curves["jkm"] = {k: float(v) for k, v in d["jkm_usd"].items()}
            if d.get("jkm_estimate", True):
                prices.estimated_hubs.add("jkm")
    return prices


def snapshot_eurusd(data_dir: Path = DATA) -> float:
    snaps = sorted(data_dir.glob("market_data_*.json"))
    return float(json.loads(snaps[-1].read_text(encoding="utf-8"))["fx"]["EURUSD"])


def load_freight_median(path: Path, today: date, days: int = 90) -> float | None:
    """Median Atlantic charter rate over the last `days` days, if we have any points."""
    if not path.exists():
        return None
    with path.open(newline="", encoding="utf-8") as f:
        vals = [float(r["usd_per_day"]) for r in csv.DictReader(f)
                if r.get("basin", "atlantic") == "atlantic"
                and today - timedelta(days=days) <= date.fromisoformat(r["date"]) <= today]
    return statistics.median(vals) if vals else None


# What a charterer of each kind usually does with the cargo (data/ship_contracts.csv, kind column).
CHARTER_KIND = {
    "buyer": "The charterer picks the port, often to supply its own buyers, whatever prices say",
    "seller": "The US exporter picks the port itself, for its own customers and contracts",
    "trader": "A trading house can send the cargo wherever pays most, so it usually follows prices",
}


def load_contracts(path: Path) -> dict:
    """Sourced charters, keyed by MMSI and by name."""
    out = {}
    if not Path(path).exists():
        return out
    for row in csv.DictReader(Path(path).open(encoding="utf-8")):
        c = {"charterer": row["charterer"], "about": row["about"], "source": row["source_url"],
             "kind": (row.get("kind") or "buyer").strip()}
        out[row["mmsi"].strip()] = c
        out[row["name"].strip().upper()] = c
    return out


class Service:
    def __init__(self, db_path: Path, data_dir: Path = DATA, today: date | None = None,
                 params: Params | None = None, live: LivePrices | bool = False,
                 replay_source: "ReplaySource | None" = None, pricing: str = "standard"):
        self.db_path = Path(db_path)
        self.extra_dbs: list[Path] = []      # second recorder (mid-voyage areas), see from_env
        self.gfw_dir: Path | None = None     # satellite sightings (backend/gfw_sightings.py), see from_env
        self.data_dir = Path(data_dir)
        self._today = today
        self._now: datetime | None = None      # tests pin the clock
        self._tl = threading.local()           # per-request override: one ship's cargo size
        self.params = params or Params()
        self.base_prices = load_prices(self.data_dir)
        # Advanced pricing (PRICING=advanced; off by default so demo numbers don't move): blend futures
        # months by arrival day, run history on futures known at loading (no hindsight), and add a
        # Monte Carlo "value of waiting" to /api/recommendations.
        self.pricing = "advanced" if pricing == "advanced" else "standard"
        self.base_prices.blend = self.advanced
        # Near-live prices: a LivePrices object (tests pass one with a fake fetcher), True to
        # start the background refresher, or False to stay on the snapshot.
        if live is True:
            live = LivePrices(self.base_prices, snapshot_eurusd(self.data_dir))
            live.start()
        self.live = live or None
        self.shocks: dict[str, float] = {}           # "what if" percent changes by hub
        self.replay_source = replay_source or ReplaySource()
        self.lng_names = rec.load_names(self.data_dir / "lng_carriers.txt") | rec.load_names()
        self.contracts = load_contracts(self.data_dir / "ship_contracts.csv")
        self.tonnage = load_tonnage(self.data_dir / "ship_tonnage.csv")
        status = R.load_status_table(self.data_dir / "route_status.csv")
        self.route_states = R.states_on(self.today, status, base=LIVE_DEFAULT_STATES)
        self.default_route_states = dict(self.route_states)   # today's states, for {"reset": true}
        mp = self.data_dir / "prices_monthly.csv"
        self.monthly_prices = MonthlyPrices.from_csv(mp) if mp.exists() else None

    @classmethod
    def from_env(cls) -> "Service":
        db = os.environ.get("AIS_DB", str(ROOT / "backend" / "ais_lng.sqlite"))
        svc = cls(Path(db), live=os.environ.get("LIVE_PRICES", "1") != "0",
                  pricing=os.environ.get("PRICING", "advanced").strip().lower())   # PRICING=standard turns it off
        # One or more extra recorders, separated by ":" (e.g. voyage and ocean databases)
        extra = os.environ.get("AIS_DB_EXTRA", "")
        svc.extra_dbs = [Path(x) for x in extra.split(os.pathsep) if x]
        svc.gfw_dir = Path(os.environ.get("GFW_DIR") or Path.home() / "Documents" / "CamHack 2026" / "gfw")
        return svc

    @property
    def advanced(self) -> bool:
        return self.pricing == "advanced"

    @property
    def market_prices(self):
        """Live prices if we have them, else the snapshot (before any "what if" shocks)."""
        return self.live.snapshot()[0] if self.live else self.base_prices

    @property
    def prices(self):
        """What the model uses: market prices with the "what if" shocks applied."""
        return apply_shocks(self.market_prices, self.shocks)

    # ---------- /api/prices ----------

    def price_status(self) -> dict:
        status = (self.live.snapshot()[1] if self.live
                  else LivePrices(self.base_prices, snapshot_eurusd(self.data_dir)).status)
        status = copy.deepcopy(status)
        used = self.prices
        for hub, h in status["hubs"].items():
            h["shock_pct"] = self.shocks.get(hub, 0.0)
            h["usd_used"] = round(used.spot_usd[hub], 3)
        # Tender markets (Egypt, South Asia): no public live quote, so derived from live TTF / JKM plus a
        # fixed spread from recent public tenders (engine/prices.py DERIVED_HUBS). Shown as estimates.
        if R.EXTRA_DESTINATIONS:
            from engine.prices import DERIVED_HUBS
            for hub, (base, spread, note, sources) in DERIVED_HUBS.items():
                b = status["hubs"].get(base)
                if not b or b.get("usd") is None:
                    continue
                status["hubs"][hub] = {"usd": round(b["usd"] + spread, 3), "source": b.get("source"),
                                       "quoted_at": b.get("quoted_at"), "symbol": None,
                                       "source_url": sources[0] if sources else None, "estimate": True,
                                       "derived_from": base, "spread": spread, "note": note,
                                       "shock_pct": b.get("shock_pct", 0.0),
                                       "usd_used": round(b["usd_used"] + spread, 3) if b.get("usd_used") is not None else None}
        status["what_if"] = any(self.shocks.values())
        status["pricing"] = self.pricing
        # a chokepoint changed by a what-if (or by hand): lets a reloaded page offer Reset
        status["routes_what_if"] = self.route_states != self.default_route_states
        return status

    def set_shocks(self, changes: dict) -> dict:
        """POST /api/prices: {"ttf": 20, "jkm": -10} = percent changes; 0 clears one, {"reset": true} all."""
        changes = dict(changes or {})
        new = {} if changes.pop("reset", False) else dict(self.shocks)
        for hub, v in changes.items():
            if hub not in SHOCK_HUBS:
                raise ValueError(f"unknown hub {hub!r}; use one of {SHOCK_HUBS}")
            try:
                v = float(v)
            except (TypeError, ValueError):
                raise ValueError(f"{hub} shock must be a number (percent)")
            if not -90 <= v <= 500:
                raise ValueError(f"{hub} shock must be between -90 and 500 percent")
            new[hub] = v
        self.shocks = {h: v for h, v in new.items() if v}
        return self.price_status()

    # ---------- /api/replay ----------

    def replay(self) -> dict:
        return build_replay(self.replay_source.history(), ORIGIN, self.route_states, self.params,
                            self.shocks, live_prices=self.prices if self.live else None)

    @property
    def today(self) -> date:
        return self._today or datetime.now(timezone.utc).date()

    # ---------- model ----------

    # ---------- per-ship cargo size ----------
    @property
    def params(self) -> Params:
        return getattr(self._tl, "params", None) or self._params

    @params.setter
    def params(self, value: Params) -> None:
        self._params = value

    def contract(self, r: dict | None) -> dict | None:
        """Who charters this ship, when a public source says so (data/ship_contracts.csv)."""
        if not r:
            return None
        return self.contracts.get(str(r.get("mmsi"))) or self.contracts.get((r.get("name") or "").upper())

    def cargo(self, r: dict | None) -> dict:
        """This ship's estimated cargo from its AIS size, or the standard cargo when unknown."""
        std = self._params.cargo_mmbtu
        c = CG.capacity(r.get("length"), r.get("beam")) if r else None
        if c is None:
            return {"mmbtu": std, "m3": CG.REFERENCE_M3, "class": None, "estimated": False,
                    "note": "Standard cargo: this ship's size isn't known"}
        return {"mmbtu": CG.cargo_mmbtu(r.get("length"), r.get("beam"), std), "m3": c["m3"],
                "class": c["class"], "estimated": True,
                "length_m": r.get("length"), "beam_m": r.get("beam"),
                "note": f"Estimated from ship size ({r.get('length'):.0f} m long): {c['class']}"}

    @contextmanager
    def _for_ship(self, r: dict | None):
        """Price everything inside on this ship's own cargo size (thread-safe)."""
        self._tl.params = self._params.with_(cargo_mmbtu=self.cargo(r)["mmbtu"])
        try:
            yield
        finally:
            self._tl.params = None

    def _options(self, states=None, params=None, prices=None):
        return evaluate(ORIGIN, self.today, states or self.route_states,
                        prices or self.prices, params or self.params)

    def best_dest(self) -> str | None:
        b = best(self._options())
        return b.dest if b else None

    # ---------- /api/ships ----------

    def _db(self):
        if not self.db_path.exists():
            return None
        con = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        return con

    def _ship_rows(self) -> list[dict]:
        """Every ship the model prices: our own AIS, plus LNG carriers seen by satellite at sea."""
        ais = self._ais_rows()
        return ais + self._sat_rows({r["mmsi"] for r in ais})

    def _sat_rows(self, known: set) -> list[dict]:
        """Satellite-sighted LNG carriers (GFW, ~4 days old) at their predicted position now, shaped like
        AIS rows so they're priced the same way: destination from the route they're on, cargo from
        their length, diversion from the predicted position."""
        out = []
        for p in self._predicted(known):
            if not p.get("mmsi"):
                continue
            ls = p["last_sighting"]
            out.append({"mmsi": p["mmsi"], "name": p.get("name"), "lat": p["lat"], "lon": p["lon"],
                        "cog": p["heading"], "sog": p["speed_kn"], "destination": None, "label": "LIKELY",
                        # GFW's length is a model estimate (new 174k m3 ships come out at 270 m), so the
                        # cargo is the standard one; the length still shows on the card
                        "length": None, "gfw_length": p.get("length_m"), "beam": None, "draught": None,
                        "imo": p.get("imo"), "flag": p.get("flag"),
                        "last_ts": ls["at"], "trail": [], "region": "satellite",
                        "position": "predicted", "last_seen": ls, "est_track": p["track"],
                        "est_hours": p["hours_since"], "sat_dest": p["dest"],
                        "sat": {k: p.get(k) for k in ("route", "route_id", "speed_kn", "hours_since",
                                                      "uncertainty_nm", "squares_seen", "why_lng", "source")}})
        return out

    def _ais_rows(self) -> list[dict]:
        """Ships from the main recorder plus any extra recorders (AIS_DB_EXTRA); latest report wins."""
        merged: dict[int, dict] = {}
        for path in [self.db_path, *self.extra_dbs]:
            for r in self._ship_rows_from(path):
                old = merged.get(r["mmsi"])
                if old is None:
                    merged[r["mmsi"]] = r
                    continue
                first, last = sorted((old, r), key=lambda x: x.get("last_ts") or "")
                last["trail"] = (first.get("trail") or []) + (last.get("trail") or [])
                for k, v in first.items():          # keep static data (destination, size) if missing
                    if last.get(k) is None:
                        last[k] = v
                merged[r["mmsi"]] = last
        rows = list(merged.values())
        for r in rows:
            self._estimate_position(r)
        return rows

    def now(self) -> datetime:
        return self._now or datetime.now(timezone.utc)

    def _estimate_position(self, r: dict) -> None:
        """Out of AIS range and under way: move the ship along its route (dead reckoning).
        Keeps the last real report in last_seen; lat/lon become the estimate."""
        r["position"], r["last_seen"], r["est_track"] = "reported", None, None
        try:
            seen = datetime.fromisoformat((r.get("last_ts") or "")[:19].replace(" ", "T")).replace(tzinfo=timezone.utc)
        except ValueError:
            return
        if r.get("region") == "hormuz" or r.get("region") in ASIA_REGIONS \
                or not at_sea(ORIGIN, (r.get("lat"), r.get("lon"))):
            return
        hours = (self.now() - seen).total_seconds() / 3600
        est = estimate(ORIGIN, (r["lat"], r["lon"]), r.get("sog"), hours, self._guess(r), self.route_states)
        if est is None:
            return
        r["last_seen"] = {"lat": r["lat"], "lon": r["lon"], "at": r.get("last_ts")}
        r["lat"], r["lon"] = est["lat"], est["lon"]
        r["position"] = "estimated"
        r["est_track"] = est["track"]
        r["est_hours"] = est["hours"]
        if est.get("heading") is not None:      # face along the estimated track, not the old course
            r["cog"] = est["heading"]

    def _ship_rows_from(self, path: Path) -> list[dict]:
        if not Path(path).exists():
            return []
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        try:
            rows = rec.summarise(con, self.lng_names)
            out = []
            for r in rows:
                if not r.get("label") or r.get("lat") is None:
                    continue
                trail = con.execute(
                    "SELECT lat, lon, cog FROM positions WHERE mmsi=? ORDER BY rowid DESC LIMIT ?",
                    (r["mmsi"], TRAIL_POINTS)).fetchall()
                r["trail"] = [[t["lat"], t["lon"]] for t in reversed(trail)]
                r["cog"] = trail[0]["cog"] if trail else None
                out.append(r)
            return out
        finally:
            con.close()

    def _guess(self, r: dict) -> str | None:
        if r.get("sat_dest"):
            return r["sat_dest"]     # seen by satellite: the US route it is on says where it's going
        if rec.heading_to_lng_port(r.get("destination")):
            return None      # going (back) to a US or Qatari export terminal to load: no cargo yet
        return guess_dest(r.get("destination")) or guess_from_course(
            r.get("lat"), r.get("lon"), r.get("cog"), r.get("sog")) or REGION_HEADING.get(r.get("region"))

    @staticmethod
    def _in_model(r: dict) -> bool:
        """Priced by the model: not a Qatari cargo at Hormuz, and not a ship sailing home empty
        (mid-voyage areas only: a laden LNG carrier sits about 11-12 m deep, empty about 9-10 m)."""
        region = r.get("region")
        if region == "hormuz" or region in ASIA_REGIONS:
            return False
        if region in VOYAGE_REGIONS and r.get("draught") is not None and r["draught"] < LADEN_DRAUGHT_M:
            return False
        if region in VOYAGE_REGIONS and rec.heading_to_lng_port(r.get("destination")):
            return False     # sailing back to a terminal to load: no cargo on board
        return True

    def ships(self) -> list[dict]:
        opts = self._options()
        out = []
        for r in self._ship_rows():
            guessed = self._guess(r)
            region = r.get("region")
            # Hormuz ships are Qatari cargoes and ballast ships are empty: shown on the map,
            # but outside the model.
            in_model = self._in_model(r)
            context = not in_model and self._asia_context(r)
            if not in_model and not context:
                continue     # only ships the model prices are shown (James, 28 Nov), plus Asian context ships
            # At sea: judge the ship on what's still ahead of it (sunk costs ignored), not on
            # the decision at loading.
            with self._for_ship(r):
                div = self._diversion(r, guessed) if in_model else None
            cg = self.cargo(r)
            # at the terminal: the loading decision; tender markets only count if it's heading there
            b = best(opts, heading_to=guessed)
            ship_best = div["best_dest"] if div else (b.dest if b and in_model else None)
            out.append({
                "mmsi": r["mmsi"],
                "name": r.get("name"),
                "lat": r["lat"],
                "lon": r["lon"],
                "heading": r.get("cog"),
                "declared_dest": r.get("destination"),
                "guessed_dest": guessed,
                "best_dest": ship_best,
                # Only priced destinations (R.PRICED_DESTS) can disagree with the model.
                "disagrees": in_model and guessed in R.PRICED_DESTS and guessed != ship_best,
                "divert_gain_usd": div["gain_usd"] if div and div["divert"] else None,
                "cargo_mmbtu": cg["mmbtu"], "cargo_m3": cg["m3"], "cargo_estimated": cg["estimated"],
                "contract": self.contract(r),
                "likely_lng": r["label"] == "LIKELY",
                "updated": r.get("last_ts"),
                "trail": r["trail"],
                # "estimated" = out of AIS range, moved along its route at its last speed
                "position": r.get("position", "reported"),   # or "predicted": seen by satellite
                "satellite": r.get("sat"),
                "info": ship_info(r, self._gfw_identity().get(str(r["mmsi"])), self.tonnage),
                "last_seen": r.get("last_seen"),
                "est_track": r.get("est_track"),
                "region": region,   # us_gulf | panama | florida | yucatan | gibraltar | channel | cape | biscay | iberia | azores | bermuda | antilles | madeira | canaries | cape_verde
            })
            if context:
                out[-1]["origin_unknown"] = True   # Asian context ship: shown grey, never judged
        out.sort(key=lambda s: (not s["likely_lng"], not s["disagrees"], s.get("origin_unknown", False), s["name"] or ""))
        return out

    @staticmethod
    def _asia_context(r: dict) -> bool:
        """An LNG carrier at an Asian import hub, apparently laden (not sailing back to load)."""
        if r.get("region") not in ASIA_REGIONS:
            return False
        if r.get("draught") is not None and r["draught"] < LADEN_DRAUGHT_M:
            return False
        return not rec.heading_to_lng_port(r.get("destination"))

    # ---------- /api/predicted: satellite sightings moved on to now (Global Fishing Watch) ----------

    def _gfw_identity(self) -> dict:
        """GFW identity records (length, tonnage, flag, IMO) by MMSI, for every tanker the last fetch
        checked: fills gaps on AIS ships' cards too."""
        data = self._gfw_data()
        if not data:
            return {}
        if getattr(self, "_gfw_ident", (None,))[0] is not data:
            ident = {}
            for v in data.get("vessels", {}).values():
                if v.get("mmsi"):
                    ident[str(v["mmsi"])] = dict(v)
            for r in data.get("rows", []):
                d = ident.get(str(r.get("mmsi")))
                if d is not None:
                    d.setdefault("imo", r.get("imo")); d.setdefault("flag", r.get("flag"))
            self._gfw_ident = (data, ident)
        return self._gfw_ident[1]

    def predicted(self) -> list[dict]:
        """LNG carriers last sighted at sea ~4 days ago (GFW), with a predicted position now. They are
        also priced in /api/ships (position "predicted"). Empty until backend/gfw_sightings.py fetch has run."""
        return self._predicted({r["mmsi"] for r in self._ais_rows()})

    def _gfw_data(self) -> dict | None:
        """The last satellite fetch (sightings.json), re-read when the file changes."""
        if self.gfw_dir is None:
            return None
        path = Path(self.gfw_dir) / "sightings.json"
        try:
            mtime = path.stat().st_mtime
            if getattr(self, "_gfw_cache", (None, None))[0] != mtime:
                self._gfw_cache = (mtime, json.loads(path.read_text(encoding="utf-8")))
                self._gfw_pred = None
            return self._gfw_cache[1]
        except (OSError, ValueError):
            return None

    def _predicted(self, known: set) -> list[dict]:
        data = self._gfw_data()
        if not data:
            return []
        # predictions move with the clock: recompute at most once a minute, or when our AIS picks a ship up
        key = (self.now().replace(second=0, microsecond=0), frozenset(known))
        cached = getattr(self, "_gfw_pred", None)
        if not cached or cached[0] != key:
            self._gfw_pred = (key, predict(data, self.now(), exclude_mmsi=known))
        return self._gfw_pred[1]

    def _ship(self, mmsi: int) -> dict | None:
        return next((r for r in self._ship_rows() if r["mmsi"] == mmsi), None)

    # ---------- /api/recommendations ----------

    def recommendations(self, mmsi: int) -> dict:
        ship = self._ship(mmsi)
        with self._for_ship(ship):
            heading = self._guess(ship) if ship else None
            div = self._diversion(ship, heading) if ship and self._in_model(ship) else None
            return {"mmsi": mmsi,
                    "netbacks": recommendations(ORIGIN, self.today, self.route_states,
                                                self.prices, self.params, heading_to=heading),
                    "flip_risk": self.flip_risk(),
                    "diversion": div,
                    "cargo": self.cargo(ship), "contract": self.contract(ship),
                    "switch_clause": self._switch_clause(ship, heading, div),
                    **({"value_of_waiting": self.value_of_waiting()} if self.advanced else {})}

    def _switch_clause(self, ship: dict | None, heading: str | None, div: dict | None) -> dict | None:
        """What a clause letting this cargo switch between Europe and Asia is worth now, on this
        ship's own cargo, position and days left (engine/contract.ship_clause)."""
        try:
            if not ship or heading not in ("Europe", "Asia") or not self._in_model(ship):
                return None
            other = "Asia" if heading == "Europe" else "Europe"
            if div and div.get("options"):            # at sea: remaining voyage from its position
                by = {}
                for o in div["options"]:
                    by.setdefault(o["dest"], o)       # options are sorted best first
                if heading not in by or other not in by:
                    return None
                gap, days = by[other]["netback"] - by[heading]["netback"], by[heading]["days"]
            else:                                     # at the terminal: the full voyage
                by = best_by_dest(self._options())
                if heading not in by or other not in by:
                    return None
                gap, days = by[other].netback - by[heading].netback, by[heading].days
            if getattr(self, "_contract_rows", None) is None:
                from engine.contract import monthly_rows
                self._contract_rows = monthly_rows(self.data_dir, self.params)
            from engine.contract import ship_clause
            return ship_clause(self._contract_rows, heading, gap, days, self.params.cargo_mmbtu)
        except Exception:                             # never break the ship card over this extra
            return None

    def _diversion(self, r: dict, heading_to: str | None) -> dict | None:
        return diversion(ORIGIN, (r.get("lat"), r.get("lon")), heading_to, self.today,
                         self.route_states, self.prices, self.params)

    def spread_changes(self) -> list[float]:
        """Month-on-month changes in JKM - TTF ($/MMBtu), last 36 months of real (non-estimated) data."""
        mp = self.monthly_prices
        if mp is None:
            return []
        months = [m for m in mp.months() if m <= month_key(self.today) and not mp.rows[m]["jkm"].estimate][-37:]
        spread = {m: mp.rows[m]["jkm"].price - mp.rows[m]["ttf"].price for m in months}
        return [spread[b] - spread[a] for a, b in zip(months, months[1:])
                if (int(b[:4]) * 12 + int(b[5:])) - (int(a[:4]) * 12 + int(a[5:])) == 1]

    def spread_volatility(self) -> float | None:
        """Std dev of the month-on-month change in JKM - TTF ($/MMBtu), last 36 months of real data."""
        changes = self.spread_changes()
        return statistics.stdev(changes) if len(changes) >= 6 else None

    def value_of_waiting(self) -> dict | None:
        """Advanced pricing: Monte Carlo chance of a flip by arrival, and whether waiting before choosing pays."""
        return value_of_waiting(self._options(), self.spread_changes(), self.params)

    def flip_risk(self) -> dict | None:
        """Chance the other destination ends up paying more by the time the cargo arrives,
        if the Europe-Asia spread keeps moving as it has over the last three years
        (normal approximation, volatility scaled by the square root of voyage time)."""
        sigma = self.spread_volatility()
        opts = self._options()
        b, by = best(opts), best_by_dest(opts)
        other = next((d for d in by if b and d != b.dest and d in R.CORE_DESTS), None)
        if sigma is None or not b or other is None:
            return None
        gap = b.netback - by[other].netback
        months = by[other].days / 30.4
        z = gap / (sigma * months ** 0.5) if sigma > 0 and months > 0 else float("inf")
        prob = 0.5 * (1 + math.erf(-z / 2 ** 0.5))
        return {"best": b.dest, "other": other, "gap": round(gap, 3),
                "gap_usd": round(gap * self.params.cargo_mmbtu),
                "days": by[other].days, "spread_vol_month": round(sigma, 3),
                "probability": round(prob, 3), "estimated": True,
                "method": ("Monthly changes in the JKM-TTF spread over the last 3 years, scaled to the "
                           "voyage length; chance the spread moves more than today's profit gap")}

    # ---------- /api/routes, /api/route_lines ----------

    def get_route_states(self) -> dict:
        return dict(self.route_states)

    def route_notes(self) -> dict:
        """What each chokepoint's current state means, in one line, plus its source."""
        return {c: {"state": self.route_states.get(c, R.OPEN), "note": n,
                    "source": R.state_source(c, self.route_states.get(c, R.OPEN))}
                for c, n in R.state_notes(self.route_states).items()}

    def set_route_states(self, changes: dict) -> dict:
        """POST /api/routes: {"panama": "closed", ...}; {"reset": true} goes back to today's states first."""
        changes = dict(changes or {})
        start = self.default_route_states if changes.pop("reset", False) else self.route_states
        merged = {**start, **changes}
        self.route_states = R.normalise_states(merged)   # raises ValueError on bad input
        return dict(self.route_states)

    def route_lines(self) -> list[dict]:
        # US routes only: the model prices US cargoes, so Qatari routes stay off the map.
        return [r.to_dict() for r in R.ROUTES if r.origin == ORIGIN]

    # ---------- /api/explain ----------

    def _gap(self, opts, actual: str) -> float | None:
        b, by = best(opts, heading_to=actual), best_by_dest(opts)
        if not b or actual not in by:
            return None
        return b.netback - by[actual].netback

    def explain(self, mmsi: int) -> dict:
        ship = self._ship(mmsi)
        with self._for_ship(ship):
            return self._explain(mmsi, ship)

    def _explain(self, mmsi: int, ship: dict | None) -> dict:
        declared = ship.get("destination") if ship else None
        actual = self._guess(ship) if ship else None
        opts = self._options()
        best_opt = best(opts, heading_to=actual)
        model_pick = best_opt.dest if best_opt else None
        base = {"mmsi": mmsi, "gap": 0.0, "reasons": [], "summary": None}

        if ship is None:
            return {**base, "gap": None, "summary": "Ship not found in the live feed."}
        if ship.get("region") == "hormuz":
            return {**base, "gap": None,
                    "summary": "Qatari cargo passing Hormuz: shown for the chokepoint watch, outside the US model."}
        if actual is None:
            note = ("The ship hasn't committed to a destination yet (AIS says "
                    f"\"{declared or 'nothing'}\"), so waiting keeps its options open.")
            return {**base, "gap": None, "reasons": [
                {"factor": "Keeping options open", "effect": None,
                 "signal": f"AIS destination: {declared or 'blank'}"}], "summary": note}
        if actual not in R.PRICED_DESTS:
            return {**base, "gap": None, "summary": f"Heading to {actual}, which the live model doesn't price."}
        div = self._diversion(ship, actual)
        if div and div["best_dest"] == actual:
            return {**base, "summary": f"Heading to {actual}, which is still the best option from where it is now."}
        if actual == model_pick and not div:
            return {**base, "summary": f"Heading to {actual}, which is also the model's pick."}
        if actual == model_pick:   # right at loading, but prices have moved since it sailed
            return {**base, "gap": div["gain"], "reasons": [
                {"factor": "Prices moved after it sailed", "effect": div["gain"],
                 "signal": f"From here, turning to {div['best_dest']} ({div['best_route']}) would earn about "
                           f"${div['gain_usd'] / 1e6:.1f}m more"}],
                "summary": f"{actual} was the right call at loading, but from where it is now "
                           f"{div['best_dest']} pays about ${div['gain_usd'] / 1e6:.1f}m more: worth diverting."}

        gap = self._gap(opts, actual)
        if gap is None:   # every route to its destination is closed (e.g. Ain Sokhna with Suez closed)
            shut = [R.CHOKEPOINTS[c].name for c, st in self.route_states.items() if st == R.CLOSED]
            return {**base, "gap": None,
                    "summary": f"Heading to {actual}, which can't be reached with "
                               f"{' and '.join(shut) or 'the current routes'} closed: it will have to wait or go elsewhere."}
        median = load_freight_median(self.data_dir / "freight_points.csv", self.today)
        effects, rest = self._split_gap(gap, actual, median)
        signals = {}

        oos = out_of_sync(opts)
        signals["spot"] = ("Arrival vs today's prices",
                           f"Today's prices pick {oos['spot_pick']}, arrival-date prices pick {oos['arrival_pick']}"
                           if oos else "Today's and arrival-date prices pick the same market")
        shut = [c for c, s in self.route_states.items() if s != R.OPEN]
        names = {"panama": "Panama", "suez": "Suez", "hormuz": "Hormuz"}
        signals["routes"] = ("Canal delays and war-risk costs",
                             ("With every canal open and no war-risk cover, the gap would be this much smaller. "
                              + ", ".join(f"{names.get(c, c)} is {self.route_states[c].replace('partial', 'partly restricted')}"
                                          for c in shut)
                              + ". These costs fall on the longer routes (to Asia via Panama or Suez); the direct "
                                "route to Europe avoids them. They were in place before the ship sailed")
                             if shut else "All chokepoints open")
        if median is not None:
            signals["freight"] = ("Shipping cost and time",
                                  f"Charter ${self.params.charter_per_day:,.0f}/day vs 90-day median ${median:,.0f}")
        lag = self._decision_lag(gap, actual)
        signals["lag"] = (lag["factor"], lag["signal"])

        reasons = []
        for key, (factor, signal) in signals.items():
            e = effects.get(key)
            if key in effects and abs(e) < 0.005:
                continue
            reasons.append({"factor": factor, "effect": e, "signal": signal})
        con = self.contract(ship)
        reasons.append({"factor": "Contracts and other reasons", "effect": rest,
                        "signal": (f"What is left once the reasons above are taken away. This ship is on charter to "
                                   f"{con['charterer']} ({con['about']}). {CHARTER_KIND.get(con.get('kind'), CHARTER_KIND['buyer'])}"
                                   if con else
                                   "What is left once the reasons above are taken away. Most US LNG is sold "
                                   "under long-term contracts and the buyer picks the port"),
                        **({"source": con["source"]} if con else {})})
        for r in reasons:
            r["effect_usd"] = None if r["effect"] is None else round(r["effect"] * self.params.cargo_mmbtu)

        numbered = sorted((r for r in reasons if r["effect"] is not None),
                          key=lambda r: r["effect"], reverse=True)
        unnumbered = [r for r in reasons if r["effect"] is None]
        if div and div["divert"]:
            unnumbered.append({"factor": "Diversion now", "effect": None, "effect_usd": None,
                               "signal": f"From its current position, turning to {div['best_dest']} "
                                         f"({div['best_route']}) would still earn about ${div['gain_usd'] / 1e6:.1f}m more"})
        measured = [r for r in numbered if r["factor"] != "Contracts and other reasons" and r["effect"] > 0]
        top = measured[0]["factor"].lower() if measured else "contracts or timing we can't see"
        gap_usd = round(gap * self.params.cargo_mmbtu)
        # Make the dollar bars add up exactly to the headline after rounding.
        for r in numbered:
            if r["factor"] == "Contracts and other reasons":
                r["effect_usd"] += gap_usd - sum(x["effect_usd"] for x in numbered)
        summary = (f"Possible reasons: heading to {actual}, but {model_pick} would earn about "
                   f"${gap_usd / 1e6:.1f}m more profit on this cargo (${gap:.2f}/MMBtu). "
                   f"Biggest measurable factor: {top}.")
        return {"mmsi": mmsi, "gap": round(gap, 3), "gap_usd": gap_usd,
                "reasons": numbered + unnumbered, "summary": summary,
                "method": ("The bars add up to the gap. Each reason's bar is its average effect over every order "
                           "in which the reasons could be taken away (a Shapley split), so overlaps are shared "
                           "fairly. A negative bar is a reason that pushes the other way.")}

    def _gap_without(self, removed: frozenset, actual: str, median: float | None) -> float | None:
        """The gap with some reasons taken away: spot prices, open routes, median freight, older prices."""
        states = R.default_states() if "routes" in removed else self.route_states
        params = self.params.with_(charter_per_day=median) if "freight" in removed else self.params
        if "lag" in removed:
            if self.monthly_prices is None:
                return None
            try:
                opts = evaluate(ORIGIN, self.today - timedelta(days=DECISION_LAG_DAYS), states,
                                self.monthly_prices, params)
            except KeyError:
                return None
        else:
            opts = self._options(states=states, params=params)
        if "spot" in removed:
            if any(o.netback_spot is None for o in opts):
                return None
            for o in opts:
                o.netback = o.netback_spot
        return self._gap(opts, actual)

    def _split_gap(self, gap: float, actual: str, median: float | None) -> tuple[dict, float]:
        """Shapley split of the gap over the reasons we can measure; returns (effects, what's left)."""
        from itertools import combinations
        from math import factorial
        factors = ["spot", "routes", "freight", "lag"]
        if median is None:
            factors.remove("freight")
        while True:
            memo = {}
            for k in range(len(factors) + 1):
                for c in combinations(factors, k):
                    memo[frozenset(c)] = gap if k == 0 else self._gap_without(frozenset(c), actual, median)
            bad = [f for f in factors if memo[frozenset([f])] is None]
            if not factors or (not bad and all(v is not None for v in memo.values())):
                break
            factors.remove(bad[0] if bad else factors[-1])
        n = len(factors)
        effects = {}
        for f in factors:
            others = [x for x in factors if x != f]
            total = 0.0
            for k in range(n):
                for c in combinations(others, k):
                    w = factorial(k) * factorial(n - k - 1) / factorial(n)
                    s = frozenset(c)
                    total += w * (memo[s] - memo[s | {f}])
            effects[f] = round(total, 3)
        rest = round(gap - sum(effects.values()), 3)
        return effects, rest

    def _lagged(self, days: int):
        """Options as the model saw them `days` before today, on monthly price history; None if no data."""
        if self.monthly_prices is None:
            return None
        day = self.today - timedelta(days=days)
        try:
            opts = evaluate(ORIGIN, day, self.route_states, self.monthly_prices, self.params)
        except KeyError:
            return None
        return opts if best(opts) else None

    def _decision_lag(self, gap: float, actual: str) -> dict:
        reason = {"factor": "Decision lag", "effect": None,
                  "signal": "Cargoes are usually sold 1 to 3 months before loading"}
        opts = self._lagged(DECISION_LAG_DAYS)
        month = month_key(self.today - timedelta(days=DECISION_LAG_DAYS))
        if opts is None:
            reason["signal"] += f" (no prices for {month} in data/prices_monthly.csv yet)"
            return reason
        old_gap = self._gap(opts, actual)
        if old_gap is None:
            return reason
        reason["effect"] = round(gap - old_gap, 3)
        then = best(opts, heading_to=actual).dest
        checks = []
        for d in DECISION_LAG_CHECKS:
            o = self._lagged(d)
            if o is not None:
                checks.append(f"{d} days: {best(o, heading_to=actual).dest}")
        extra = f" ({', '.join(checks)})" if checks else ""
        verdict = "matches the ship" if then == actual else "still disagrees"
        reason["signal"] = (f"On prices {DECISION_LAG_DAYS} days before loading ({month}) the model picks "
                            f"{then}, which {verdict}{extra}")
        return reason

    # ---------- /api/sync ----------

    def sync(self) -> dict:
        """The "out of sync" meter for the live screen: which market today's prices favour, where
        the ships we can see are actually heading, how late ships reacted in the backtest, and how
        old the latest official export figures are."""
        by = best_by_dest(self._options())
        eu, asia = by.get("Europe"), by.get("Asia")
        gap = round(eu.netback - asia.netback, 3) if eu and asia else None
        pick = None if gap is None else ("Europe" if gap >= 0 else "Asia")
        other = {"Europe": "Asia", "Asia": "Europe"}.get(pick)
        heading = {"Europe": 0, "Asia": 0, "other": 0, "undecided": 0}
        wrong_way, gain = [], 0
        for s in self.ships():
            if s.get("origin_unknown"):
                continue     # Asian context ships: not known to be US cargoes
            d = s.get("guessed_dest")
            heading[d if d in ("Europe", "Asia") else ("undecided" if not d else "other")] += 1
            if s.get("disagrees"):
                wrong_way.append(s["name"])
                gain += max(0, s.get("divert_gain_usd") or 0)
        decided = heading["Europe"] + heading["Asia"]
        out = {
            "pick": pick, "other": other,
            "gap_usd_mmbtu": None if gap is None else abs(gap),
            "gap_usd_cargo": None if gap is None else round(abs(gap) * self._params.cargo_mmbtu),
            "ships": heading,
            "share_to_pick": round(heading[pick] / decided, 3) if pick and decided else None,
            "wrong_way": wrong_way,
            "wrong_way_gain_usd": round(gain),
            "lag": self._backtest_lag(),
            "official": self._latest_doe_month(),
            "estimated": True,
        }
        return out

    def _backtest_lag(self) -> dict | None:
        p = self.data_dir / "backtest.json"
        if not p.exists():
            return None
        b = json.loads(p.read_text(encoding="utf-8"))
        share = b.get("europe_share_when_model_picks") or {}
        lag = b.get("best_lag_months")
        base = b.get("baseline_raw_spread") or {}
        corr = lambda d: (d or {}).get(str(lag))
        return {"months": lag, "n_months": b.get("n_months"),
                "eu_share_when_eu": share.get("Europe"), "eu_share_when_asia": share.get("Asia"),
                "corr_model": corr(b.get("correlation_by_lag")),
                # fair comparison: the price gap at its own best lag, not at the model's
                "corr_price_gap": max((base.get("correlation_by_lag") or {}).values(), default=None)}

    def _latest_doe_month(self) -> dict | None:
        p = self.data_dir / "doe_flows_monthly.csv"
        if not p.exists():
            return None
        rows = list(csv.DictReader(p.open(encoding="utf-8")))
        if not rows:
            return None
        month = max(r["month"] for r in rows)
        cur = [r for r in rows if r["month"] == month]
        tot = sum(float(r["bcf"] or 0) for r in cur) or 1
        share = {r["region"]: round(float(r["bcf"] or 0) / tot, 3) for r in cur}
        y, m = map(int, month.split("-"))
        behind = (self.today.year - y) * 12 + self.today.month - m
        return {"month": month, "share": share, "cargoes": sum(int(r["cargoes"] or 0) for r in cur),
                "months_behind": behind, "source": cur[0].get("source_url")}

    # ---------- /api/backtest ----------

    def backtest(self) -> dict | None:
        """Model's Europe-vs-Asia gap vs where US LNG actually went, month by month (cached)."""
        if getattr(self, "_backtest", None) is None:
            from engine.backtest import run
            self._backtest = run(self.data_dir, self.params)
        return self._backtest

    # ---------- /api/contract ----------

    def contract_pricing(self) -> dict | None:
        """What the right to divert a cargo is worth (engine/contract.py), from the 2021-on monthly
        netbacks (cached), plus today's value from the live model with the current chokepoints."""
        if getattr(self, "_contract", None) is None:
            from engine.contract import monthly_rows, price_contracts
            self._contract = price_contracts(self.data_dir, self.params) or {}
            self._contract_rows = monthly_rows(self.data_dir, self.params) if self._contract else []
        if not self._contract:
            return None
        out = dict(self._contract)
        by = best_by_dest(self._options())
        eu, asia = by.get("Europe"), by.get("Asia")
        if eu and asia:
            gap = eu.netback - asia.netback
            from engine.contract import HORIZONS, forward_prices
            ahead = []                 # the gap the full model expects for a cargo loading h months out
            for h in HORIZONS:
                b = best_by_dest(evaluate(ORIGIN, self.today + timedelta(days=round(30.44 * h)),
                                          self.route_states, self.prices, self.params))
                e, a = b.get("Europe"), b.get("Asia")
                ahead.append(e.netback - a.netback if e and a else gap)
            out["forward"] = forward_prices(self._contract_rows, ahead, self._params.cargo_mmbtu)
            out["today"] = {"gap_mmbtu": round(gap, 3),
                            "fixed_asia_usd": round(max(0.0, gap) * self._params.cargo_mmbtu),
                            "fixed_europe_usd": round(max(0.0, -gap) * self._params.cargo_mmbtu)}
        return out

    # ---------- /api/events/{id} ----------

    def event(self, event_id: str) -> dict | None:
        """Computed live from the history CSVs when they exist, else a prebuilt data/events/<id>.json."""
        if not event_id.replace("_", "").isalnum():
            return None
        built = build_event(event_id, self.data_dir, self.params,
                            basis="futures" if self.advanced else "realised")
        if built is not None:
            return built
        p = self.data_dir / "events" / f"{event_id}.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

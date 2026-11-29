"""Price sources for the netback model. Everything is returned in USD/MMBtu.

Two kinds of source share one interface:

- SnapshotPrices: today's spot prices plus whatever forward curves we have
  (live mode). A missing forward month falls back to spot and is flagged.
- MonthlyPrices: monthly history from data/prices_monthly.csv (history mode).
  "Arrival" prices are the realised average for the arrival month, which is a
  perfect-foresight stand-in for the forward curve we don't have; flagged.
"""
from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

# Tender markets priced as a spread to a traded hub (USD/MMBtu), always flagged as estimates.
#   egypt: TTF + $1.50. Reuters (Jul 2026): Egypt's recent LNG deals were priced at a premium of about
#          $1.5 over TTF; its 2025 package for cargoes through end-2026 was TTF + $0.70-0.75 (with nine
#          months' deferred payment, which the seller pays for and the model doesn't count).
#   wim:   West India Marker = JKM - $0.376 (Platts, 10 Nov 2026: Dec WIM $27.563 vs Dec JKM $27.939).
#          Earlier: -$0.20 (Apr 2026), -$0.175 (Feb 2026).
# Both are delivered ex-ship prices (no regas fee, like JKM).
DERIVED_HUBS = {
    "egypt": ("ttf", 1.50, "Egypt tender: TTF + $1.50 (estimate)",
              ("https://www.lngindustry.com/liquid-natural-gas/22072026/reuters-egypt-in-talks-with-energy-majors-for-multi-year-lng-supply-deal/",
               "https://www.offshore-technology.com/news/egypt-secures-160-lng-cargoes/")),
    "wim": ("jkm", -0.376, "South Asia (West India Marker): JKM - $0.38 (estimate)",
            ("https://nukta.com/pakistan-lng-tender-december-january",)),
}


def _derived(hub: str, get) -> "Quote":
    base, spread, note, _ = DERIVED_HUBS[hub]
    q = get(base)
    return Quote(q.price + spread, estimate=True, note=(q.note + "; " if q.note else "") + note)


def ttf_eur_mwh_to_usd_mmbtu(eur_mwh: float, eurusd: float) -> float:
    return eur_mwh * eurusd / 3.412


def month_key(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


@dataclass
class Quote:
    price: float
    estimate: bool = False
    note: str = ""


@dataclass
class SnapshotPrices:
    spot_usd: dict[str, float]                     # hub -> USD/MMBtu (hh, ttf, jkm)
    curves: dict[str, dict[str, float]] = field(default_factory=dict)  # hub -> {YYYY-MM: USD/MMBtu}
    estimated_hubs: set[str] = field(default_factory=set)              # e.g. {"jkm"} if built from TTF + spread
    as_of: str = ""
    blend: bool = False      # advanced pricing (PRICING=advanced): blend neighbouring months by arrival day

    def spot(self, hub: str, day: date) -> Quote:
        if hub in DERIVED_HUBS:
            return _derived(hub, lambda b: self.spot(b, day))
        return Quote(self.spot_usd[hub])

    def arrival(self, hub: str, arrival_day: date, load_day: date) -> Quote:
        if hub in DERIVED_HUBS:
            return _derived(hub, lambda b: self.arrival(b, arrival_day, load_day))
        curve = self.curves.get(hub, {})
        if self.blend:
            try:
                q = self._blended(hub, curve, arrival_day)
            except (KeyError, ValueError, TypeError, ZeroDivisionError):
                q = None          # a malformed curve: fall back to the plain month below
            if q is not None:
                return q
        key = month_key(arrival_day)
        if key in curve:
            return Quote(curve[key], estimate=hub in self.estimated_hubs,
                         note="estimated curve" if hub in self.estimated_hubs else "")
        return Quote(self.spot_usd[hub], estimate=True,
                     note=f"no {hub.upper()} forward for {key}; using spot (flat curve)")

    def _blended(self, hub: str, curve: dict[str, float], day: date) -> Quote | None:
        """Each monthly contract is treated as the price in the middle of its month (the 15th). A day
        between two mid-months gets a straight-line mix of the two contracts, so the price doesn't jump
        at month-end (a ship arriving on 30 Dec is priced mostly on January). Returns None (use the plain
        month) when the arrival month or its neighbour has no contract."""
        key = month_key(day)
        if key not in curve:
            return None
        mid = date(day.year, day.month, 15)
        if day >= mid:
            other = _next_month(key)
            a_key, b_key, a_day, b_day = key, other, mid, date(int(other[:4]), int(other[5:]), 15)
        else:
            other = _prev_month(key)
            a_key, b_key, a_day, b_day = other, key, date(int(other[:4]), int(other[5:]), 15), mid
        if other not in curve:
            return None
        w = (day - a_day).days / (b_day - a_day).days
        price = curve[a_key] * (1 - w) + curve[b_key] * w
        est = hub in self.estimated_hubs
        return Quote(price, estimate=est,
                     note=f"{a_key}/{b_key} contracts blended by arrival day ({w:.0%} {b_key})"
                          + ("; estimated curve" if est else ""))

    @classmethod
    def from_market_json(cls, path: str | Path) -> "SnapshotPrices":
        """Build from data/market_data_YYYY-MM-DD.json."""
        d = json.loads(Path(path).read_text(encoding="utf-8"))
        fx = d["fx"]["EURUSD"]
        hh = d["henry_hub"]["dec_2026_settle"]
        ttf = ttf_eur_mwh_to_usd_mmbtu(d["ttf"]["front_month_eur_mwh"], fx)
        jkm = d["jkm"]["jan_2027_delivery"]
        curves = {"hh": dict(d["henry_hub"].get("forward_curve_approx", {}))}
        return cls({"hh": hh, "ttf": ttf, "jkm": jkm}, curves, set(), as_of=Path(path).name)


@dataclass
class MonthlyPrices:
    rows: dict[str, dict[str, Quote]]  # YYYY-MM -> hub -> Quote

    def _get(self, hub: str, key: str) -> Quote:
        try:
            return self.rows[key][hub]
        except KeyError as e:
            raise KeyError(f"no {hub} price for {key}") from e

    def spot(self, hub: str, day: date) -> Quote:
        if hub in DERIVED_HUBS:
            return _derived(hub, lambda b: self.spot(b, day))
        return self._get(hub, month_key(day))

    def arrival(self, hub: str, arrival_day: date, load_day: date) -> Quote:
        if hub in DERIVED_HUBS:
            return _derived(hub, lambda b: self.arrival(b, arrival_day, load_day))
        try:
            q = self._get(hub, month_key(arrival_day))
            note = "realised arrival-month average (stand-in for the forward curve)"
        except KeyError:
            q = self._get(hub, month_key(load_day))
            note = f"no {hub.upper()} price for {month_key(arrival_day)}; using the loading month"
        return Quote(q.price, estimate=True, note=note)

    def months(self) -> list[str]:
        return sorted(self.rows)

    @classmethod
    def from_csv(cls, path: str | Path) -> "MonthlyPrices":
        """Columns: month, hh_usd, ttf_eur_mwh, eurusd, jkm_usd, jkm_estimate, source_url."""
        rows: dict[str, dict[str, Quote]] = {}
        with Path(path).open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                m = r["month"]
                rows[m] = {
                    "hh": Quote(float(r["hh_usd"])),
                    "ttf": Quote(ttf_eur_mwh_to_usd_mmbtu(float(r["ttf_eur_mwh"]), float(r["eurusd"]))),
                    "jkm": Quote(float(r["jkm_usd"]),
                                 estimate=str(r.get("jkm_estimate", "")).lower() in ("true", "1", "yes")),
                }
        return cls(rows)


def _prev_month(key: str) -> str:
    y, m = int(key[:4]), int(key[5:7])
    return f"{y - (m == 1):04d}-{(m - 2) % 12 + 1:02d}"


def _next_month(key: str) -> str:
    y, m = int(key[:4]), int(key[5:7])
    return f"{y + (m == 12):04d}-{m % 12 + 1:02d}"


@dataclass
class FuturesKnownPrices(MonthlyPrices):
    """History without hindsight: the arrival price is the futures price a trader could see when the
    ship loaded, not the realised arrival-month average.
      HH, TTF: average front-month futures close during the loading month (data/futures_monthly.csv);
               the front contract is next month's delivery, about when a US cargo arrives.
      JKM:     month-end close of the front JKM contract in the loading month (data/jkm_monthly.csv,
               the jkm column of prices_monthly.csv), the same timing as HH and TTF. strict=True
               uses the close of the month before loading instead: nothing seen after loading began.
    A missing month falls back to the loading-month price and says so."""
    fut: dict[str, dict[str, float]] = field(default_factory=dict)  # YYYY-MM -> {"hh", "ttf"} in USD/MMBtu
    strict: bool = False

    def arrival(self, hub: str, arrival_day: date, load_day: date) -> Quote:
        if hub in DERIVED_HUBS:
            return _derived(hub, lambda b: self.arrival(b, arrival_day, load_day))
        lm = month_key(load_day)
        if hub in ("hh", "ttf") and hub in self.fut.get(lm, {}):
            return Quote(self.fut[lm][hub], estimate=True, note="front-month futures during the loading month")
        jm = _prev_month(lm) if self.strict else lm
        if hub == "jkm" and "jkm" in self.rows.get(jm, {}):
            return Quote(self.rows[jm]["jkm"].price, estimate=True, note=f"front JKM futures close, {jm}")
        q = self._get(hub, lm)
        return Quote(q.price, estimate=True, note=f"no {hub.upper()} futures for {lm}; using the loading month")

    @staticmethod
    def load_futures(path: str | Path) -> dict[str, dict[str, float]]:
        """Columns: month, hh_fut_usd, ttf_fut_eur_mwh, eurusd, source_url."""
        out = {}
        with Path(path).open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                out[r["month"]] = {"hh": float(r["hh_fut_usd"]),
                                   "ttf": ttf_eur_mwh_to_usd_mmbtu(float(r["ttf_fut_eur_mwh"]), float(r["eurusd"]))}
        return out


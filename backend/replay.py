""""What if" price shocks and the "this week" replay.

Shocks: percent changes per hub (HH, TTF, JKM) applied on top of whatever prices the model
is using (live or snapshot). Spot and forward curves move together.

Replay: the netback model re-run for every hour of the last ~5 trading days, on real
hourly futures prices, so the UI can play back how the best destination and the
Europe-Asia gap moved while ships were mid-voyage.
  - HH (NG=F), TTF (TTF=F) and EURUSD: real hourly closes from Yahoo Finance.
  - JKM: no free intraday history. TradingView gives Friday's close, the daily change and
    the weekly change, so we know JKM a week ago, the previous close and the latest close;
    hours in between are interpolated and every frame says jkm_estimated: true.
Each frame prices a cargo loading at that hour on that hour's front-month prices (spot
netbacks; arrival-month curves aren't available hour by hour).
"""
from __future__ import annotations

import copy
import json
import time
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from engine.netback import Params, best_by_dest, evaluate
from engine.prices import SnapshotPrices, ttf_eur_mwh_to_usd_mmbtu

from .live_prices import TV_SCAN_URL, _ssl_context

SHOCK_HUBS = ("hh", "ttf", "jkm")
HISTORY_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=60m&range=5d"
HISTORY_SYMBOLS = {"hh": "NG=F", "ttf": "TTF=F", "eurusd": "EURUSD=X"}
JKM_TV = "NYMEX:JKM1!"
CACHE_SECONDS = 1800
SOURCES = ["https://finance.yahoo.com/quote/NG=F", "https://finance.yahoo.com/quote/TTF=F",
           "https://finance.yahoo.com/quote/EURUSD=X", "https://www.tradingview.com/symbols/NYMEX-JKM1!/"]


# ---------- what if ----------

def apply_shocks(prices: SnapshotPrices, shocks: dict[str, float]) -> SnapshotPrices:
    if not any(shocks.values()):
        return prices
    p = copy.deepcopy(prices)
    for hub, pct in shocks.items():
        k = 1 + pct / 100
        if hub in p.spot_usd:
            p.spot_usd[hub] *= k
        for m in p.curves.get(hub, {}):
            p.curves[hub][m] *= k
    return p


# ---------- fetching ----------

def yahoo_history(symbol: str, timeout: float = 10.0) -> list[tuple[int, float]]:
    """[(unix time, close)] hourly for the last 5 trading days; [] if unavailable."""
    req = urllib.request.Request(HISTORY_URL.format(symbol=symbol), headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as r:
            res = json.load(r)["chart"]["result"][0]
        closes = res["indicators"]["quote"][0]["close"]
        return [(t, float(c)) for t, c in zip(res["timestamp"], closes) if c is not None]
    except Exception:
        return []


def tradingview_anchors(ticker: str = JKM_TV, timeout: float = 10.0) -> dict | None:
    """{"close", "change_pct" (vs previous close), "week_pct"} for one ticker, or None."""
    body = json.dumps({"symbols": {"tickers": [ticker]}, "columns": ["close", "change", "Perf.W"]}).encode()
    req = urllib.request.Request(TV_SCAN_URL, data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as r:
            close, change, week = (json.load(r).get("data") or [])[0]["d"]
        return {"close": float(close), "change_pct": change, "week_pct": week} if close else None
    except Exception:
        return None


@dataclass
class ReplaySource:
    """Fetches the week's prices, cached for 30 minutes. Tests pass fake fetchers."""
    history_fetch = staticmethod(yahoo_history)
    anchor_fetch = staticmethod(tradingview_anchors)

    def __post_init__(self):
        self._cache, self._at = None, 0.0

    def history(self) -> dict:
        if self._cache is None or time.time() - self._at > CACHE_SECONDS:
            data = {k: self.history_fetch(s) for k, s in HISTORY_SYMBOLS.items()}
            data["jkm_anchors"] = self.anchor_fetch()
            if data["hh"]:                       # only cache a useful answer
                self._cache, self._at = data, time.time()
            return data
        return self._cache


# ---------- building frames ----------

def _ffill(series: list[tuple[int, float]], t: int) -> float | None:
    """Last value at or before t (or the first value, before the series starts)."""
    val = series[0][1] if series else None
    for ts, v in series:
        if ts > t:
            break
        val = v
    return val


def _jkm_path(anchors: dict | None, t0: int, t1: int):
    """JKM at time t: interpolated from week-ago -> previous close -> latest close."""
    if not anchors:
        return None
    close = anchors["close"]
    prev = close / (1 + anchors["change_pct"] / 100) if anchors.get("change_pct") is not None else close
    week = close / (1 + anchors["week_pct"] / 100) if anchors.get("week_pct") is not None else prev
    # previous close sits one trading day before the end
    t_prev = max(t0, t1 - 86_400)
    pts = [(t0, week), (t_prev, prev), (t1, close)]

    def at(t):
        for (a, va), (b, vb) in zip(pts, pts[1:]):
            if a <= t <= b:
                return va if b == a else va + (vb - va) * (t - a) / (b - a)
        return close
    return at


def _frame(t: int, hh: float, ttf_usd: float, jkm: float, origin, states, params) -> dict:
    day = datetime.fromtimestamp(t, timezone.utc).date()
    prices = SnapshotPrices({"hh": hh, "ttf": ttf_usd, "jkm": jkm})
    by = best_by_dest(evaluate(origin, day, states, prices, params), on="netback_spot")
    eu, asia = by.get("Europe"), by.get("Asia")
    top = max((o for o in (eu, asia) if o), key=lambda o: o.netback_spot, default=None)
    return {
        "t": datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="minutes"),
        "hh": round(hh, 3), "ttf": round(ttf_usd, 3), "jkm": round(jkm, 3),
        "best_dest": top.dest if top else None,
        "best_route": top.route if top else None,
        "netbacks": {"Europe": eu.netback_spot if eu else None, "Asia": asia.netback_spot if asia else None},
        # positive = Europe pays more; this is the number to chart
        "europe_minus_asia": round(eu.netback_spot - asia.netback_spot, 3) if eu and asia else None,
    }


def build_replay(data: dict, origin: str, states: dict, params: Params, shocks: dict | None = None,
                 live_prices: SnapshotPrices | None = None) -> dict:
    hh_s, ttf_s, fx_s = data.get("hh") or [], data.get("ttf") or [], data.get("eurusd") or []
    base = {"available": False, "frames": [], "flips": [], "sources": SOURCES, "jkm_estimated": True,
            "shocks": dict(shocks or {}),
            "method": ("Netback model re-run every hour on real hourly HH and TTF futures closes; JKM "
                       "interpolated between last week's, the previous and the latest close (estimate). "
                       "Spot netbacks for a cargo loading that hour.")}
    if not hh_s or not ttf_s:
        return {**base, "note": "No hourly price history reachable right now."}
    t0, t1 = hh_s[0][0], hh_s[-1][0]
    jkm_at = _jkm_path(data.get("jkm_anchors"), t0, t1)
    if jkm_at is None:
        return {**base, "note": "No JKM data reachable right now."}
    k = {h: 1 + (shocks or {}).get(h, 0) / 100 for h in SHOCK_HUBS}
    frames = []
    for t, hh in hh_s:
        ttf_eur, fx = _ffill(ttf_s, t), _ffill(fx_s, t) or 1.09
        if ttf_eur is None:
            continue
        frames.append(_frame(t, hh * k["hh"], ttf_eur_mwh_to_usd_mmbtu(ttf_eur, fx) * k["ttf"],
                             jkm_at(t) * k["jkm"], origin, states, params))
    if live_prices is not None:   # end on exactly what the live model is using now
        live = _frame(int(time.time()), live_prices.spot_usd["hh"], live_prices.spot_usd["ttf"],
                      live_prices.spot_usd["jkm"], origin, states, params)
        live["live"] = True
        frames.append(live)
    flips = [{"t": b["t"], "from": a["best_dest"], "to": b["best_dest"]}
             for a, b in zip(frames, frames[1:]) if a["best_dest"] != b["best_dest"]]
    gaps = [f["europe_minus_asia"] for f in frames if f["europe_minus_asia"] is not None]
    return {**base, "available": True, "frames": frames, "flips": flips,
            "from": frames[0]["t"], "to": frames[-1]["t"],
            "gap_range": [min(gaps), max(gaps)] if gaps else None}

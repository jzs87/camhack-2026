"""Near-live prices: free delayed futures quotes (about 10-15 minutes old) layered over the snapshot.

Every minute a background thread asks Yahoo Finance's public chart endpoint for:
  - front-month Henry Hub, TTF and JKM futures, and EURUSD (the "spot" the model uses)
  - the next few monthly contracts of each (the forward curve, for arrival-date prices)
Anything that fails keeps the value from data/market_data_*.json / forward_curves.json,
and /api/prices says, hub by hub, which numbers are live and which are from the snapshot.
No API key is needed. Set LIVE_PRICES=0 to switch it off.

Symbols are in SPOT_SYMBOLS / CURVE_SYMBOL below; check them with
    python3 -m backend.live_prices
"""
from __future__ import annotations

import copy
import json
import os
import ssl
import threading
import time
import urllib.request
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Callable

from engine.prices import SnapshotPrices, ttf_eur_mwh_to_usd_mmbtu

CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1d&range=5d"
SOURCE_PAGE = "https://finance.yahoo.com/quote/{symbol}"
TV_SCAN_URL = "https://scanner.tradingview.com/futures/scan"
TV_PAGE = "https://www.tradingview.com/symbols/{page}/"
# Seconds between refreshes (one refresh is ~16 small requests). LIVE_REFRESH_SECONDS overrides.
REFRESH_SECONDS = max(15, int(os.environ.get("LIVE_REFRESH_SECONDS", "60")))
CURVE_MONTHS = 4          # Jan-Apr from late Nov: covers every arrival date the model uses

# Checked from the Mac on 28 Nov 2026. Yahoo: NG=F, TTF=F, EURUSD=X and the NG/TTF monthly
# contracts work; Yahoo has no JKM. TradingView's public scanner ("tv:" prefix) has NYMEX JKM
# futures: JKM1! (front month) and JKMF2027-style monthly contracts.
SPOT_SYMBOLS = {"hh": "NG=F", "ttf": "TTF=F", "jkm": "tv:NYMEX:JKM1!", "eurusd": "EURUSD=X"}
# Monthly contracts, e.g. NGF27.NYM = Henry Hub Jan 2027. None = no curve for that hub.
CURVE_SYMBOL = {"hh": "NG{code}{yy}.NYM", "ttf": "TTF{code}{yy}.NYM", "jkm": "tv:NYMEX:JKM{code}{yyyy}"}
# If no JKM contract can be had, the JKM curve is estimated as the live TTF curve plus today's
# JKM-TTF spread (the build plan's method), and flagged as an estimate.
MONTH_CODES = "FGHJKMNQUVXZ"

Fetcher = Callable[[str], "Quote | None"]


@dataclass
class Quote:
    price: float
    when: str | None = None      # ISO time of the quote
    currency: str | None = None


def _ssl_context():
    """certifi if installed, else the system bundle (macOS python.org builds ship without one)."""
    import os
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        pass
    if not os.environ.get("SSL_CERT_FILE"):
        for path in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt"):
            if os.path.exists(path):
                return ssl.create_default_context(cafile=path)
    return ssl.create_default_context()


def tradingview_quote(ticker: str, timeout: float = 8.0) -> Quote | None:
    """Delayed close for one TradingView futures ticker, e.g. NYMEX:JKMF2027."""
    body = json.dumps({"symbols": {"tickers": [ticker]}, "columns": ["close", "currency"]}).encode()
    req = urllib.request.Request(TV_SCAN_URL, data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as r:
            rows = json.load(r).get("data") or []
        close, currency = rows[0]["d"]
        if close is None or close <= 0:
            return None
        return Quote(float(close), None, currency)   # the scanner gives no trade time
    except Exception:
        return None


def any_quote(symbol: str) -> Quote | None:
    """Routes "tv:EXCHANGE:TICKER" to TradingView and everything else to Yahoo."""
    return tradingview_quote(symbol[3:]) if symbol.startswith("tv:") else yahoo_quote(symbol)


def source_url(symbol: str) -> str:
    if symbol.startswith("tv:"):
        return TV_PAGE.format(page=symbol[3:].replace(":", "-"))
    return SOURCE_PAGE.format(symbol=symbol)


def yahoo_quote(symbol: str, timeout: float = 8.0) -> Quote | None:
    """Latest price for one symbol, or None if it can't be had."""
    req = urllib.request.Request(CHART_URL.format(symbol=symbol), headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as r:
            meta = json.load(r)["chart"]["result"][0]["meta"]
        price = meta.get("regularMarketPrice")
        if price is None or price <= 0:
            return None
        t = meta.get("regularMarketTime")
        when = datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="seconds") if t else None
        return Quote(float(price), when, meta.get("currency"))
    except Exception:
        return None


def contract_months(today: date, n: int = CURVE_MONTHS) -> list[tuple[str, str, str]]:
    """The next n contract months after today's: [(YYYY-MM, month code, yy)]."""
    out, y, m = [], today.year, today.month
    for _ in range(n):
        m += 1
        if m > 12:
            y, m = y + 1, 1
        out.append((f"{y:04d}-{m:02d}", MONTH_CODES[m - 1], f"{y % 100:02d}"))
    return out


@dataclass
class LivePrices:
    base: SnapshotPrices
    base_eurusd: float
    fetch: Fetcher = any_quote
    today: Callable[[], date] = lambda: datetime.now(timezone.utc).date()
    prices: SnapshotPrices = None                     # what the model uses (base + live overlay)
    status: dict = field(default_factory=dict)        # what /api/prices reports
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def __post_init__(self):
        self.prices = self.base
        self.status = self._report(self.base, self.base_eurusd, {}, {}, None)

    def refresh(self) -> None:
        live_spot: dict[str, Quote] = {}
        for key, sym in SPOT_SYMBOLS.items():
            q = self.fetch(sym)
            if q is not None:
                live_spot[key] = q
        fx = live_spot["eurusd"].price if "eurusd" in live_spot else self.base_eurusd

        p = copy.deepcopy(self.base)
        for hub in ("hh", "ttf", "jkm"):
            q = live_spot.get(hub)
            if q is not None:
                p.spot_usd[hub] = self._usd(hub, q.price, fx)
                p.estimated_hubs.discard(hub)

        live_curve: dict[str, dict[str, Quote]] = {}
        for hub, pattern in CURVE_SYMBOL.items():
            if not pattern:
                continue
            for month, code, yy in contract_months(self.today()):
                q = self.fetch(pattern.format(code=code, yy=yy, yyyy=month[:4]))
                if q is not None:
                    p.curves.setdefault(hub, {})[month] = self._usd(hub, q.price, fx)
                    live_curve.setdefault(hub, {})[month] = q
            if hub in live_curve and hub == "jkm":
                p.estimated_hubs.discard("jkm")
        jkm_from_ttf = False
        if "jkm" not in live_curve and "ttf" in live_curve:
            spread = p.spot_usd["jkm"] - p.spot_usd["ttf"]
            for month in live_curve["ttf"]:
                p.curves.setdefault("jkm", {})[month] = p.curves["ttf"][month] + spread
            p.estimated_hubs.add("jkm")
            jkm_from_ttf = True
        p.as_of = "live" if live_spot or live_curve else self.base.as_of

        status = self._report(p, fx, live_spot, live_curve, datetime.now(timezone.utc))
        if jkm_from_ttf:
            status["curves_note"] = {"jkm": "estimate: live TTF curve plus today's JKM-TTF spread "
                                            f"(${spread:+.2f}/MMBtu); JKM futures quotes unavailable"}
            for m in live_curve["ttf"]:
                status["curves"]["jkm"][m]["source"] = "estimate"
        with self._lock:
            self.prices, self.status = p, status

    @staticmethod
    def _usd(hub: str, price: float, fx: float) -> float:
        return ttf_eur_mwh_to_usd_mmbtu(price, fx) if hub == "ttf" else price

    def _report(self, p: SnapshotPrices, fx: float, spot: dict, curve: dict, checked) -> dict:
        hubs = {}
        for hub in ("hh", "ttf", "jkm"):
            q = spot.get(hub)
            hubs[hub] = {
                "usd": round(p.spot_usd[hub], 3),
                "source": "live" if q else "snapshot",
                "quoted_at": q.when if q else None,
                "symbol": SPOT_SYMBOLS[hub] if q else None,
                "source_url": source_url(SPOT_SYMBOLS[hub]) if q else None,
                "estimate": hub in p.estimated_hubs,
            }
        if spot.get("ttf"):
            hubs["ttf"]["eur_mwh"] = round(spot["ttf"].price, 3)
        curves = {hub: {m: {"usd": round(v, 3), "source": "live" if m in curve.get(hub, {}) else "snapshot"}
                        for m, v in sorted(p.curves.get(hub, {}).items())}
                  for hub in ("hh", "ttf", "jkm")}
        return {
            "live": bool(spot or curve),
            "checked_at": checked.isoformat(timespec="seconds") if checked else None,
            "snapshot": self.base.as_of or None,
            "delay_note": "Free delayed futures quotes, about 10-15 minutes old" if (spot or curve) else None,
            "eurusd": {"value": round(fx, 4), "source": "live" if "eurusd" in spot else "snapshot"},
            "hubs": hubs,
            "curves": curves,
            "curves_note": None,
        }

    def snapshot(self) -> tuple[SnapshotPrices, dict]:
        with self._lock:
            return self.prices, self.status

    def start(self, every: float = REFRESH_SECONDS) -> threading.Thread:
        def loop():
            while True:
                try:
                    self.refresh()
                except Exception as e:   # never let a bad quote kill the API
                    print(f"live prices: refresh failed ({e}); keeping last prices")
                time.sleep(every)
        t = threading.Thread(target=loop, name="live-prices", daemon=True)
        t.start()
        return t


if __name__ == "__main__":
    # Quick check of every symbol: python3 -m backend.live_prices
    today = datetime.now(timezone.utc).date()
    syms = list(SPOT_SYMBOLS.values()) + [pat.format(code=c, yy=yy, yyyy=m[:4]) for pat in CURVE_SYMBOL.values() if pat
                                          for m, c, yy in contract_months(today)]
    for s in syms:
        q = any_quote(s)
        print(f"{s:12} " + (f"{q.price:>9.3f} {q.currency or '':4} {q.when}" if q else "     none"))

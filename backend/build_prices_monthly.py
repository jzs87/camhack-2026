"""Build data/prices_monthly.csv from free public data. Run on the Mac (needs internet):

    python3 -m backend.build_prices_monthly

Sources
  - Henry Hub and TTF: World Bank "Pink Sheet" monthly averages (Natural gas, US / Natural gas,
    Europe), in $/MMBtu. TTF is written back to EUR/MWh with that month's EURUSD, as the file
    format asks.
  - EURUSD: monthly average of daily closes (Yahoo Finance EURUSD=X).
  - Months after the World Bank file ends: monthly averages of daily front-month futures
    closes from Yahoo (NG=F, TTF=F).
  - JKM: no free monthly history. If data/jkm_monthly.csv exists (month, jkm_usd, source_url,
    e.g. copied from a JKM futures history page), it's used and jkm_estimate=false. Otherwise
    the World Bank "Liquefied natural gas, Japan" price is used as a stand-in, with
    jkm_estimate=true. That one is Japan's average import price, mostly oil-linked, so it
    lags spot JKM badly in 2021-22: fill data/jkm_monthly.csv for the history events.

Only standard library. If the download fails, pass a manually downloaded file:
    python3 -m backend.build_prices_monthly --xlsx ~/Downloads/CMO-Historical-Data-Monthly.xlsx
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import statistics
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from .live_prices import _ssl_context

ROOT = Path(__file__).resolve().parent.parent
WB_URL = ("https://thedocs.worldbank.org/en/doc/5d903e848db1d1b83e0ec8f744e55570-0350012021/"
          "related/CMO-Historical-Data-Monthly.xlsx")
WB_PAGE = "https://www.worldbank.org/en/research/commodity-markets"
FX_URL = "https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?interval=1d&range=10y"
# Months the World Bank file doesn't have yet (its public file can lag by a year or more):
# monthly averages of daily front-month futures closes. TTF=F is in EUR/MWh.
FUT_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1d&range=10y"
FUT_SYMBOLS = {"hh": "NG=F", "ttf_eur": "TTF=F"}
COLUMNS = {"hh": "Natural gas, US", "ttf": "Natural gas, Europe", "lng_japan": "Liquefied natural gas, Japan"}
DEFAULT_RANGES = ["2020-07:2026-12"]   # every month: the backtest needs the full history
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60, context=_ssl_context()) as r:
        return r.read()


# ---------- xlsx (stdlib only) ----------

def _col_index(ref: str) -> int:
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group():
        n = n * 26 + ord(ch) - 64
    return n - 1


def read_sheet(xlsx: bytes, name_hint: str = "Monthly Prices") -> list[list[str]]:
    z = zipfile.ZipFile(io.BytesIO(xlsx))
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter(f"{{{NS['m']}}}t")))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    target = {r.get("Id"): r.get("Target") for r in rels}
    sheet_path = None
    for s in wb.find("m:sheets", NS):
        if name_hint.lower() in s.get("name", "").lower():
            rid = s.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
            sheet_path = "xl/" + target[rid].lstrip("/").removeprefix("xl/")
            break
    if sheet_path is None:
        raise ValueError(f"no sheet named like {name_hint!r}")
    rows = []
    for row in ET.fromstring(z.read(sheet_path)).iter(f"{{{NS['m']}}}row"):
        vals: dict[int, str] = {}
        for c in row.findall("m:c", NS):
            v = c.find("m:v", NS)
            if v is None:
                isv = c.find("m:is", NS)
                text = "".join(t.text or "" for t in isv.iter(f"{{{NS['m']}}}t")) if isv is not None else ""
            else:
                text = shared[int(v.text)] if c.get("t") == "s" else v.text
            vals[_col_index(c.get("r"))] = text
        rows.append([vals.get(i, "") for i in range(max(vals) + 1)] if vals else [])
    return rows


def world_bank_monthly(rows: list[list[str]]) -> dict[str, dict[str, float]]:
    """{YYYY-MM: {"hh", "ttf", "lng_japan"}} in $/MMBtu from the Monthly Prices sheet."""
    header_i = next(i for i, r in enumerate(rows) if any(COLUMNS["hh"] in (c or "") for c in r))
    header = rows[header_i]
    col = {k: next(j for j, h in enumerate(header) if (h or "").strip().startswith(name))
           for k, name in COLUMNS.items()}
    out = {}
    for r in rows[header_i + 1:]:
        m = re.fullmatch(r"(\d{4})M(\d{2})", (r[0] if r else "").strip())
        if not m:
            continue
        vals = {}
        for k, j in col.items():
            try:
                vals[k] = float(r[j])
            except (IndexError, ValueError):
                pass
        if vals:
            out[f"{m.group(1)}-{m.group(2)}"] = vals
    return out


# ---------- EURUSD and JKM ----------

def monthly_mean(raw: bytes) -> dict[str, float]:
    """Monthly average of daily closes from a Yahoo chart response."""
    return eurusd_monthly(raw)


def eurusd_monthly(raw: bytes) -> dict[str, float]:
    res = json.loads(raw)["chart"]["result"][0]
    by = defaultdict(list)
    for t, c in zip(res["timestamp"], res["indicators"]["quote"][0]["close"]):
        if c:
            by[datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m")].append(c)
    return {m: statistics.mean(v) for m, v in by.items()}


def load_jkm(path: Path) -> dict[str, tuple[float, str]]:
    if not path.exists():
        return {}
    with path.open(newline="", encoding="utf-8") as f:
        return {r["month"]: (float(r["jkm_usd"]), r.get("source_url", "")) for r in csv.DictReader(f)}


def in_ranges(month: str, ranges: list[str]) -> bool:
    return any(a <= month <= b for a, b in (r.split(":") for r in ranges))


def build_rows(wb: dict, fx: dict, jkm: dict, ranges: list[str], fut: dict | None = None) -> list[dict]:
    """fut: {"hh": {YYYY-MM: usd}, "ttf_eur": {YYYY-MM: eur_mwh}} for months the World Bank lacks."""
    fut = fut or {}
    wb = {m: dict(v, _src="wb") for m, v in wb.items()}
    last_wb = max(wb) if wb else ""
    for m in set(fut.get("hh", {})) & set(fut.get("ttf_eur", {})):
        if m > last_wb and m in fx:
            wb[m] = {"hh": fut["hh"][m], "ttf": fut["ttf_eur"][m] * fx[m] / 3.412, "_src": "fut"}
    rows = []
    for month in sorted(wb):
        if not in_ranges(month, ranges) or month not in fx:
            continue
        v = wb[month]
        if "hh" not in v or "ttf" not in v:
            continue
        eurusd = fx[month]
        if month in jkm:
            jkm_usd, jkm_src, est = jkm[month][0], jkm[month][1], "false"
        elif "lng_japan" in v:
            jkm_usd, jkm_src, est = v["lng_japan"], "", "true"
        else:
            continue
        rows.append({
            "month": month,
            "hh_usd": round(v["hh"], 3),
            "ttf_eur_mwh": round(v["ttf"] * 3.412 / eurusd, 3),
            "eurusd": round(eurusd, 4),
            "jkm_usd": round(jkm_usd, 3),
            "jkm_estimate": est,
            "source_url": " ; ".join(u for u in (
                WB_PAGE if v["_src"] == "wb" else
                "https://finance.yahoo.com/quote/NG=F ; https://finance.yahoo.com/quote/TTF=F",
                "https://finance.yahoo.com/quote/EURUSD=X", jkm_src) if u),
        })
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", help="a downloaded CMO-Historical-Data-Monthly.xlsx (else download it)")
    ap.add_argument("--range", action="append", help="YYYY-MM:YYYY-MM, repeatable (default: "
                    + ", ".join(DEFAULT_RANGES) + ")")
    ap.add_argument("--out", default=str(ROOT / "data" / "prices_monthly.csv"))
    args = ap.parse_args()

    xlsx = Path(args.xlsx).expanduser().read_bytes() if args.xlsx else _get(WB_URL)
    wb = world_bank_monthly(read_sheet(xlsx))
    fx = eurusd_monthly(_get(FX_URL))
    jkm = load_jkm(ROOT / "data" / "jkm_monthly.csv")
    fut = {}
    for k, sym in FUT_SYMBOLS.items():
        try:
            fut[k] = monthly_mean(_get(FUT_URL.format(symbol=sym)))
        except Exception as e:
            print(f"couldn't fetch {sym} history ({e}); months after {max(wb)} will be missing")
    rows = build_rows(wb, fx, jkm, args.range or DEFAULT_RANGES, fut)
    with open(args.out, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    est = sum(r["jkm_estimate"] == "true" for r in rows)
    print(f"wrote {len(rows)} months to {args.out} ({rows[0]['month']} to {rows[-1]['month']}); "
          f"JKM from jkm_monthly.csv: {len(rows) - est}, Japan LNG stand-in (estimate): {est}")
    for r in rows:
        print(f"  {r['month']}  HH {r['hh_usd']:6.2f}  TTF EUR {r['ttf_eur_mwh']:7.2f}  "
              f"FX {r['eurusd']:.4f}  JKM {r['jkm_usd']:6.2f}{' (est)' if r['jkm_estimate'] == 'true' else ''}")


if __name__ == "__main__":
    main()

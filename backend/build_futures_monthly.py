"""Build data/futures_monthly.csv: the futures prices traders could see when each month's ships loaded.
Run on the Mac (needs internet; Yahoo blocks the cloud):

    python3 -m backend.build_futures_monthly

For each month: the average of daily closes of the front-month futures contract during that month,
from Yahoo Finance (NG=F for Henry Hub in $/MMBtu, TTF=F in EUR/MWh, EURUSD=X). During a month the
front contract is next month's delivery, which is about when a US cargo loading that month arrives.
The history view uses these, not the realised arrival-month prices, for its "without hindsight" total.
JKM needs no fetch: data/jkm_monthly.csv already holds month-end closes of the front JKM contract.

Only standard library.
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path

from .build_prices_monthly import _get, monthly_mean

ROOT = Path(__file__).resolve().parent.parent
URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1d&range={rng}"
SYMBOLS = {"hh_fut_usd": "NG=F", "ttf_fut_eur_mwh": "TTF=F", "eurusd": "EURUSD=X"}
SOURCE = ("https://finance.yahoo.com/quote/NG=F ; https://finance.yahoo.com/quote/TTF=F ; "
          "https://finance.yahoo.com/quote/EURUSD=X (monthly average of daily front-month closes)")


def fetch(symbol: str) -> dict[str, float]:
    last = None
    for rng in ("10y", "max"):
        try:
            out = monthly_mean(_get(URL.format(symbol=symbol, rng=rng)))
            if out and min(out) <= "2021-01":
                return out
            last = out
        except Exception as e:  # try the wider range once
            last = last or {}
            print(f"  {symbol} range={rng}: {e}")
    return last or {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="start", default="2020-07")
    ap.add_argument("--out", default=str(ROOT / "data" / "futures_monthly.csv"))
    args = ap.parse_args()
    got = {}
    for col, sym in SYMBOLS.items():
        got[col] = fetch(sym)
        print(f"{sym}: {len(got[col])} months" + (f" ({min(got[col])} to {max(got[col])})" if got[col] else ""))
    months = sorted(m for m in set.intersection(*(set(v) for v in got.values())) if m >= args.start)
    if not months:
        raise SystemExit("no months with all three prices; nothing written")
    with open(args.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["month", *SYMBOLS, "source_url"])
        for m in months:
            w.writerow([m, round(got["hh_fut_usd"][m], 3), round(got["ttf_fut_eur_mwh"][m], 3),
                        round(got["eurusd"][m], 4), SOURCE])
    print(f"wrote {len(months)} months to {args.out} ({months[0]} to {months[-1]})")
    for m in months:
        if "2021-10" <= m <= "2022-12" or m >= "2026-01":
            print(f"  {m}  HH fut {got['hh_fut_usd'][m]:6.2f}  TTF fut EUR {got['ttf_fut_eur_mwh'][m]:7.2f}")


if __name__ == "__main__":
    main()

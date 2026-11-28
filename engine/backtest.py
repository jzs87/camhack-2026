"""Backtest: does the model's Europe-vs-Asia call line up with where US LNG actually went?

For every month with both prices (data/prices_monthly.csv) and DOE flows
(data/doe_flows_monthly.csv) we run the same netback model as the live map, for a US Gulf
cargo loading mid-month with that month's prices and route states, and compare:

  model gap      = netback to Europe - netback to Asia ($/MMBtu; > 0 means "send it to Europe")
  Europe share   = Europe's share of US LNG sent to Europe + Asia (DOE, by volume)

Headline numbers:
  - correlation between the model gap and Europe's share (same month, and with flows 1-3 months later)
  - direction hit rate: in months where the model gap moved by more than NOISE $/MMBtu, how often
    Europe's share moved the same way that month, and separately the month after (chance = 50%)
  - in months the model picked Europe vs Asia, Europe's average share

All of it is an estimate (monthly average prices, realised arrival-month prices instead of the
forward curve, most US LNG on long-term contracts), and the output says so.

Run (needs data/prices_monthly.csv, built on the Mac):  python3 -m engine.backtest
Writes data/backtest.json, which GET /api/backtest serves.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from . import routes as R
from .events import DATA, load_flows, model_month
from .netback import Params
from .prices import MonthlyPrices

NOISE = 0.25          # $/MMBtu: smaller month-to-month moves in the gap don't count as a signal
LAGS = (0, 1, 2, 3)   # months by which flows may trail the price signal


def _corr(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 6:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    sx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    sy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if sx == 0 or sy == 0:
        return None
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / (sx * sy)


def europe_share(month_flows: dict | None) -> float | None:
    if not month_flows:
        return None
    eu, asia = month_flows["bcf"].get("Europe", 0.0), month_flows["bcf"].get("Asia", 0.0)
    return eu / (eu + asia) if eu + asia > 0 else None


def run(data_dir: Path = DATA, params: Params | None = None) -> dict | None:
    prices_path = data_dir / "prices_monthly.csv"
    if not prices_path.exists():
        return None
    params = params or Params()
    prices = MonthlyPrices.from_csv(prices_path)
    flows = load_flows(data_dir / "doe_flows_monthly.csv")
    status = R.load_status_table(data_dir / "route_status.csv")

    rows = []
    for m in prices.months():
        share = europe_share(flows.get(m))
        if share is None:
            continue
        mm = model_month(m, prices, status, params)
        nb = mm["netback"]
        if "Europe" not in nb or "Asia" not in nb:
            continue
        q = prices.rows[m]
        rows.append({"month": m, "gap": round(nb["Europe"] - nb["Asia"], 3), "model_best": mm["best"],
                     "spread": round(q["ttf"].price - q["jkm"].price, 3),
                     "europe_share": round(share, 4), "jkm_estimated": prices.rows[m]["jkm"].estimate})
    if len(rows) < 6:
        return None

    gaps = [r["gap"] for r in rows]
    shares = [r["europe_share"] for r in rows]

    def corr_by_lag(signal):
        out = {}
        for lag in LAGS:
            c = _corr(signal[:len(signal) - lag] if lag else signal, shares[lag:])
            out[str(lag)] = round(c, 3) if c is not None else None
        return out

    corr = corr_by_lag(gaps)
    # Baseline: the raw price spread (TTF - JKM, same month), no shipping, routes or timing.
    spreads = [r["spread"] for r in rows]
    base_corr = corr_by_lag(spreads)

    # Direction: when the gap moves clearly, does Europe's share move the same way? Same month and
    # next month are scored separately, each against a 50% coin flip (counting "either month" as a
    # hit would let chance alone score about 75%).
    same_month = next_month = signals = signals_next = 0
    for i in range(1, len(rows)):
        dg = gaps[i] - gaps[i - 1]
        if abs(dg) < NOISE:
            continue
        signals += 1
        same_month += (shares[i] - shares[i - 1]) * dg > 0
        if i + 1 < len(rows):
            signals_next += 1
            next_month += (shares[i + 1] - shares[i]) * dg > 0

    def avg_share(dest, key="model_best"):
        s = [r["europe_share"] for r in rows if r[key] == dest]
        return round(sum(s) / len(s), 4) if s else None

    for r in rows:
        r["spread_best"] = "Europe" if r["spread"] > 0 else "Asia"

    best_lag = max((k for k in corr if corr[k] is not None), key=lambda k: corr[k], default=None)
    return {
        "months": [rows[0]["month"], rows[-1]["month"]], "n_months": len(rows),
        "correlation_by_lag": corr, "best_lag_months": int(best_lag) if best_lag is not None else None,
        "direction": {"signals": signals, "same_month": same_month,
                      "same_month_rate": round(same_month / signals, 3) if signals else None,
                      "signals_next": signals_next, "next_month": next_month,
                      "next_month_rate": round(next_month / signals_next, 3) if signals_next else None,
                      "chance": 0.5, "noise_usd_mmbtu": NOISE},
        "europe_share_when_model_picks": {"Europe": avg_share("Europe"), "Asia": avg_share("Asia")},
        "months_model_picked": {"Europe": sum(r["model_best"] == "Europe" for r in rows),
                                "Asia": sum(r["model_best"] == "Asia" for r in rows)},
        "baseline_raw_spread": {
            "what": "TTF - JKM, same month: prices only, no shipping cost, routes or voyage time",
            "correlation_by_lag": base_corr,
            "europe_share_when_it_picks": {"Europe": avg_share("Europe", "spread_best"),
                                           "Asia": avg_share("Asia", "spread_best")},
            "months_picked": {"Europe": sum(r["spread_best"] == "Europe" for r in rows),
                              "Asia": sum(r["spread_best"] == "Asia" for r in rows)}},
        "rows": rows,
        "estimated": True,
        "method": ("Monthly netback model (same as the live map) vs DOE US LNG exports by destination. "
                   "Europe share = Europe / (Europe + Asia) by volume. Monthly average prices; realised "
                   "arrival-month prices stand in for the forward curve; most US LNG is on long-term contracts."),
        "sources": ["data/prices_monthly.csv", "data/doe_flows_monthly.csv"],
    }


def summary(res: dict) -> str:
    d, c = res["direction"], res["correlation_by_lag"]
    lines = [f"Backtest {res['months'][0]} to {res['months'][1]} ({res['n_months']} months)",
             "Correlation, model gap (Europe - Asia netback) vs Europe's share of US LNG:"]
    lines += [f"  flows {k} month(s) later: {v}" for k, v in c.items()]
    if d["same_month_rate"] is not None:
        lines.append(f"Direction, clear moves in the gap (> ${d['noise_usd_mmbtu']}/MMBtu), chance = 50%: "
                     f"same month {d['same_month']}/{d['signals']} ({d['same_month_rate']:.0%}), "
                     f"next month {d['next_month']}/{d['signals_next']} ({(d['next_month_rate'] or 0):.0%})")
    e = res["europe_share_when_model_picks"]
    lines.append(f"Europe's average share when the model picked Europe: {e['Europe']}, Asia: {e['Asia']} "
                 f"({res['months_model_picked']['Europe']} vs {res['months_model_picked']['Asia']} months)")
    b = res["baseline_raw_spread"]
    lines.append("Baseline, raw price spread only (TTF - JKM): correlation by lag "
                 + ", ".join(f"{k}: {v}" for k, v in b["correlation_by_lag"].items())
                 + f"; Europe share when it picked Europe {b['europe_share_when_it_picks']['Europe']}, "
                   f"Asia {b['europe_share_when_it_picks']['Asia']} "
                   f"({b['months_picked']['Europe']} vs {b['months_picked']['Asia']} months)")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    res = run()
    if res is None:
        print("Not enough data: needs data/prices_monthly.csv (python3 -m backend.build_prices_monthly) "
              "and data/doe_flows_monthly.csv")
        return 1
    (DATA / "backtest.json").write_text(json.dumps(res, indent=1))
    print(summary(res))
    print(f"\nWrote {DATA / 'backtest.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

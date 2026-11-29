"""Contract pricing: what is the right to change a cargo's destination worth?

A US cargo sold to a fixed destination (Europe or Asia) can carry a diversion right: at loading, the
holder may send it to the other market instead. This module prices that right from the model's own
month-by-month netbacks (the same model and data as the backtest and the history views), 2021 onwards.

For every month we know:
  - realised netbacks: what a cargo actually earned in Europe and in Asia (arrival-month prices)
  - netbacks on the prices known at loading: futures where data/futures_monthly.csv has them
    (FuturesKnownPrices, as in advanced pricing), else loading-month prices

Exercise rule (no hindsight): divert when the prices known at loading say the other market pays more.
Scored on what the cargo really earned, so a wrong call is a loss.

  fair premium      = average value of the right per cargo = mean over months of the realised gain when
                      the rule says divert (can be negative), 0 otherwise. What a buyer should pay a
                      seller (or be paid) for a destination-free cargo.
  hindsight value   = mean of max(0, realised gap): the most the right could ever be worth (upper bound).
  break fee         = average realised gain in the months the rule diverts: what the holder typically
                      gives up if the right is taken away, a fair fee for cancelling a diversion.
  profit share      = the fair premium split 50/50 when buyer and seller share each diversion's gain.

Everything is an estimate: monthly average prices, a standard 3.6m MMBtu cargo, one cargo a month.
"""
from __future__ import annotations

from pathlib import Path
from statistics import median

from . import routes as R
from .events import DATA, model_month
from .netback import Params
from .prices import FuturesKnownPrices, MonthlyPrices

START = "2021-01"
OTHER = {"Europe": "Asia", "Asia": "Europe"}


def monthly_rows(data_dir: Path = DATA, params: Params | None = None, start: str = START) -> list[dict]:
    """Per month: realised and known-at-loading netbacks to Europe and Asia ($/MMBtu)."""
    params = params or Params()
    prices_path = data_dir / "prices_monthly.csv"
    if not prices_path.exists():
        return []
    prices = MonthlyPrices.from_csv(prices_path)
    status = R.load_status_table(data_dir / "route_status.csv")
    fut_path = data_dir / "futures_monthly.csv"
    futs = FuturesKnownPrices.load_futures(fut_path) if fut_path.exists() else None
    fprices = FuturesKnownPrices(prices.rows, futs) if futs else None
    rows = []
    for m in prices.months():
        if m < start:
            continue
        mm = model_month(m, prices, status, params)
        real = mm["netback"]
        known = model_month(m, fprices, status, params)["netback"] if fprices else mm["netback_spot"]
        if not ({"Europe", "Asia"} <= real.keys() and {"Europe", "Asia"} <= known.keys()):
            continue
        rows.append({"month": m, "real": {d: real[d] for d in ("Europe", "Asia")},
                     "known": {d: known[d] for d in ("Europe", "Asia")},
                     "basis": "futures" if fprices else "loading_month"})
    return rows


def price_right(rows: list[dict], fixed: str, cargo_mmbtu: float) -> dict | None:
    """Value of the right to divert a cargo whose contract destination is `fixed`."""
    other = OTHER[fixed]
    vals, used, hind = [], [], []
    by_year: dict[str, list[float]] = {}
    for r in rows:
        real_gain = r["real"][other] - r["real"][fixed]          # $/MMBtu if it went to the other market
        divert = r["known"][other] > r["known"][fixed]           # what a trader could see at loading
        v = real_gain if divert else 0.0
        vals.append(v)
        hind.append(max(0.0, real_gain))
        if divert:
            used.append(real_gain)
        by_year.setdefault(r["month"][:4], []).append(v)
    if not vals:
        return None
    usd = lambda x: round(x * cargo_mmbtu)
    lo, hi = _block_bootstrap(vals)
    calm = [v for r, v in zip(rows, vals) if not r["month"].startswith("2022")]
    mean = sum(vals) / len(vals)
    used_mean = sum(used) / len(used) if used else 0.0
    return {
        "fixed": fixed, "divert_to": other, "months": len(vals),
        "fair_premium_mmbtu": round(mean, 3), "fair_premium_usd": usd(mean),
        "hindsight_mmbtu": round(sum(hind) / len(hind), 3), "hindsight_usd": usd(sum(hind) / len(hind)),
        "months_used": len(used), "share_used": round(len(used) / len(vals), 3),
        "months_used_wrong": sum(1 for g in used if g < 0),
        "break_fee_mmbtu": round(used_mean, 3), "break_fee_usd": usd(used_mean),
        "median_gain_used_usd": usd(median(used)) if used else 0,
        "worst_month_usd": usd(min(used)) if used else 0,
        "best_month_usd": usd(max(used)) if used else 0,
        "profit_share_50_usd": usd(mean / 2),
        "by_year_usd": {y: usd(sum(v) / len(v)) for y, v in sorted(by_year.items())},
        "range_90_usd": [usd(lo), usd(hi)],
        "ex_2022_usd": usd(sum(calm) / len(calm)) if calm else None,
    }


def _block_bootstrap(vals: list[float], block: int = 6, n: int = 2000, seed: int = 1) -> tuple[float, float]:
    """5th and 95th percentile of the mean, resampling runs of `block` months (prices move in
    spells, so single months are not independent). Fixed seed: same answer every run."""
    import random
    if len(vals) < block * 2:
        m = sum(vals) / len(vals) if vals else 0.0
        return m, m
    rng = random.Random(seed)
    starts = range(len(vals) - block + 1)
    means = []
    for _ in range(n):
        draw: list[float] = []
        while len(draw) < len(vals):
            i = rng.choice(starts)
            draw.extend(vals[i:i + block])
        draw = draw[:len(vals)]
        means.append(sum(draw) / len(draw))
    means.sort()
    return means[int(0.05 * n)], means[int(0.95 * n) - 1]


HORIZONS = (1, 3, 6, 12)


def _forward(gaps: list[float], gap: float, h: int) -> float | None:
    """Average of max(0, gap + d) over every real h-month change d in the gap series. Uses the actual
    moves rather than a bell curve, so fat tails (2022) and the gap's habit of closing again (mean
    reversion) are both kept. $/MMBtu, undiscounted."""
    moves = [b - a for a, b in zip(gaps, gaps[h:])]
    if len(moves) < 12:
        return None
    return sum(max(0.0, gap + d) for d in moves) / len(moves)


def forward_prices(rows: list[dict], gap, cargo_mmbtu: float, recent: int = 36) -> dict | None:
    """Today's price of a switch clause for a cargo loading 1-12 months ahead.

    `gap` is the Europe-minus-Asia netback the live model expects for a cargo loading at each horizon
    (one number per HORIZONS entry, from the futures curves, routes and chokepoints), or one number for
    all. Around that expected gap we replay every real move the gap made over the same number of
    months, from two histories: the last `recent` months (calm markets) and the whole period since
    2021 (including the 2022 crisis)."""
    hist = [r["known"]["Europe"] - r["known"]["Asia"] for r in rows]
    if len(hist) < recent:
        return None
    gaps = list(gap) if isinstance(gap, (list, tuple)) else [gap] * len(HORIZONS)
    usd = lambda v: None if v is None else round(v * cargo_mmbtu)
    out = {"horizons": list(HORIZONS), "recent_months": recent, "gap_mmbtu": [round(g, 3) for g in gaps]}
    for key, series in (("calm", hist[-recent:]), ("with_crises", hist)):
        out[key] = {"fixed_asia_usd": [usd(_forward(series, g, h)) for g, h in zip(gaps, HORIZONS)],
                    "fixed_europe_usd": [usd(_forward(series, -g, h)) for g, h in zip(gaps, HORIZONS)]}
    return out


def ship_clause(rows: list[dict], fixed: str, gap_now: float, days: float, cargo_mmbtu: float,
                recent: int = 36) -> dict | None:
    """Value of a switch clause on one ship's cargo, right now.

    fixed:   the market the cargo is heading to (its contract destination)
    gap_now: other market minus `fixed`, $/MMBtu, for this ship from where it is now (remaining voyage)
    days:    days until it arrives, i.e. how long the price gap can still move before the cargo is sold
    The clause is worth max(0, gap) if used today, plus the chance the gap moves its way before arrival:
    every real 1-month move of the gap, scaled to the days left (square root of time), calm (last
    `recent` months) and since 2021 (with the 2022 shock)."""
    if fixed not in OTHER:
        return None
    hist = [r["known"]["Europe"] - r["known"]["Asia"] for r in rows]
    if fixed == "Europe":
        hist = [-g for g in hist]                    # we want the other market minus the fixed one
    if len(hist) < recent + 1:
        return None
    k = max(days, 1.0) / 30.44
    def val(series):
        moves = [b - a for a, b in zip(series, series[1:])]
        return sum(max(0.0, gap_now + d * k ** 0.5) for d in moves) / len(moves)
    usd = lambda v: round(v * cargo_mmbtu)
    return {"fixed": fixed, "switch_to": OTHER[fixed], "days_left": round(days, 1),
            "gap_mmbtu": round(gap_now, 3), "use_now_usd": usd(max(0.0, gap_now)),
            "calm_usd": usd(val(hist[-(recent + 1):])), "with_crises_usd": usd(val(hist)),
            "cargo_mmbtu": round(cargo_mmbtu), "estimated": True}


def price_contracts(data_dir: Path = DATA, params: Params | None = None, today_gap: float | None = None) -> dict | None:
    """Both contract directions, plus today's value of the right from the live model (if given)."""
    params = params or Params()
    rows = monthly_rows(data_dir, params)
    if len(rows) < 6:
        return None
    out = {
        "from": rows[0]["month"], "to": rows[-1]["month"], "cargo_mmbtu": params.cargo_mmbtu,
        "basis": rows[0]["basis"],
        "fixed_asia": price_right(rows, "Asia", params.cargo_mmbtu),
        "fixed_europe": price_right(rows, "Europe", params.cargo_mmbtu),
        "estimated": True,
        "method": ("Right to divert at loading, exercised when the prices known at loading "
                   + ("(futures)" if rows[0]["basis"] == "futures" else "(loading-month prices)")
                   + " favour the other market, scored on realised arrival prices. Monthly averages, "
                   "standard 3.6m MMBtu cargo, same netback model as the live map."),
    }
    if today_gap is not None:      # Europe minus Asia netback today, $/MMBtu
        out["forward"] = forward_prices(rows, today_gap, params.cargo_mmbtu)
        out["today"] = {"gap_mmbtu": round(today_gap, 3),
                        "fixed_asia_usd": round(max(0.0, today_gap) * params.cargo_mmbtu),
                        "fixed_europe_usd": round(max(0.0, -today_gap) * params.cargo_mmbtu)}
    return out


if __name__ == "__main__":
    import json
    print(json.dumps(price_contracts(), indent=1))

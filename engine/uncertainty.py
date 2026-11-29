"""Price risk and the value of waiting (advanced pricing, PRICING=advanced).

Futures prices are the best price you can lock in today, but the Europe-Asia gap keeps moving after a
cargo loads. This module asks two questions with a Monte Carlo over real price moves:

1. How likely is it that the other destination pays more by the time the cargo arrives?
2. Would it pay to wait `d` days before choosing (floating near the terminal, then sailing to whichever
   destination is better)? Waiting buys information but costs charter, boil-off and interest.

How the simulation works (no invented volatility):
  - The moves are the real month-on-month changes in the JKM - TTF spread over the last three years
    (the same history as the "flip risk" figure), with their average removed so we don't bet on a trend.
  - A path over `d` days adds up whole-month moves drawn at random from that history (bootstrap), plus
    one more move scaled by the square root of the part-month that's left.
  - Only the spread is simulated: the destination choice depends on Asia vs Europe, not the price level.
  - Value of waiting d days = average over paths of the better destination's netback after the move,
    minus the better netback today, minus the cost of waiting d days. A positive number means waiting
    beats choosing now.
Everything here is an estimate, and labelled as one.
"""
from __future__ import annotations

import random
import statistics

from .netback import Option, Params, best, best_by_dest

DAYS_PER_MONTH = 30.4
HORIZONS = (7, 14, 30)        # days of waiting to test (one, two and four weeks)
SAMPLES = 5000
SEED = 7                      # fixed, so the API gives the same answer on every call


def wait_cost_per_day(price: float, p: Params) -> float:
    """$/MMBtu per day spent waiting with a full ship: charter, boil-off and the interest on revenue
    that now arrives a day later. Uses the model's own parameters."""
    charter = p.charter_per_day / p.cargo_mmbtu
    boiloff = p.boiloff_per_day * price
    interest = price * p.cost_of_capital / 365
    return charter + boiloff + interest


def _path(changes: list[float], days: float, rng: random.Random) -> float:
    months = days / DAYS_PER_MONTH
    whole = int(months)
    move = sum(rng.choice(changes) for _ in range(whole))
    frac = months - whole
    if frac > 0:
        move += rng.choice(changes) * frac ** 0.5
    return move


def value_of_waiting(options: list[Option], spread_changes: list[float], params: Params | None = None,
                     horizons: tuple = HORIZONS, samples: int = SAMPLES, seed: int = SEED) -> dict | None:
    """Monte Carlo on real JKM-TTF moves. `spread_changes` = monthly changes in JKM - TTF ($/MMBtu).
    Returns None when there aren't two reachable destinations or enough price history."""
    p = params or Params()
    b, by = best(options), best_by_dest(options)
    if not b or "Europe" not in by or "Asia" not in by or len(spread_changes) < 6:
        return None
    mean = statistics.fmean(spread_changes)
    changes = [c - mean for c in spread_changes]          # no drift: only the size of the moves counts
    eu, asia = by["Europe"], by["Asia"]
    # A JKM move reaches the Asia netback after boil-off on the way.
    asia_share = 1 - (asia.boiloff_pct or 0) / 100
    now = max(eu.netback, asia.netback)
    other = asia if b.dest == "Europe" else eu
    sign = 1 if other is asia else -1                     # a rising spread helps Asia

    rng = random.Random(seed)
    # 1. Chance the other destination ends up paying more by arrival
    flips = sum(1 for _ in range(samples)
                if (other.netback + sign * asia_share * _path(changes, other.days, rng)) > b.netback)

    # 2. Value of waiting d days before choosing
    per_day = wait_cost_per_day(b.price_arrival or b.price_spot or 0.0, p)
    rows = []
    for d in horizons:
        total = 0.0
        for _ in range(samples):
            move = asia_share * _path(changes, d, rng)
            total += max(eu.netback, asia.netback + move)
        option = total / samples - now                    # what the information is worth
        cost = per_day * d
        net = option - cost
        rows.append({"days": d, "information_value": round(option, 3), "wait_cost": round(cost, 3),
                     "net_value": round(net, 3), "net_value_usd": round(net * p.cargo_mmbtu)})

    top = max(rows, key=lambda r: r["net_value"])
    if top["net_value"] > 0:
        verdict = (f"Waiting {top['days']} days before choosing is worth about ${top['net_value']:.2f}/MMBtu "
                   f"(${top['net_value_usd'] / 1e6:.1f}m on this cargo): the gap is small and moves a lot.")
    else:
        verdict = (f"Choose now: the {b.dest} lead of ${b.netback - other.netback:.2f}/MMBtu is big enough "
                   f"that waiting costs more than the information is worth.")
    return {
        "best": b.dest, "other": other.dest, "gap": round(b.netback - other.netback, 3),
        "flip_probability": round(flips / samples, 3),
        "wait_cost_per_day": round(per_day, 4),
        "horizons": rows,
        "verdict": verdict,
        "samples": samples, "history_months": len(spread_changes) + 1,
        "spread_vol_month": round(statistics.stdev(changes), 3),
        "estimated": True,
        "method": (f"Monte Carlo: {samples:,} paths of the JKM-TTF spread built from its real month-on-month "
                   "changes over the last 3 years (trend removed). Waiting costs charter, boil-off and "
                   "interest at the model's settings."),
    }

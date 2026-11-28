"""Print today's netbacks under a few route scenarios.

Run from the repo root:  python -m engine.demo
"""
from datetime import date
from pathlib import Path

from .netback import Params, evaluate, out_of_sync
from .prices import SnapshotPrices

DATA = Path(__file__).resolve().parent.parent / "data" / "market_data_2026-11-28.json"

SCENARIOS = {
    "All routes open": {},
    "Panama closed": {"panama": "closed"},
    "Panama and Suez closed": {"panama": "closed", "suez": "closed"},
    "Hormuz closed (Qatar)": {"hormuz": "closed"},
}


def show(origin, states, prices, load_day, params):
    opts = evaluate(origin, load_day, states, prices, params)
    print(f"  {'dest':7} {'route':7} {'days':>5} {'cost $m':>8} {'boiloff':>8} "
          f"{'nb spot':>8} {'nb arrival':>10}")
    for o in opts:
        if not o.available:
            print(f"  {o.dest:7} {o.route:7}  closed ({', '.join(o.closed_by)})")
            continue
        print(f"  {o.dest:7} {o.route:7} {o.days:5.1f} {o.voyage_cost_usd/1e6:8.2f} "
              f"{o.boiloff_pct:7.2f}% {o.netback_spot:8.2f} {o.netback:10.2f}"
              f"{'   <- best' if o.rank == 1 else ''}")
    oos = out_of_sync(opts)
    if oos:
        print(f"  OUT OF SYNC: today's prices say {oos['spot_pick']}, arrival prices say "
              f"{oos['arrival_pick']} (+${oos['extra_usd_mmbtu']:.2f}/MMBtu)")


def main():
    prices = SnapshotPrices.from_market_json(DATA)
    load_day = date(2026, 11, 28)
    params = Params()
    print(f"Prices ($/MMBtu, from {prices.as_of}): "
          + ", ".join(f"{k.upper()} {v:.2f}" for k, v in prices.spot_usd.items()))
    print("No TTF/JKM forward curves yet, so arrival prices = spot (flagged). Netbacks in $/MMBtu.\n")
    for name, states in SCENARIOS.items():
        origin = "qatar" if "Hormuz" in name else "us_gulf"
        print(f"{name}  [{origin}]")
        show(origin, states, prices, load_day, params)
        print()
    print("Freight spike to $161,750/day (2026 Hormuz-shock Atlantic rate), all routes open  [us_gulf]")
    show("us_gulf", {}, prices, load_day, params.with_(charter_per_day=161_750))


if __name__ == "__main__":
    main()

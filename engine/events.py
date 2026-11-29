"""History events: when did the price gap open, when did cargoes follow, and why the lag?

Builds the JSON for GET /api/events/{id} (see the build plan's contract) from:
  data/prices_monthly.csv      month, hh_usd, ttf_eur_mwh, eurusd, jkm_usd, jkm_estimate, source_url
  data/doe_flows_monthly.csv   month, region, bcf, cargoes, spot_share, source_url
  data/route_status.csv        chokepoint, state, start_date, end_date, note, source_url (optional)

Method (all of it is an estimate, and the output says so):
  1. Each month, run the netback model for a US Gulf cargo loading mid-month, with that
     month's average prices and the route states on that date. "Arrival" prices are the
     realised arrival-month average, a stand-in for the forward curve we don't have.
  2. gap_opened = first month the model's pick switches away from where it started and
     stays switched for PERSIST_MONTHS.
  3. flows_shifted = first month, from gap_opened on, that the new destination's share of
     US LNG exports crosses the midpoint between its average before and after gap_opened.
  4. lag_months = flows_shifted - gap_opened.
  5. gap = average, over the lag months, of (model pick's netback - flow-weighted netback of
     where cargoes actually went), in $/MMBtu. gap_total_usd = gap x cargo size x cargoes.
  6. The lag is split across reasons by a simple, stated rule: the first
     DECISION_LAG_MONTHS go to decision lag; the rest splits between contracts and other
     frictions by the spot share of cargoes that period. Each reason's $ effect is its share
     of the gap. A route-constraint $ effect is added when closing routes made the gap bigger.

Build the JSON files:  python -m engine.events build  (writes data/events/<id>.json)
"""
from __future__ import annotations

import csv
import json
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from . import routes as R
from .netback import Params, best, best_by_dest, evaluate
from .prices import FuturesKnownPrices, MonthlyPrices

DATA = Path(__file__).resolve().parent.parent / "data"
ORIGIN = "us_gulf"
PERSIST_MONTHS = 2
DECISION_LAG_MONTHS = 1.0     # cargoes are typically sold 1-3 months before loading; we use the low end
REGIONS = ("Europe", "Asia", "Egypt", "Other")


@dataclass(frozen=True)
class EventSpec:
    id: str
    title: str
    start: str          # YYYY-MM
    end: str | None     # YYYY-MM, None = latest month with prices
    sources: tuple[str, ...] = ()
    analysis_from: str | None = None   # months before this are shown for context but not analysed


EVENTS = {
    # Starts mid-2021: Asia was the clear pick then, before TTF's climb. (From Jan 2021 the
    # winter-2020/21 Asian spike and month-to-month JKM noise produce a spurious early switch.)
    "2022": EventSpec("2022", "2022 European energy crisis", "2021-06", "2022-12",
                      ("https://www.eia.gov/todayinenergy/detail.php?id=55920",)),
    # The model already favoured Asia (slightly) before the war, so there is no clean switch to find
    # from Oct 2025. The crisis starts when Iran closes Hormuz on 28 Feb 2026: we show the months
    # before for context and look for the switch from Mar 2026 on.
    # Ends Oct 2026: Nov 2026 is left out of the replay.
    "2026": EventSpec("2026", "2026 Strait of Hormuz closure", "2025-12", "2026-10",
                      ("https://www.lloydslist.com/LL1156506/LNG-shipping-spot-rates-post-record-rise-as-war-fallout-mounts",
                       "https://www.energy.gov/node/4861022",
                       "https://en.wikipedia.org/wiki/2026_Strait_of_Hormuz_campaign"),
                      analysis_from="2026-03"),
}


# ---------- loading ----------

def _region(raw: str) -> str:
    r = (raw or "").strip().lower()
    if "europe" in r or r in ("eu", "turkey", "turkiye"):
        return "Europe"
    if "asia" in r or r in ("japan", "korea", "china", "taiwan", "india"):
        return "Asia"
    if "egypt" in r:
        return "Egypt"
    return "Other"


def load_flows(path: Path) -> dict[str, dict]:
    """month -> {"bcf": {region: bcf}, "cargoes": int|None, "spot_share": float|None}"""
    out: dict[str, dict] = {}
    if not path.exists():
        return out
    with path.open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            m = out.setdefault(r["month"], {"bcf": {}, "cargoes": None, "spot_share": None})
            reg = _region(r.get("region", ""))
            m["bcf"][reg] = m["bcf"].get(reg, 0.0) + float(r.get("bcf") or 0)
            if r.get("cargoes"):
                m["cargoes"] = (m["cargoes"] or 0) + int(float(r["cargoes"]))
            if r.get("spot_share"):
                m["spot_share"] = float(r["spot_share"])
    return out


def shares(month_flows: dict | None) -> dict[str, float] | None:
    if not month_flows:
        return None
    total = sum(month_flows["bcf"].values())
    if total <= 0:
        return None
    return {reg: round(month_flows["bcf"].get(reg, 0.0) / total, 4) for reg in REGIONS}


def month_range(start: str, end: str) -> list[str]:
    y, m = map(int, start.split("-"))
    ey, em = map(int, end.split("-"))
    out = []
    while (y, m) <= (ey, em):
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def months_between(a: str, b: str) -> int:
    ay, am = map(int, a.split("-"))
    by, bm = map(int, b.split("-"))
    return (by - ay) * 12 + (bm - am)


def mid(month: str) -> date:
    y, m = map(int, month.split("-"))
    return date(y, m, 15)


# ---------- the analysis ----------

def model_month(month: str, prices: MonthlyPrices, status_table: list[dict], params: Params,
                all_open: bool = False) -> dict:
    states = R.default_states() if all_open else R.states_on(mid(month), status_table)
    # History compares Europe and Asia only (as built), even when Egypt / South Asia are priced live.
    opts = [o for o in evaluate(ORIGIN, mid(month), states, prices, params) if o.dest in R.CORE_DESTS]
    by = best_by_dest(opts)
    b = best(opts)
    return {"states": states, "best": b.dest if b else None,
            "netback": {d: round(o.netback, 3) for d, o in by.items()},
            # on the loading month's prices: what a trader could see when the ship loaded
            "netback_spot": {d: round(o.netback_spot, 3) for d, o in by.items() if o.netback_spot is not None}}


def find_gap_opened(rows: list[dict]) -> tuple[str | None, str | None]:
    """(month, new destination) where the model's pick switches and stays switched."""
    picks = [(r["month"], r["model_best"]) for r in rows if r["model_best"]]
    if not picks:
        return None, None
    first = picks[0][1]
    for i, (m, p) in enumerate(picks):
        if p != first and all(q == p for _, q in picks[i:i + PERSIST_MONTHS]) \
                and len(picks[i:i + PERSIST_MONTHS]) == PERSIST_MONTHS:
            return m, p
    return None, None


def find_flows_shifted(rows: list[dict], gap_opened: str, target: str) -> tuple[str | None, float | None]:
    before = [r["flows"][target] for r in rows if r["flows"] and r["month"] < gap_opened]
    after = [r["flows"][target] for r in rows if r["flows"] and r["month"] >= gap_opened]
    if not before or not after:
        return None, None
    lo, hi = sum(before) / len(before), sum(after) / len(after)
    midpoint = (lo + hi) / 2
    rising = hi >= lo
    for r in rows:
        if r["month"] >= gap_opened and r["flows"]:
            v = r["flows"][target]
            if (v >= midpoint) if rising else (v <= midpoint):
                return r["month"], round(midpoint, 4)
    return None, round(midpoint, 4)


def flow_weighted_netback(row: dict) -> float | None:
    f, nb = row["flows"], row["netback"]
    if not f:
        return None
    w = {d: f.get(d, 0.0) for d in nb}       # only destinations the model prices
    tot = sum(w.values())
    if tot <= 0:
        return None
    return sum(nb[d] * w[d] for d in nb) / tot


def explain_lag(rows: list[dict], gap_opened: str, flows_shifted: str, target: str,
                prices: MonthlyPrices, status_table: list[dict], params: Params) -> dict:
    lag = months_between(gap_opened, flows_shifted)
    lag_rows = [r for r in rows if gap_opened <= r["month"] < flows_shifted] or \
               [r for r in rows if r["month"] == gap_opened]
    diffs, cargoes, spot = [], 0, []
    for r in lag_rows:
        fw = flow_weighted_netback(r)
        if fw is not None and target in r["netback"]:
            diffs.append(r["netback"][target] - fw)
        if r.get("cargoes"):
            cargoes += r["cargoes"]
        if r.get("spot_share") is not None:
            spot.append(r["spot_share"])
    gap = round(sum(diffs) / len(diffs), 3) if diffs else None
    gap_total = round(gap * params.cargo_mmbtu * cargoes) if gap is not None and cargoes else None
    spot_share = sum(spot) / len(spot) if spot else None

    reasons = []
    decision = min(float(lag), DECISION_LAG_MONTHS)
    rest = max(0.0, lag - decision)
    contracts = rest * (1 - spot_share) if spot_share is not None else rest
    other = rest - contracts

    def dollars(months):
        return round(gap * months / lag, 3) if gap is not None and lag > 0 else None

    if decision > 0:
        reasons.append({"factor": "Decision lag", "effect_months": round(decision, 1), "effect": dollars(decision),
                        "signal": "Cargoes are usually sold 1 to 3 months before loading"})
    if contracts > 0:
        reasons.append({"factor": "Contracts", "effect_months": round(contracts, 1), "effect": dollars(contracts),
                        "signal": (f"Spot share of US cargoes was {spot_share:.0%} in these months"
                                   if spot_share is not None else
                                   "Most US LNG is sold under long-term contracts; spot share not loaded yet")})
    if other > 0.05:
        reasons.append({"factor": "Other frictions", "effect_months": round(other, 1), "effect": dollars(other),
                        "signal": "Shipping availability, regas slots and portfolio swaps we can't see"})

    # Route constraints: did closures make the model's pick look better than it would with open routes?
    if any(any(s != R.OPEN for s in r["states"].values()) for r in lag_rows) and gap is not None:
        open_diffs = []
        for r in lag_rows:
            mo = model_month(r["month"], prices, status_table, params, all_open=True)
            fw = flow_weighted_netback({"flows": r["flows"], "netback": mo["netback"]})
            if fw is not None and target in mo["netback"]:
                open_diffs.append(mo["netback"][target] - fw)
        if open_diffs:
            effect = round(gap - sum(open_diffs) / len(open_diffs), 3)
            if effect > 0.005:
                shut = sorted({c for r in lag_rows for c, s in r["states"].items() if s != R.OPEN})
                reasons.append({"factor": "Route constraints", "effect_months": 0.0, "effect": effect,
                                "signal": "Restricted or closed: " + ", ".join(shut)})

    reasons.sort(key=lambda x: (x["effect_months"], x["effect"] or 0), reverse=True)
    top = reasons[0]["factor"].lower() if reasons else "unknown"
    if lag == 0:
        summary = (f"Possible reasons: the model switched to {target} in {gap_opened}, and US cargoes "
                   f"followed the same month.")
    else:
        summary = (f"Possible reasons: the model switched to {target} in {gap_opened}, but cargoes only followed "
                   f"in {flows_shifted}, {lag} month{'s' if lag != 1 else ''} later. Biggest factor: {top}.")
    if gap is not None:
        summary += f" Meanwhile cargoes earned about ${gap:.2f}/MMBtu less than the model's pick."
    return {"lag_months": lag, "gap": gap, "gap_total_usd": gap_total, "estimated": True,
            "reasons": reasons, "summary": summary}


def left_on_table(rows: list[dict], gap_opened: str, target: str, params: Params) -> dict | None:
    """From gap_opened on, in months the model picked `target`: what cargoes sent to other priced
    markets gave up versus `target`, in $. Unpriced destinations (Egypt, Other) are left out."""
    usd, cargoes_elsewhere, gaps, shares_elsewhere, months = 0.0, 0.0, [], [], []
    by_month: dict[str, int] = {}
    for r in rows:
        if r["month"] < gap_opened or r["model_best"] != target or not r["flows"] or not r.get("cargoes"):
            continue
        nb = r["netback"]
        if target not in nb:
            continue
        month_usd, share_else = 0.0, 0.0
        for dest, v in nb.items():
            if dest == target:
                continue
            share = r["flows"].get(dest, 0.0)
            month_usd += (nb[target] - v) * share * r["cargoes"] * params.cargo_mmbtu
            share_else += share
            gaps.append(nb[target] - v)
        usd += month_usd
        by_month[r["month"]] = round(month_usd)
        cargoes_elsewhere += share_else * r["cargoes"]
        shares_elsewhere.append(share_else)
        months.append(r["month"])
    if not months:
        return None
    return {"from": months[0], "to": months[-1], "months": len(months),
            "usd": round(usd), "cargoes_elsewhere": round(cargoes_elsewhere),
            "avg_gap": round(sum(gaps) / len(gaps), 3) if gaps else None,
            "avg_share_elsewhere": round(sum(shares_elsewhere) / len(shares_elsewhere), 3),
            "by_month": by_month, "estimated": True}


def no_hindsight(rows: list[dict], start: str, end: str, params: Params, key: str = "netback_spot") -> dict | None:
    """The same months without hindsight: each month, follow the market that paid more on the prices
    known when the ship loaded (loading-month netbacks), and score it on what cargoes really earned on
    arrival. Cargoes that went to the other priced market count as a gain if the rule was right and a
    loss if it was wrong. Unpriced destinations are left out. key="netback_fut" uses the futures
    prices known at loading instead of loading-month spot averages."""
    usd = gains = losses = 0.0
    n = 0
    for r in rows:
        if not (start <= r["month"] <= end) or not r["flows"] or not r.get("cargoes"):
            continue
        s, nb = r.get(key) or {}, r["netback"]
        if not {"Europe", "Asia"} <= s.keys() or not {"Europe", "Asia"} <= nb.keys():
            continue
        pick = max(("Europe", "Asia"), key=lambda d: s[d])
        other = "Asia" if pick == "Europe" else "Europe"
        g = (nb[pick] - nb[other]) * r["flows"].get(other, 0.0) * r["cargoes"] * params.cargo_mmbtu
        usd += g; gains += max(g, 0.0); losses += min(g, 0.0); n += 1
    if not n:
        return None
    return {"from": start, "to": end, "months": n, "usd": round(usd), "gains_usd": round(gains),
            "losses_usd": round(losses), "estimated": True,
            "basis": "futures" if key == "netback_fut" else "loading_month",
            "method": ("Follow the better market on the futures prices known at loading" if key == "netback_fut"
                       else "Follow the better market on loading-month prices")
                      + "; scored on realised arrival prices."}


def build_event(event_id: str, data_dir: Path = DATA, params: Params | None = None,
                basis: str = "realised") -> dict | None:
    """basis="realised" (default): the model sees the realised arrival-month average (perfect foresight).
    basis="futures" (advanced pricing, PRICING=advanced): the model only sees the futures prices a trader
    could see when the ship loaded, so the gap month, lag and dollar gap are free of hindsight.
    Falls back to "realised" when data/futures_monthly.csv is missing."""
    if basis == "futures":
        ev = build_event(event_id, data_dir, params, basis="_futures")
        if ev is None or ev.get("gap_opened"):
            return ev
        # On futures known at loading the model never switches cleanly, so there's no gap to replay.
        # Show the standard (realised-price) view rather than an empty screen, and say why.
        ev = build_event(event_id, data_dir, params)
        if ev is not None:
            ev["basis_note"] = ("On the futures prices known when cargoes loaded, the model never switches "
                                "destination cleanly in this period, so this view uses realised prices "
                                "(with hindsight).")
        return ev
    spec = EVENTS.get(event_id)
    prices_path = data_dir / "prices_monthly.csv"
    if spec is None or not prices_path.exists():
        return None
    params = params or Params()
    prices = MonthlyPrices.from_csv(prices_path)
    flows = load_flows(data_dir / "doe_flows_monthly.csv")
    status = R.load_status_table(data_dir / "route_status.csv")
    available = prices.months()
    end = spec.end or (available[-1] if available else spec.start)
    months = [m for m in month_range(spec.start, end) if m in prices.rows]
    if not months:
        return None

    fut_path = data_dir / "futures_monthly.csv"
    futs = FuturesKnownPrices.load_futures(fut_path) if fut_path.exists() else None
    fprices = FuturesKnownPrices(prices.rows, futs) if futs else None
    sprices = FuturesKnownPrices(prices.rows, futs, strict=True) if futs else None
    no_hindsight_basis = basis == "_futures" and fprices is not None
    rows = []
    for m in months:
        mm = model_month(m, prices, status, params)
        q = prices.rows[m]
        fl = flows.get(m)
        rows.append({"month": m, "hh": round(q["hh"].price, 3), "ttf": round(q["ttf"].price, 3),
                     "jkm": round(q["jkm"].price, 3), "jkm_estimated": q["jkm"].estimate,
                     "flows": shares(fl), "model_best": mm["best"], "netback": mm["netback"],
                     "netback_spot": mm["netback_spot"],
                     **({"netback_fut": model_month(m, fprices, status, params)["netback"],
                         "netback_fut_strict": model_month(m, sprices, status, params)["netback"]} if fprices else {}),
                     "states": mm["states"], "cargoes": fl["cargoes"] if fl else None,
                     "spot_share": fl["spot_share"] if fl else None})
        if no_hindsight_basis:
            # the analysis below runs on what was knowable at loading; keep the realised view alongside
            mf = model_month(m, fprices, status, params)
            rows[-1]["netback_realised"], rows[-1]["model_best_realised"] = rows[-1]["netback"], rows[-1]["model_best"]
            rows[-1]["netback"], rows[-1]["model_best"] = mf["netback"], mf["best"]

    arows = [r for r in rows if not spec.analysis_from or r["month"] >= spec.analysis_from]
    gap_opened, target = find_gap_opened(arows)
    flows_shifted = midpoint = None
    if gap_opened:
        flows_shifted, midpoint = find_flows_shifted(arows, gap_opened, target)
    lag = months_between(gap_opened, flows_shifted) if gap_opened and flows_shifted else None
    why = (explain_lag(arows, gap_opened, flows_shifted, target, fprices if no_hindsight_basis else prices,
                       status, params)
           if lag is not None else
           {"lag_months": None, "gap": None, "gap_total_usd": None, "estimated": True, "reasons": [],
            "summary": "Not enough data yet to find when the gap opened and when flows followed."})

    lot = left_on_table(arows, gap_opened, target, params) if gap_opened else None
    why["left_on_table"] = lot
    if lot:
        lot["no_hindsight"] = (fprices and no_hindsight(arows, gap_opened, lot["to"], params, "netback_fut")) \
            or no_hindsight(arows, gap_opened, lot["to"], params)
        strict = fprices and no_hindsight(arows, gap_opened, lot["to"], params, "netback_fut_strict")
        if lot["no_hindsight"] and strict:
            # same rule with JKM from the month before loading: nothing seen after loading began
            lot["no_hindsight"]["strict_usd"] = strict["usd"]
    if lot and lot["usd"] > 0:
        why["summary"] += (f" From {lot['from']} to {lot['to']}, about {lot['avg_share_elsewhere']:.0%} of US cargoes "
                           f"still went elsewhere while {target} paid ${lot['avg_gap']:.2f}/MMBtu more: roughly "
                           f"${lot['usd'] / 1e9:.1f} billion left on the table.")

    routes_by_date, last = [], None
    for m in months:
        st = next(r["states"] for r in rows if r["month"] == m)
        if st != last:
            routes_by_date.append({"date": f"{m}-01", **st})
            last = st

    return {
        "id": spec.id, "title": spec.title,
        "months": [{**{k: r[k] for k in ("month", "hh", "ttf", "jkm", "jkm_estimated", "flows", "model_best", "cargoes")},
                    # the model's Europe - Asia netback gap ($/MMBtu; > 0 = Europe pays more) and the money
                    # left on the table that month (cargoes that went elsewhere x the gap), for the timeline
                    "gap_eu_asia": (round(r["netback"]["Europe"] - r["netback"]["Asia"], 3)
                                    if "Europe" in r["netback"] and "Asia" in r["netback"] else None),
                    "left_usd": (lot or {}).get("by_month", {}).get(r["month"], 0)}
                   for r in rows],
        "routes_by_date": routes_by_date,
        "gap_opened": gap_opened, "flows_shifted": flows_shifted, "lag_months": lag,
        "target": target, "flow_midpoint": midpoint,
        "tracks": None,
        "why": why,
        "basis": "futures" if no_hindsight_basis else "realised",
        "method": ("Model run monthly on the futures prices known when each cargo loaded (no hindsight). "
                   if no_hindsight_basis else
                   "Model run monthly on monthly prices (Henry Hub and TTF averages, JKM month-end futures); "
                   "arrival prices are the realised arrival-month prices (perfect foresight). ")
                  + "Lag split by a stated rule; all figures are estimates.",
        "sources": list(spec.sources),
    }


def main(argv: list[str]) -> None:
    if not argv or argv[0] != "build":
        print(__doc__)
        return
    out_dir = DATA / "events"
    out_dir.mkdir(exist_ok=True)
    for eid in EVENTS:
        ev = build_event(eid)
        if ev is None:
            print(f"{eid}: skipped (no data/prices_monthly.csv yet, or no months in range)")
            continue
        (out_dir / f"{eid}.json").write_text(json.dumps(ev, indent=1), encoding="utf-8")
        print(f"{eid}: gap opened {ev['gap_opened']}, flows shifted {ev['flows_shifted']}, "
              f"lag {ev['lag_months']} months -> data/events/{eid}.json")


if __name__ == "__main__":
    main(sys.argv[1:])

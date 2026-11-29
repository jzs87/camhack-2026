"""Egypt and South Asia as tender markets: priced (as estimates), but only a ship's best option
when it is already heading there. Skipped when EXTRA_DESTINATIONS=0."""
from datetime import date

import pytest

from backend.destinations import guess_dest
from engine import routes as R
from engine.diversion import diversion
from engine.events import model_month
from engine.netback import best, best_by_dest, evaluate, recommendations
from engine.prices import DERIVED_HUBS, MonthlyPrices, Quote, SnapshotPrices

DAY = date(2026, 11, 28)
pytestmark = pytest.mark.skipif(not R.EXTRA_DESTINATIONS, reason="extra destinations switched off")


def flat(hh=3.3, ttf=28.0, jkm=28.4):
    return SnapshotPrices({"hh": hh, "ttf": ttf, "jkm": jkm}, {})


def test_derived_prices_are_spreads_to_ttf_and_jkm_and_always_estimates():
    p = flat()
    eg, wim = p.spot("egypt", DAY), p.spot("wim", DAY)
    assert eg.price == pytest.approx(28.0 + 1.50) and eg.estimate
    assert wim.price == pytest.approx(28.4 - 0.376) and wim.estimate
    assert all(src.startswith("https://") for _, _, _, srcs in DERIVED_HUBS.values() for src in srcs)
    # monthly history too
    m = MonthlyPrices({"2026-11": {"hh": Quote(3.3), "ttf": Quote(28.0), "jkm": Quote(28.4)}})
    assert m.spot("egypt", DAY).price == pytest.approx(29.5)


def test_us_gulf_has_routes_to_egypt_and_south_asia():
    dests = {r.dest_label for r in R.routes_from("us_gulf")}
    assert {"Egypt", "South Asia"} <= dests
    egypt = [r for r in R.routes_from("us_gulf") if r.dest_label == "Egypt"]
    assert egypt and all(r.chokepoints == ("suez",) and r.canal_only == ("suez",) for r in egypt)  # Ain Sokhna: canal only
    sasia = {r.label for r in R.routes_from("us_gulf") if r.dest_label == "South Asia"}
    assert sasia == {"Cape", "Suez"}


def test_tender_markets_are_never_the_pick_unless_the_ship_is_heading_there():
    opts = evaluate("us_gulf", DAY, {}, flat())
    by = best_by_dest(opts)
    assert by["Egypt"].netback > by["Europe"].netback     # Egypt pays more per cargo ...
    assert best(opts).dest in R.CORE_DESTS                 # ... but isn't the fleet's pick
    assert best(opts, heading_to="Europe").dest in R.CORE_DESTS
    assert best(opts, heading_to="Egypt").dest == "Egypt"  # for a ship heading there, it is


def test_evaluate_lists_tender_markets_last():
    opts = [o for o in evaluate("us_gulf", DAY, {}, flat()) if o.available]
    tender = [o.dest in R.TENDER_DESTS for o in opts]
    assert tender == sorted(tender)                        # all False first, then True


def test_recommendations_mark_tender_rows_and_order_by_heading():
    recs = recommendations("us_gulf", DAY, {}, flat())
    assert recs[0]["dest"] in R.CORE_DESTS and not recs[0]["tender"]
    assert {r["dest"] for r in recs if r["tender"]} == {"Egypt", "South Asia"}
    assert all(r["estimated_price"] for r in recs if r["tender"])
    eg = recommendations("us_gulf", DAY, {}, flat(), heading_to="Egypt")
    assert eg[0]["dest"] == "Egypt"


def test_closing_suez_shuts_ain_sokhna_and_south_asia_via_suez_but_not_the_cape():
    opts = evaluate("us_gulf", DAY, {"suez": "closed"}, flat())
    eg = next(o for o in opts if o.dest == "Egypt")
    sa = {o.route: o.available for o in opts if o.dest == "South Asia"}
    assert not eg.available and sa == {"Suez": False, "Cape": True}
    restricted = evaluate("us_gulf", DAY, {"suez": "restricted"}, flat())
    assert next(o for o in restricted if o.dest == "Egypt").available   # restricted Red Sea: Egypt unaffected


def test_diversion_only_offers_a_tender_market_to_ships_heading_there():
    at_sea_atlantic = (32.0, -60.0)
    to_eu = diversion("us_gulf", at_sea_atlantic, "Europe", DAY, {}, flat())
    assert to_eu["best_dest"] in R.CORE_DESTS
    to_eg = diversion("us_gulf", at_sea_atlantic, "Egypt", DAY, {}, flat())
    assert to_eg["best_dest"] == "Egypt" and not to_eg["divert"]


def test_south_asian_ports_are_their_own_region_when_switched_on(monkeypatch):
    assert guess_dest("IN DAHEJ") == "South Asia"
    assert guess_dest("PK PQM") == "South Asia"
    assert guess_dest("JP FTT") == "Asia"
    assert guess_dest("EG SOK") == "Egypt"
    monkeypatch.setattr(R, "EXTRA_DESTINATIONS", False)
    assert guess_dest("IN DAHEJ") == "Asia"                # as before when switched off


def test_history_stays_europe_vs_asia():
    m = MonthlyPrices({"2022-03": {"hh": Quote(4.9), "ttf": Quote(42.0), "jkm": Quote(35.0)}})
    mm = model_month("2022-03", m, [], __import__("engine.netback", fromlist=["Params"]).Params())
    assert set(mm["netback"]) <= set(R.CORE_DESTS) and mm["best"] in R.CORE_DESTS


def test_egypt_pays_the_canal_but_not_the_red_sea():
    from engine.netback import evaluate
    from engine.prices import SnapshotPrices
    prices = SnapshotPrices({"hh": 3.3, "ttf": 28.0, "jkm": 28.4})
    def egypt(st):
        return next(o for o in evaluate("us_gulf", DAY, {"suez": st}, prices) if o.dest == "Egypt")
    costs = {st: egypt(st).voyage_cost_usd for st in (R.OPEN, R.PARTIAL, R.RESTRICTED)}
    assert len(set(costs.values())) == 1                     # no war-risk or avoidance cost
    wait, fees, how = R.passage(("suez",), {"suez": "restricted"}, 31_000, canal_only=("suez",))
    assert (wait, fees, how) == (1.0, 800_000, [])           # toll and normal wait only
    assert not egypt(R.CLOSED).available                     # a closed canal still shuts it

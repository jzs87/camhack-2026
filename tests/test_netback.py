from datetime import date

import pytest

from engine import routes as R
from engine.netback import Params, best, evaluate, out_of_sync, recommendations
from engine.prices import SnapshotPrices, ttf_eur_mwh_to_usd_mmbtu

DAY = date(2026, 11, 28)


def flat(hh=3.3, ttf=28.0, jkm=28.4, curves=None):
    return SnapshotPrices({"hh": hh, "ttf": ttf, "jkm": jkm}, curves or {})


def test_ttf_conversion():
    assert ttf_eur_mwh_to_usd_mmbtu(87.3, 1.097) == pytest.approx(28.07, abs=0.01)


def test_every_route_is_scored_and_ranked():
    opts = evaluate("us_gulf", DAY, {}, flat())
    assert {o.route for o in opts} == {"Direct", "Panama", "Suez", "Cape"}
    assert [o.rank for o in opts] == [1, 2, 3, 4]
    assert all(o.netback is not None for o in opts)


def test_closing_a_chokepoint_removes_its_routes():
    opts = evaluate("us_gulf", DAY, {"panama": "closed"}, flat())
    panama = next(o for o in opts if o.route == "Panama")
    assert not panama.available and panama.closed_by == ["panama"] and panama.netback is None


def test_restricted_suez_adds_war_risk_cover_and_avoidance_each_way():
    o_open = next(o for o in evaluate("us_gulf", DAY, {}, flat()) if o.route == "Suez")
    o_res = next(o for o in evaluate("us_gulf", DAY, {"suez": "restricted"}, flat()) if o.route == "Suez")
    assert o_res.days == o_open.days                    # still open to traffic: no queue
    extra = o_res.voyage_cost_usd - o_open.voyage_cost_usd
    per_crossing = 0.005 * R.HULL_VALUE_USD + R.SUEZ_AVOIDANCE_USD
    assert abs(extra - 2 * per_crossing) < 1            # laden and ballast crossings
    assert o_res.netback < o_open.netback


def test_restricted_hormuz_cover_paid_once_per_round_trip():
    out_wait, out_fees, _ = R.passage(("hormuz",), {"hormuz": "restricted"}, 31_000)
    in_wait, in_fees, how = R.passage(("hormuz",), {"hormuz": "restricted"}, 31_000, home=True)
    assert abs(out_fees - 0.075 * R.HULL_VALUE_USD) < 1 and in_fees == 0   # one policy, in and out
    assert how == ["hormuz: war-risk cover and queue (already paid)"]
    assert out_wait == 1.0 and in_wait == 4.0      # 1 day laden leaving, 4 days empty queueing to enter


def test_open_hormuz_has_peacetime_cover_once_per_round_trip():
    out_wait, out_fees, _ = R.passage(("hormuz",), {}, 31_000)
    in_wait, in_fees, _ = R.passage(("hormuz",), {}, 31_000, home=True)
    assert abs(out_fees - 0.002 * R.HULL_VALUE_USD) < 1 and in_fees == 0
    assert out_wait == in_wait == 0.0
    # open Panama and Suez: toll and normal wait only, laden and ballast tolls differ
    assert R.passage(("panama", "suez"), {}, 31_000) == (3.0, 656_700 + 800_000, [])
    assert R.passage(("panama", "suez"), {}, 31_000, home=True) == (3.0, 558_200 + 680_000, [])


def test_suez_rebate_only_on_the_route_to_asia():
    _, to_asia, _ = R.passage(("suez",), {}, 31_000, route_id="usg_asia_suez")
    _, to_europe, _ = R.passage(("hormuz", "suez"), {}, 31_000, route_id="qat_eu_suez")
    assert to_asia == 0.25 * 800_000
    assert abs(to_europe - (0.002 * R.HULL_VALUE_USD + 800_000)) < 1


def test_hormuz_states_get_dearer():
    cost = {st: next(o for o in evaluate("qatar", DAY, {"hormuz": st}, flat()) if o.route == "Direct").voyage_cost_usd
            for st in (R.OPEN, R.PARTIAL, R.RESTRICTED)}
    assert cost[R.OPEN] < cost[R.PARTIAL] < cost[R.RESTRICTED], cost


def test_every_chokepoint_state_has_a_note():
    for c in R.CHOKEPOINTS:
        for st in R.STATES:
            note = R.state_notes({c: st})[c].lower()
            assert note.startswith("partly restricted" if st == R.PARTIAL else st)


def test_partial_sits_between_open_and_restricted():
    for route in ("Panama", "Suez"):
        nb = {st: next(o for o in evaluate("us_gulf", DAY, {route.lower(): st}, flat()) if o.route == route).netback
              for st in (R.OPEN, R.PARTIAL, R.RESTRICTED)}
        assert nb[R.OPEN] > nb[R.PARTIAL] > nb[R.RESTRICTED], (route, nb)


def test_hormuz_closure_shuts_every_qatari_route():
    assert not any(o.available for o in evaluate("qatar", DAY, {"hormuz": "closed"}, flat()))


def test_higher_freight_hurts_the_long_route_more():
    base = {o.route: o.netback for o in evaluate("us_gulf", DAY, {}, flat())}
    spike = {o.route: o.netback for o in evaluate("us_gulf", DAY, {}, flat(), Params(charter_per_day=160_000))}
    assert (base["Panama"] - spike["Panama"]) > (base["Direct"] - spike["Direct"])


def test_big_asian_premium_wins_asia():
    assert best(evaluate("us_gulf", DAY, {}, flat(jkm=31.0))).dest == "Asia"


def test_out_of_sync_flags_a_flip_between_spot_and_arrival_prices():
    # Today Asia pays more, but Asian futures for the arrival month (Dec) are much lower.
    p = flat(ttf=28.0, jkm=29.5, curves={"ttf": {"2026-12": 28.0}, "jkm": {"2026-12": 26.0, "2027-01": 26.0}})
    oos = out_of_sync(evaluate("us_gulf", DAY, {}, p))
    assert oos and oos["spot_pick"] == "Asia" and oos["arrival_pick"] == "Europe"


def test_missing_forward_month_is_flagged_as_an_estimate():
    opt = evaluate("us_gulf", DAY, {}, flat())[0]
    assert any("flat curve" in e for e in opt.estimates)


def test_recommendations_match_the_contract_shape():
    recs = recommendations("us_gulf", DAY, {"suez": "closed"}, flat())
    assert set(recs[0]) == {"dest", "route", "netback", "days", "arrival",
                            "profit", "profit_usd", "us_gas_cost", "voyage_cost_usd",
                            "financing_usd", "speed_kn"}
    assert recs[0]["profit_usd"] == round(recs[0]["profit"] * 3_600_000)
    assert all(r["route"] != "Suez" for r in recs)


def test_unknown_state_is_rejected():
    with pytest.raises(ValueError):
        evaluate("us_gulf", DAY, {"panama": "maybe"}, flat())


def test_states_on_date_uses_latest_matching_row():
    table = [
        {"chokepoint": "hormuz", "state": "closed", "start_date": "2026-03-02", "end_date": "2026-04-08"},
        {"chokepoint": "hormuz", "state": "restricted", "start_date": "2026-04-09", "end_date": ""},
    ]
    assert R.states_on(date(2026, 2, 1), table)["hormuz"] == "open"
    assert R.states_on(date(2026, 3, 15), table)["hormuz"] == "closed"
    assert R.states_on(date(2026, 11, 28), table)["hormuz"] == "restricted"


def test_snapshot_loads_from_repo_data():
    p = SnapshotPrices.from_market_json("data/market_data_2026-11-28.json")
    assert p.spot_usd["ttf"] == pytest.approx(28.07, abs=0.01)


def test_regas_fee_only_comes_off_ttf_not_jkm():
    # JKM is a delivered ex-ship price, so a higher regas fee must not touch the Asia netback.
    base = {o.dest: o.netback for o in evaluate("us_gulf", DAY, {}, flat())}
    dear = {o.dest: o.netback for o in evaluate("us_gulf", DAY, {}, flat(), Params(regas_fee=1.0))}
    assert dear["Europe"] < base["Europe"]
    assert dear["Asia"] == base["Asia"]


def test_restricted_panama_queues_shorter_laden_than_empty():
    from engine import routes as R
    pan = R.ROUTES_BY_ID["usg_asia_panama"]["chokepoints"] if False else R.ROUTES_BY_ID["usg_asia_panama"].chokepoints
    st = {"panama": "restricted"}
    laden_day = 31_000 + 0.001 * 3_600_000 * 27.0        # charter + a $27 cargo boiling off
    wait, fees, how = R.passage(pan, st, laden_day)
    # laden heads south: +8 days (~$1.1m) beats a $2.5m Neopanamax slot
    assert how == ["panama: queue"] and wait == 10.0 and fees == 656_700
    wait, fees, how = R.passage(pan, st, 31_000, home=True)   # empty heads north: +11 days
    assert how == ["panama: queue"] and wait == 13.0 and fees == 558_200
    wait, fees, how = R.passage(pan, st, 400_000)          # a day worth $400k: buy the slot, cross in 2
    assert how == ["panama: auction slot"] and wait == 2.0 and fees == 656_700 + 2_500_000
    normal = evaluate("us_gulf", DAY, st, flat())
    pricey = evaluate("us_gulf", DAY, st, flat(ttf=95.0, jkm=95.0))   # boil-off makes waiting dear
    days = lambda opts: next(o.days for o in opts if o.route == "Panama")
    assert days(pricey) < days(normal)                    # very valuable cargo: worth buying the slot


def test_fuel_is_only_charged_on_the_ballast_leg():
    one_way = {o.route: o.voyage_cost_usd for o in evaluate("us_gulf", DAY, {}, flat(), Params(return_leg=False))}
    no_fuel = {o.route: o.voyage_cost_usd for o in evaluate("us_gulf", DAY, {}, flat(),
                                                            Params(return_leg=False, fuel_per_day=0))}
    assert one_way == no_fuel   # laden leg burns boil-off, not bought fuel


def test_expensive_ships_sail_faster_and_ballast_slow_steams():
    from engine.netback import ballast_speed
    normal = evaluate("us_gulf", DAY, {}, flat())[0]
    pricey = evaluate("us_gulf", DAY, {}, flat(), Params(charter_per_day=200_000))[0]
    assert pricey.speed_kn > normal.speed_kn
    assert ballast_speed(Params()) < Params().speed_kn   # $31k/day charter, $25k/day fuel: ~14.9 kn


def test_longer_voyages_pay_more_financing():
    by = {o.route: o for o in evaluate("us_gulf", DAY, {}, flat())}
    assert by["Cape"].financing_usd > by["Direct"].financing_usd > 0


# ---------- extra destinations (Egypt, South Asia): opt-in ----------

EXTRA = Params(extra_destinations=True)


def test_extra_destinations_are_off_by_default():
    assert {o.dest for o in evaluate("us_gulf", DAY, {}, flat())} == {"Europe", "Asia"}
    assert R.dest_labels() == ("Europe", "Asia")
    assert R.dest_labels(extra=True) == ("Europe", "Asia", "Egypt", "South Asia")


def test_extra_destinations_priced_as_estimated_spreads():
    opts = evaluate("us_gulf", DAY, {}, flat(), EXTRA)
    egypt = next(o for o in opts if o.dest == "Egypt")
    india = next(o for o in opts if o.dest == "South Asia" and o.route == "Cape")
    assert egypt.price_arrival == pytest.approx(28.0 + 1.25) and "egypt_estimate" in egypt.estimates
    assert india.price_arrival == pytest.approx(28.4 + 0.30) and "wim_estimate" in india.estimates


def test_egypt_uses_the_canal_but_not_the_red_sea():
    cost = lambda st: next(o for o in evaluate("us_gulf", DAY, {"suez": st}, flat(), EXTRA)
                           if o.dest == "Egypt").voyage_cost_usd
    assert cost(R.OPEN) == cost(R.PARTIAL) == cost(R.RESTRICTED)      # no war-risk or avoidance cost
    egypt = next(o for o in evaluate("us_gulf", DAY, {"suez": "closed"}, flat(), EXTRA) if o.dest == "Egypt")
    assert not egypt.available                                          # but a closed canal shuts it
    assert next(r for r in R.ROUTES if r.id == "usg_egypt_suez").label == "Direct"


def test_extra_destinations_never_in_history_mode():
    from engine.prices import MonthlyPrices, Quote
    q = lambda v: Quote(v)
    monthly = MonthlyPrices({m: {"hh": q(3.3), "ttf": q(28.0), "jkm": q(28.4)} for m in ("2026-11", "2026-12", "2027-01")})
    assert {o.dest for o in evaluate("us_gulf", DAY, {}, monthly, EXTRA)} == {"Europe", "Asia"}

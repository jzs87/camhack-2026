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


def test_restricted_costs_more_and_takes_longer():
    o_open = next(o for o in evaluate("us_gulf", DAY, {}, flat()) if o.route == "Panama")
    o_res = next(o for o in evaluate("us_gulf", DAY, {"panama": "restricted"}, flat()) if o.route == "Panama")
    assert o_res.days > o_open.days
    assert o_res.voyage_cost_usd > o_open.voyage_cost_usd
    assert o_res.netback < o_open.netback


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


def test_restricted_panama_means_an_eleven_day_wait():
    from engine import routes as R
    pan = R.ROUTES_BY_ID["usg_asia_panama"]
    assert R.wait_days_one_way(pan, {"panama": "restricted"}) == 11.0
    assert R.transit_cost_one_way(pan, {"panama": "restricted"}) == R.CHOKEPOINTS["panama"].fee_usd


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

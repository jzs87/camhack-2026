from datetime import date

import pytest

from backend.replay import ReplaySource, apply_shocks, build_replay
from backend.service import ORIGIN, Service, load_prices
from engine import routes as R
from engine.netback import Params

DAY = date(2026, 11, 28)
T0 = 1_764_000_000          # an hour-aligned unix time in late Nov 2026


def week(ttf_eur):
    """Hourly series: HH flat, TTF given per hour, EURUSD flat."""
    n = len(ttf_eur)
    return {"hh": [(T0 + 3600 * i, 3.5) for i in range(n)],
            "ttf": [(T0 + 3600 * i, v) for i, v in enumerate(ttf_eur)],
            "eurusd": [(T0, 1.09)],
            "jkm_anchors": {"close": 27.17, "change_pct": 0.0, "week_pct": 0.0}}


def test_shocks_move_spot_and_curve():
    p = load_prices()
    p.curves["ttf"] = {"2027-01": 27.0}
    s = apply_shocks(p, {"ttf": 20})
    assert s.spot_usd["ttf"] == pytest.approx(p.spot_usd["ttf"] * 1.2)
    assert s.curves["ttf"]["2027-01"] == pytest.approx(32.4)
    assert apply_shocks(p, {}) is p


def test_replay_finds_a_flip():
    # TTF falls from EUR 95 (Europe wins) to EUR 70 (Asia wins) over the week.
    r = build_replay(week([95] * 5 + [70] * 5), ORIGIN, R.default_states(), Params())
    assert r["available"] and len(r["frames"]) == 10
    assert r["frames"][0]["best_dest"] == "Europe" and r["frames"][-1]["best_dest"] == "Asia"
    assert r["flips"] == [{"t": r["frames"][5]["t"], "from": "Europe", "to": "Asia"}]
    assert r["gap_range"][0] < 0 < r["gap_range"][1] and r["jkm_estimated"]


def test_replay_applies_shocks_and_ends_on_live():
    live = load_prices()
    r = build_replay(week([95] * 3), ORIGIN, R.default_states(), Params(), {"ttf": -40}, live_prices=live)
    assert r["frames"][0]["best_dest"] == "Asia"          # TTF -40% hands it to Asia
    assert r["frames"][-1].get("live") is True and len(r["frames"]) == 4


def test_replay_without_data():
    r = build_replay({}, ORIGIN, R.default_states(), Params())
    assert r["available"] is False and r["frames"] == [] and r["note"]


class FakeSource(ReplaySource):
    def history(self):
        return week([90] * 4)


def test_service_what_if_and_replay(tmp_path):
    svc = Service(tmp_path / "none.sqlite", today=DAY, replay_source=FakeSource())
    assert svc.best_dest() == "Europe"
    st = svc.set_shocks({"ttf": -30})
    assert st["what_if"] and st["hubs"]["ttf"]["shock_pct"] == -30
    assert st["hubs"]["ttf"]["usd_used"] < st["hubs"]["ttf"]["usd"]
    assert svc.best_dest() == "Asia"
    assert svc.replay()["shocks"] == {"ttf": -30}
    assert svc.set_shocks({"reset": True})["what_if"] is False and svc.best_dest() == "Europe"
    with pytest.raises(ValueError):
        svc.set_shocks({"brent": 10})
    with pytest.raises(ValueError):
        svc.set_shocks({"ttf": 9999})

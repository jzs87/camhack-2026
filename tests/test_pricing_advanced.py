"""Advanced pricing (PRICING=advanced): off by default, so the standard numbers must not move."""
import random
from datetime import date

import pytest

from backend.service import DATA, Service
from engine.events import build_event
from engine.netback import Params, evaluate
from engine.prices import SnapshotPrices
from engine.uncertainty import value_of_waiting, wait_cost_per_day

DAY = date(2026, 11, 28)


def curve_prices(blend):
    return SnapshotPrices({"hh": 3.0, "ttf": 10.0, "jkm": 10.0},
                          {"ttf": {"2026-12": 10.0, "2027-01": 20.0}}, blend=blend)


def test_blend_is_off_by_default_and_prices_by_month():
    p = curve_prices(False)
    assert SnapshotPrices({"hh": 3.0, "ttf": 1.0, "jkm": 1.0}).blend is False
    assert p.arrival("ttf", date(2026, 12, 30), DAY).price == 10.0


def test_blend_mixes_neighbouring_months_by_arrival_day():
    p = curve_prices(True)
    assert p.arrival("ttf", date(2026, 12, 15), DAY).price == pytest.approx(10.0)   # mid-December
    assert p.arrival("ttf", date(2027, 1, 15), DAY).price == pytest.approx(20.0)    # mid-January
    late = p.arrival("ttf", date(2026, 12, 30), DAY)
    assert late.price == pytest.approx(10.0 + 10.0 * 15 / 31)                       # 15 of the 31 days to mid-Jan
    assert "blended" in late.note
    # No February contract: late January falls back to the plain January price.
    assert p.arrival("ttf", date(2027, 1, 28), DAY).price == 20.0
    # No November contract: early December falls back to the plain December price.
    assert p.arrival("ttf", date(2026, 12, 3), DAY).price == 10.0


def test_blend_wraps_the_year():
    p = SnapshotPrices({"hh": 3.0, "ttf": 0.0, "jkm": 0.0},
                       {"ttf": {"2026-12": 12.0, "2027-01": 14.0}}, blend=True)
    q = p.arrival("ttf", date(2027, 1, 1), DAY)
    assert 12.0 < q.price < 14.0


def options(ttf, jkm):
    prices = SnapshotPrices({"hh": 3.0, "ttf": ttf, "jkm": jkm})
    return evaluate("us_gulf", DAY, {"panama": "open", "suez": "open", "hormuz": "open"}, prices)


def moves(size, n=36, seed=3):
    rnd = random.Random(seed)
    return [rnd.gauss(0, size) for _ in range(n)]


def test_value_of_waiting_is_deterministic_and_labelled():
    a = value_of_waiting(options(28.0, 28.4), moves(1.5))
    b = value_of_waiting(options(28.0, 28.4), moves(1.5))
    assert a == b and a["estimated"] is True
    assert 0.0 <= a["flip_probability"] <= 1.0
    assert [h["days"] for h in a["horizons"]] == [7, 14, 30]
    for h in a["horizons"]:
        assert h["information_value"] >= -1e-9                  # knowing more can't hurt on average
        assert h["net_value"] == pytest.approx(h["information_value"] - h["wait_cost"], abs=2e-3)


def test_big_lead_means_choose_now():
    v = value_of_waiting(options(28.0, 12.0), moves(0.3))       # Europe far ahead, calm spread
    assert v["best"] == "Europe" and v["flip_probability"] == 0.0
    assert v["verdict"].startswith("Choose now")
    assert all(h["information_value"] == pytest.approx(0.0, abs=1e-9) for h in v["horizons"])


def test_tight_gap_and_wild_spread_makes_waiting_worth_something():
    calm = value_of_waiting(options(28.0, 28.4), moves(0.2))
    wild = value_of_waiting(options(28.0, 28.4), moves(5.0))
    assert wild["horizons"][-1]["information_value"] > calm["horizons"][-1]["information_value"]
    assert wild["flip_probability"] > calm["flip_probability"]


def test_value_of_waiting_needs_history():
    assert value_of_waiting(options(28.0, 28.4), [0.1, -0.1]) is None


def test_wait_cost_uses_model_settings():
    p = Params()
    c = wait_cost_per_day(28.0, p)
    assert c == pytest.approx(p.charter_per_day / p.cargo_mmbtu + p.boiloff_per_day * 28.0
                              + 28.0 * p.cost_of_capital / 365)


def test_service_default_is_standard(tmp_path):
    s = Service(tmp_path / "none.sqlite", today=DAY)
    assert s.pricing == "standard" and s.base_prices.blend is False
    assert "value_of_waiting" not in s.recommendations(1)
    assert s.price_status()["pricing"] == "standard"


def test_service_advanced_switch(tmp_path):
    s = Service(tmp_path / "none.sqlite", today=DAY, pricing="advanced")
    assert s.advanced and s.base_prices.blend is True
    rec = s.recommendations(1)
    assert "value_of_waiting" in rec
    assert Service(tmp_path / "none.sqlite", today=DAY, pricing="nonsense").pricing == "standard"


@pytest.mark.skipif(not (DATA / "futures_monthly.csv").exists(), reason="needs real futures history")
def test_history_basis_switch():
    std = build_event("2022", DATA)
    adv = build_event("2022", DATA, basis="futures")
    assert std["basis"] == "realised" and adv["basis"] == "futures"
    assert "no hindsight" in adv["method"]
    assert std["months"][0]["month"] == adv["months"][0]["month"]


@pytest.mark.skipif(not (DATA / "futures_monthly.csv").exists(), reason="needs real futures history")
def test_history_basis_never_leaves_an_empty_event():
    for eid in ("2022", "2026"):
        ev = build_event(eid, DATA, basis="futures")
        assert ev is not None
        assert ev["gap_opened"] or ev.get("basis_note")
        if ev["basis"] == "realised":
            assert "hindsight" in ev["basis_note"]


def test_api_runs_advanced_unless_told_otherwise(tmp_path, monkeypatch):
    monkeypatch.setenv("AIS_DB", str(tmp_path / "none.sqlite"))
    monkeypatch.setenv("LIVE_PRICES", "0")
    monkeypatch.delenv("PRICING", raising=False)
    assert Service.from_env().pricing == "advanced"          # the default since 29 Nov
    monkeypatch.setenv("PRICING", "standard")
    assert Service.from_env().pricing == "standard"


def test_offline_history_files_match_the_live_default():
    import json
    for eid in ("2022", "2026"):
        f = json.loads((DATA.parent / "mock" / f"event_{eid}.json").read_text())
        assert f == json.loads(json.dumps(build_event(eid, DATA, basis="futures")))

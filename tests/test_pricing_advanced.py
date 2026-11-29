"""Advanced pricing: on by default, each part falling back to standard pricing; PRICING=standard turns it off."""
import random
from datetime import date

import pytest

from backend.service import DATA, Service, pricing_mode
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


def test_service_default_is_advanced(tmp_path):
    s = Service(tmp_path / "none.sqlite", today=DAY)
    assert s.pricing == "advanced" and s.base_prices.blend is True
    assert "value_of_waiting" in s.recommendations(1)
    status = s.price_status()
    assert status["pricing"] == "advanced"
    assert set(status["pricing_used"]) == {"arrival_prices", "history", "value_of_waiting"}


def test_pricing_mode_values():
    assert pricing_mode(None) == pricing_mode("") == pricing_mode("auto") == "advanced"
    assert pricing_mode(" Advanced ") == "advanced"
    assert pricing_mode("standard") == pricing_mode("nonsense") == "standard"


def test_service_standard_switch(tmp_path):
    s = Service(tmp_path / "none.sqlite", today=DAY, pricing="standard")
    assert not s.advanced and s.base_prices.blend is False
    assert "value_of_waiting" not in s.recommendations(1)
    used = s.price_status()["pricing_used"]
    assert used["value_of_waiting"] is False and used["history"].startswith("realised")
    assert Service(tmp_path / "none.sqlite", today=DAY, pricing="nonsense").pricing == "standard"


def test_no_curves_falls_back_to_spot_with_advanced_on(tmp_path):
    """Advanced pricing with no forward curve gives exactly the standard numbers."""
    flat = SnapshotPrices({"hh": 3.0, "ttf": 28.0, "jkm": 28.4})
    blended = SnapshotPrices({"hh": 3.0, "ttf": 28.0, "jkm": 28.4}, blend=True)
    states = {"panama": "restricted", "suez": "restricted", "hormuz": "restricted"}
    a = [o.netback for o in evaluate("us_gulf", DAY, states, flat)]
    b = [o.netback for o in evaluate("us_gulf", DAY, states, blended)]
    assert a == b


def test_malformed_curve_falls_back_to_plain_month():
    p = SnapshotPrices({"hh": 3.0, "ttf": 10.0, "jkm": 10.0},
                       {"ttf": {"2026-12": 10.0, "2027-01": "bad"}}, blend=True)
    assert p.arrival("ttf", date(2026, 12, 30), DAY).price == 10.0


def test_value_of_waiting_failure_falls_back(tmp_path, monkeypatch):
    s = Service(tmp_path / "none.sqlite", today=DAY)
    monkeypatch.setattr(s, "value_of_waiting", lambda: 1 / 0)
    rec = s.recommendations(1)
    assert rec["value_of_waiting"] is None and rec["netbacks"]


def test_history_failure_falls_back_to_realised(tmp_path, monkeypatch):
    import backend.service as svc_mod
    real = svc_mod.build_event

    def flaky(event_id, data_dir, params=None, basis="realised"):
        if basis == "futures":
            raise RuntimeError("futures data broken")
        return real(event_id, data_dir, params, basis=basis)

    monkeypatch.setattr(svc_mod, "build_event", flaky)
    ev = Service(tmp_path / "none.sqlite", today=DAY).event("2022")
    assert ev is not None and ev.get("basis", "realised") == "realised"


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

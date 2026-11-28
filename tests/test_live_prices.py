from datetime import date

from backend.live_prices import LivePrices, Quote, contract_months
from backend.service import Service, load_prices, snapshot_eurusd

DAY = date(2026, 11, 28)


def fake(quotes):
    return lambda sym: Quote(quotes[sym], "2026-11-28T13:50:00+00:00", "USD") if sym in quotes else None


def live(quotes):
    lp = LivePrices(load_prices(), snapshot_eurusd(), fetch=fake(quotes), today=lambda: DAY)
    lp.refresh()
    return lp


def test_contract_months_roll_over_the_year():
    assert contract_months(DAY, 3) == [("2026-12", "Z", "26"), ("2027-01", "F", "27"), ("2027-02", "G", "27")]


def test_nothing_reachable_keeps_the_snapshot():
    lp = live({})
    prices, status = lp.snapshot()
    assert prices.spot_usd == load_prices().spot_usd
    assert status["live"] is False and all(h["source"] == "snapshot" for h in status["hubs"].values())


def test_live_quotes_override_and_are_labelled():
    lp = live({"NG=F": 4.0, "TTF=F": 50.0, "EURUSD=X": 1.2, "NGF27.NYM": 3.9})
    prices, status = lp.snapshot()
    assert prices.spot_usd["hh"] == 4.0
    assert abs(prices.spot_usd["ttf"] - 50.0 * 1.2 / 3.412) < 1e-9
    assert prices.spot_usd["jkm"] == load_prices().spot_usd["jkm"]          # JKM spot not quoted
    assert prices.curves["hh"]["2027-01"] == 3.9
    assert status["live"] and status["hubs"]["hh"]["source"] == "live"
    assert status["hubs"]["jkm"]["source"] == "snapshot"
    assert status["hubs"]["ttf"]["eur_mwh"] == 50.0 and status["eurusd"]["source"] == "live"
    assert status["curves"]["hh"]["2027-01"]["source"] == "live"
    assert status["hubs"]["hh"]["source_url"].endswith("NG=F")


def test_service_uses_live_prices(tmp_path):
    lp = live({"TTF=F": 20.0, "EURUSD=X": 1.1})        # TTF crashes: Asia should win
    svc = Service(tmp_path / "none.sqlite", today=DAY, live=lp)
    assert svc.best_dest() == "Asia"
    assert svc.price_status()["hubs"]["ttf"]["source"] == "live"
    assert Service(tmp_path / "none.sqlite", today=DAY).price_status()["live"] is False


def test_jkm_curve_estimated_from_live_ttf_curve():
    lp = live({"TTF=F": 80.0, "EURUSD=X": 1.1, "TTFF27.NYM": 80.0, "TTFG27.NYM": 70.0})
    prices, status = lp.snapshot()
    spread = prices.spot_usd["jkm"] - prices.spot_usd["ttf"]
    assert abs(prices.curves["jkm"]["2027-02"] - (prices.curves["ttf"]["2027-02"] + spread)) < 1e-9
    assert "jkm" in prices.estimated_hubs and status["hubs"]["jkm"]["estimate"]
    assert status["curves"]["jkm"]["2027-01"]["source"] == "estimate"
    assert status["curves_note"]["jkm"].startswith("estimate")


def test_live_jkm_from_tradingview():
    lp = live({"tv:NYMEX:JKM1!": 27.17, "tv:NYMEX:JKMF2027": 27.17, "tv:NYMEX:JKMG2027": 25.83,
               "TTFF27.NYM": 84.85})
    prices, status = lp.snapshot()
    assert prices.spot_usd["jkm"] == 27.17 and prices.curves["jkm"]["2027-02"] == 25.83
    assert "jkm" not in prices.estimated_hubs and status["curves_note"] is None
    assert status["hubs"]["jkm"]["source"] == "live" and not status["hubs"]["jkm"]["estimate"]
    assert status["hubs"]["jkm"]["source_url"] == "https://www.tradingview.com/symbols/NYMEX-JKM1!/"

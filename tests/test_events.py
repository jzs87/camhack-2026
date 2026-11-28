"""Event logic on synthetic data (made-up numbers, shaped like 2022: Europe overtakes Asia)."""
import csv
import json

import pytest

from engine.events import build_event, main, month_range

MONTHS = month_range("2021-01", "2022-12")


def write_csv(path, header, rows):
    with path.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


@pytest.fixture
def data(tmp_path):
    prices, flows = [], []
    for i, m in enumerate(MONTHS):
        # Asia pays more until 2021-09, then Europe pays far more (synthetic).
        europe_wins = m >= "2021-09"
        ttf_usd = 30.0 if europe_wins else 10.0
        jkm = 25.0 if europe_wins else 12.0
        prices.append([m, 4.0, round(ttf_usd * 3.412 / 1.1, 3), 1.1, jkm, "true", "https://example.test"])
        # Flows follow 3 months later: Europe share jumps from 0.3 to 0.65 in 2021-12.
        eu = 0.65 if m >= "2021-12" else 0.30
        flows += [[m, "europe", eu * 300, round(eu * 90), 0.4, "https://example.test"],
                  [m, "asia", (0.9 - eu) * 300, round((0.9 - eu) * 90), 0.4, "https://example.test"],
                  [m, "other", 0.1 * 300, 9, 0.4, "https://example.test"]]
    write_csv(tmp_path / "prices_monthly.csv",
              ["month", "hh_usd", "ttf_eur_mwh", "eurusd", "jkm_usd", "jkm_estimate", "source_url"], prices)
    write_csv(tmp_path / "doe_flows_monthly.csv",
              ["month", "region", "bcf", "cargoes", "spot_share", "source_url"], flows)
    return tmp_path


def test_finds_gap_flows_and_lag(data):
    ev = build_event("2022", data)
    assert ev["gap_opened"] == "2021-09" and ev["target"] == "Europe"
    assert ev["flows_shifted"] == "2021-12" and ev["lag_months"] == 3


def test_matches_contract_shape(data):
    ev = build_event("2022", data)
    assert {"id", "title", "months", "routes_by_date", "gap_opened", "flows_shifted",
            "lag_months", "tracks", "why"} <= set(ev)
    m = ev["months"][0]
    assert {"month", "hh", "ttf", "jkm", "jkm_estimated", "flows"} <= set(m)
    assert m["ttf"] == pytest.approx(10.0, abs=0.01) and m["jkm_estimated"] is True
    assert set(m["flows"]) == {"Europe", "Asia", "Egypt", "Other"}
    assert ev["routes_by_date"][0]["panama"] == "open"


def test_why_has_months_and_dollars(data):
    why = build_event("2022", data)["why"]
    assert why["estimated"] is True and why["lag_months"] == 3
    assert why["gap"] > 0 and why["gap_total_usd"] > 0
    assert sum(r["effect_months"] for r in why["reasons"]) == pytest.approx(3, abs=0.01)
    assert sum(r["effect"] for r in why["reasons"]) == pytest.approx(why["gap"], abs=0.01)
    contracts = next(r for r in why["reasons"] if r["factor"] == "Contracts")
    assert contracts["effect_months"] == pytest.approx(2 * 0.6, abs=0.01)   # spot share 40%
    assert why["summary"].startswith("Possible reasons")


def test_route_closure_adds_a_route_reason(data):
    write_csv(data / "route_status.csv",
              ["chokepoint", "state", "start_date", "end_date", "note", "source_url"],
              [["panama", "closed", "2021-08-01", "2022-02-28", "synthetic", "https://example.test"]])
    ev = build_event("2022", data)
    assert any(r["panama"] == "closed" for r in ev["routes_by_date"])
    assert any(r["factor"] == "Route constraints" for r in ev["why"]["reasons"])


def test_missing_data_returns_none(tmp_path):
    assert build_event("2022", tmp_path) is None
    assert build_event("1999", tmp_path) is None


def test_no_flows_still_returns_prices_without_a_lag(tmp_path, data):
    (data / "doe_flows_monthly.csv").unlink()
    ev = build_event("2022", data)
    assert ev["gap_opened"] == "2021-09" and ev["lag_months"] is None
    assert ev["why"]["reasons"] == []


def test_service_serves_computed_event(data):
    from backend.service import Service
    import shutil
    from pathlib import Path
    shutil.copy(Path("data") / "market_data_2026-11-28.json", data)
    svc = Service(data / "none.sqlite", data_dir=data)
    assert svc.event("2022")["lag_months"] == 3
    assert svc.event("2026") is None          # synthetic data has no 2025-26 months


def test_left_on_table_counts_cargoes_sent_elsewhere():
    from engine.events import left_on_table
    from engine.netback import Params
    rows = [
        {"month": "2021-11", "model_best": "Asia", "flows": {"Europe": 0.5, "Asia": 0.5}, "cargoes": 10,
         "netback": {"Europe": 20.0, "Asia": 21.0}},
        {"month": "2021-12", "model_best": "Europe", "flows": {"Europe": 0.75, "Asia": 0.25}, "cargoes": 100,
         "netback": {"Europe": 30.0, "Asia": 28.0}},
        {"month": "2022-01", "model_best": "Europe", "flows": {"Europe": 0.8, "Asia": 0.1, "Other": 0.1},
         "cargoes": 100, "netback": {"Europe": 30.0, "Asia": 26.0}},
    ]
    lot = left_on_table(rows, "2021-12", "Europe", Params(cargo_mmbtu=1_000_000))
    # Dec: 2 x 25 cargoes x 1m = 50m; Jan: 4 x 10 cargoes x 1m = 40m ("Other" is unpriced, left out)
    assert lot["usd"] == 90_000_000 and lot["months"] == 2 and lot["cargoes_elsewhere"] == 35
    assert lot["avg_gap"] == 3.0 and lot["from"] == "2021-12" and lot["estimated"]

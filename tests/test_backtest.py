"""Backtest on synthetic data: Europe's share follows the model's Europe-Asia gap a month later."""
import csv

from engine.backtest import run, summary
from engine.events import month_range


def write_csv(path, header, rows):
    with path.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def make(tmp_path, follow=True):
    months = month_range("2021-01", "2022-12")
    prices, flows = [], []
    ttf_path = [10, 12, 9, 14, 18, 15, 25, 30, 22, 28, 35, 20, 16, 24, 31, 27, 19, 23, 29, 33, 26, 21, 17, 25]
    for i, m in enumerate(months):
        ttf = ttf_path[i]
        prices.append([m, 4.0, round(ttf * 3.412 / 1.1, 3), 1.1, 22.0, "false", "https://example.test"])
        lead = ttf_path[i - 1] if i else ttf_path[0]
        eu = 0.2 + 0.02 * (lead if follow else ttf_path[(i * 7) % len(ttf_path)])
        flows += [[m, "europe", eu * 300, 30, "", "https://example.test"],
                  [m, "asia", (1 - eu) * 300, 30, "", "https://example.test"]]
    write_csv(tmp_path / "prices_monthly.csv",
              ["month", "hh_usd", "ttf_eur_mwh", "eurusd", "jkm_usd", "jkm_estimate", "source_url"], prices)
    write_csv(tmp_path / "doe_flows_monthly.csv",
              ["month", "region", "bcf", "cargoes", "spot_share", "source_url"], flows)
    return tmp_path


def test_flows_that_follow_prices_score_well(tmp_path):
    res = run(make(tmp_path))
    assert res["n_months"] == 24 and res["best_lag_months"] == 1
    assert res["correlation_by_lag"]["1"] > 0.9
    assert res["direction"]["next_month_rate"] >= 0.9
    e = res["europe_share_when_model_picks"]
    assert e["Europe"] is None or e["Asia"] is None or e["Europe"] > e["Asia"]
    assert "Backtest 2021-01 to 2022-12" in summary(res)


def test_unrelated_flows_score_worse(tmp_path):
    good = run(make(tmp_path / "a" if (tmp_path / "a").mkdir() is None else None))
    bad = run(make(tmp_path / "b" if (tmp_path / "b").mkdir() is None else None, follow=False))
    assert bad["correlation_by_lag"]["1"] < good["correlation_by_lag"]["1"]


def test_missing_prices_returns_none(tmp_path):
    assert run(tmp_path) is None


def test_service_serves_backtest(tmp_path):
    from backend.service import Service
    svc = Service(tmp_path / "none.sqlite", live=False)
    svc.data_dir = make(tmp_path)
    assert svc.backtest()["n_months"] == 24


def test_reports_raw_spread_baseline(tmp_path):
    res = run(make(tmp_path))
    b = res["baseline_raw_spread"]
    assert set(b["correlation_by_lag"]) == {"0", "1", "2", "3"}
    assert "Baseline" in summary(res)

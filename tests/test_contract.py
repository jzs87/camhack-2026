from engine.contract import price_right


def _row(m, real_eu, real_as, known_eu, known_as):
    return {"month": m, "real": {"Europe": real_eu, "Asia": real_as},
            "known": {"Europe": known_eu, "Asia": known_as}, "basis": "futures"}


ROWS = [
    _row("2022-01", 10.0, 6.0, 9.0, 7.0),    # known says Europe, right: +4
    _row("2022-02", 8.0, 9.0, 9.0, 7.0),     # known says Europe, wrong: -1
    _row("2022-03", 5.0, 7.0, 4.0, 6.0),     # known says Asia: right not used
    _row("2023-01", 7.0, 6.0, 5.0, 6.0),     # known says Asia: not used, though Europe paid +1 (hindsight only)
]


def test_right_on_asia_contract_is_scored_without_hindsight():
    r = price_right(ROWS, "Asia", 1_000_000)
    assert r["divert_to"] == "Europe"
    assert r["months_used"] == 2 and r["months_used_wrong"] == 1
    assert r["fair_premium_mmbtu"] == round((4 - 1 + 0 + 0) / 4, 3)          # 0.75
    assert r["hindsight_mmbtu"] == round((4 + 0 + 0 + 1) / 4, 3)             # 1.25, upper bound
    assert r["fair_premium_usd"] == 750_000
    assert r["break_fee_mmbtu"] == 1.5                                       # mean gain when used
    assert r["worst_month_usd"] == -1_000_000 and r["best_month_usd"] == 4_000_000
    assert r["by_year_usd"] == {"2022": 1_000_000, "2023": 0}


def test_right_on_europe_contract_mirrors():
    r = price_right(ROWS, "Europe", 1_000_000)
    assert r["divert_to"] == "Asia" and r["months_used"] == 2
    assert r["fair_premium_mmbtu"] == round((2 - 1) / 4, 3)                  # Mar +2, Jan 2023 -1
    assert r["hindsight_mmbtu"] <= 1.0 + 1e-9 and r["hindsight_mmbtu"] >= r["fair_premium_mmbtu"]


def test_no_rows_gives_none():
    assert price_right([], "Asia", 1) is None


def test_range_brackets_the_mean_and_ex_2022():
    r = price_right(ROWS, "Asia", 1_000_000)
    lo, hi = r["range_90_usd"]
    assert lo <= r["fair_premium_usd"] <= hi
    assert r["ex_2022_usd"] == 0          # only 2023-01 left, where the rule doesn't switch


def test_forward_uses_real_moves():
    from engine.contract import _forward
    gaps = [0.0, 1.0] * 10 + [0.0]              # gap flips between 0 and 1 each month
    assert _forward(gaps, 0.0, 1) == 0.5         # half the 1-month moves are +1, half -1
    assert _forward(gaps, 0.0, 2) == 0.0         # every 2-month move is zero

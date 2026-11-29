import json
import shutil
import threading
import urllib.request
from datetime import date, datetime, timezone
from http.server import ThreadingHTTPServer

import pytest

from backend import ais_lng_test as rec
from backend import devserver
from backend.destinations import guess_dest, guess_from_course, is_undecided
from backend.service import DATA, Service
from engine import routes as R

DAY = date(2026, 11, 28)


@pytest.mark.parametrize("raw,region", [
    ("NL RTM", "Europe"), ("NLRTM", "Europe"), ("ROTTERDAM", "Europe"), ("USSAB>BEZEE", "Europe"),
    ("GB ISG", "Europe"), ("ALIAGA TURKEY", "Europe"), ("JP FTT", "Asia"), ("FUTTSU JAPAN", "Asia"),
    ("KR PTK", "Asia"), ("PANAMA CANAL", "Asia"), ("EG SOK", "Egypt"), ("AIN SOKHNA", "Egypt"),
    ("BRRIO", "Other"), ("FOR ORDERS", None), ("", None), (None, None), ("US SAB", None),
])
def test_guess_dest(raw, region):
    assert guess_dest(raw) == region


def test_undecided():
    assert is_undecided("FOR ORDERS") and is_undecided("  ") and not is_undecided("NL RTM")


def test_guess_from_course():
    assert guess_from_course(24.5, -81.0, 95, 15) == "Europe"
    assert guess_from_course(23.0, -86.0, 170, 15) == "Asia"
    assert guess_from_course(29.7, -93.9, 90, 0.2) is None     # moored


def pos(mmsi, lat, lon, sog, cog, name):
    return {"MessageType": "PositionReport",
            "MetaData": {"MMSI": mmsi, "ShipName": name, "time_utc": "2026-11-28 12:00:00"},
            "Message": {"PositionReport": {"Latitude": lat, "Longitude": lon, "Sog": sog, "Cog": cog}}}


def static(mmsi, name, dest):
    return {"MessageType": "ShipStaticData", "MetaData": {"MMSI": mmsi},
            "Message": {"ShipStaticData": {"Name": name, "Type": 84, "Destination": dest,
                                           "Dimension": {"A": 240, "B": 50, "C": 24, "D": 22},
                                           "MaximumStaticDraught": 11.5}}}


@pytest.fixture
def svc(tmp_path):
    db = rec.open_db(tmp_path / "ais.sqlite")
    for i in range(3):
        rec.handle_message(pos(1, 29.745, -93.872, 0.1, 90, "GAS EUROPA"), db)   # at Sabine Pass
        rec.handle_message(pos(2, 29.745, -93.872, 0.1, 90, "GAS NIPPON"), db)
        rec.handle_message(pos(3, 29.745, -93.872, 0.1, 90, "GAS WAITING"), db)
    rec.handle_message(static(1, "GAS EUROPA", "NL RTM"), db)
    rec.handle_message(static(2, "GAS NIPPON", "JP FTT"), db)
    rec.handle_message(static(3, "GAS WAITING", "FOR ORDERS"), db)
    for i in range(3):
        rec.handle_message(pos(4, 25.92, 51.58, 0.1, 90, "QATAR GAS"), db)       # at Ras Laffan
        rec.handle_message(pos(5, 9.0, -79.6, 8.0, 330, "CANAL GAS"), db)        # Panama approach
    rec.handle_message(static(4, "QATAR GAS", "JP FTT"), db)
    rec.handle_message(static(5, "CANAL GAS", "KR PTK"), db)
    db.commit()
    db.close()
    # A copy of data/ without the monthly price history, so these tests don't depend on it.
    data = tmp_path / "base_data"
    shutil.copytree(DATA, data, ignore=shutil.ignore_patterns("prices_monthly.csv"))
    s = Service(tmp_path / "ais.sqlite", data_dir=data, today=DAY)
    s._now = datetime(2026, 11, 28, 12, 10, tzinfo=timezone.utc)   # reports are 10 minutes old
    return s


SHIP_KEYS = {"mmsi", "name", "lat", "lon", "heading", "declared_dest", "guessed_dest",
             "best_dest", "disagrees", "likely_lng", "updated", "trail", "region", "divert_gain_usd",
             "position", "last_seen", "est_track", "cargo_mmbtu", "cargo_m3", "cargo_estimated",
             "contract", "satellite", "info"}


def test_ships_match_contract(svc):
    ships = {s["mmsi"]: s for s in svc.ships()}
    assert set(ships) == {1, 2, 3, 5}       # 4 (Qatari, at Hormuz) is outside the model: not shown
    assert all(set(s) == SHIP_KEYS for s in ships.values())
    assert ships[1]["guessed_dest"] == "Europe" and ships[2]["guessed_dest"] == "Asia"
    assert ships[3]["guessed_dest"] is None and ships[3]["disagrees"] is False
    best = ships[1]["best_dest"]
    assert ships[1]["disagrees"] == (best != "Europe") and ships[2]["disagrees"] == (best != "Asia")
    assert len(ships[1]["trail"]) == 3


def test_recommendations_and_routes(svc):
    r = svc.recommendations(1)
    assert r["mmsi"] == 1 and r["netbacks"][0]["netback"] >= r["netbacks"][-1]["netback"]
    assert svc.set_route_states({"panama": "closed"})["panama"] == "closed"
    assert all(n["route"] != "Panama" for n in svc.recommendations(1)["netbacks"])
    with pytest.raises(ValueError):
        svc.set_route_states({"panama": "sort of"})
    assert {"id", "dest", "route", "waypoints"} <= set(svc.route_lines()[0])


def test_explain_disagreeing_ship(svc):
    best = svc.best_dest()
    mmsi = 2 if best == "Europe" else 1
    e = svc.explain(mmsi)
    assert set(e) == {"mmsi", "gap", "gap_usd", "reasons", "summary", "method"}
    assert e["gap"] > 0 and e["summary"].startswith("Possible reasons")
    assert all(set(r) == {"factor", "effect", "effect_usd", "signal"} for r in e["reasons"])
    bars = [r for r in e["reasons"] if r["effect"] is not None]
    assert sum(r["effect_usd"] for r in bars) == e["gap_usd"]          # the bars add up to the headline
    assert abs(sum(r["effect"] for r in bars) - e["gap"]) < 0.002


def test_explain_route_constraint_shows_up(svc):
    # With Panama closed, an Asia-bound ship's choice looks worse, and routes explain part of it.
    svc.set_route_states({"panama": "closed"})
    e = svc.explain(2)
    rc = next(r for r in e["reasons"] if r["factor"] == "Canal delays and war-risk costs")
    assert rc["effect"] > 0


def test_explain_undecided_and_unknown(svc):
    assert svc.explain(3)["reasons"][0]["factor"] == "Keeping options open"
    assert svc.explain(999)["gap"] is None


def test_missing_db_gives_empty_ships(tmp_path):
    assert Service(tmp_path / "nope.sqlite", today=DAY).ships() == []


def test_devserver_end_to_end(svc):
    devserver.svc = svc
    server = ThreadingHTTPServer(("127.0.0.1", 0), devserver.Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        get = lambda p: json.loads(urllib.request.urlopen(base + p).read())
        assert len(get("/api/ships")) == 4      # the Qatari ship at Hormuz is outside the model
        assert get("/api/recommendations?mmsi=1")["mmsi"] == 1
        assert get("/api/routes")["suez"] == "restricted"
        assert get("/api/route_notes")["suez"]["note"].startswith("Restricted")
        req = urllib.request.Request(base + "/api/routes", data=json.dumps({"suez": "open"}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        assert json.loads(urllib.request.urlopen(req).read())["suez"] == "open"
        assert len(get("/api/route_lines")) == len(R.routes_from("us_gulf"))   # US routes only
        assert "reasons" in get("/api/explain?mmsi=2")
        with pytest.raises(urllib.error.HTTPError):
            get("/api/events/2022")
    finally:
        server.shutdown()


def test_chokepoint_watch_regions(svc):
    ships = {s["mmsi"]: s for s in svc.ships()}
    assert ships[1]["region"] == "us_gulf"
    assert 4 not in ships     # Qatari cargo at Hormuz: outside the model, so not shown
    p = ships[5]
    assert p["region"] == "panama" and p["guessed_dest"] == "Asia"
    assert p["disagrees"] == (p["best_dest"] != "Asia")
    assert "outside the US model" in svc.explain(4)["summary"]


def test_region_of():
    assert rec.region_of(29.7, -93.9) == "us_gulf"
    assert rec.region_of(26.5, 56.5) == "hormuz"
    assert rec.region_of(9.35, -79.9) == "panama"
    assert rec.region_of(51.9, 4.0) == "channel"          # mid-voyage watch (second recorder)
    assert rec.region_of(36.0, -5.6) == "gibraltar"
    assert rec.region_of(40.0, -40.0) is None              # open ocean: out of AIS range


def test_tugs_and_passing_tankers_are_not_likely(tmp_path):
    db = rec.open_db(tmp_path / "ais.sqlite")
    for i in range(3):
        rec.handle_message(pos(10, 30.04, -93.33, 0.0, 0, "ANNETTE CENAC"), db)   # tug, no static yet
        rec.handle_message(pos(11, 30.04, -93.33, 0.0, 0, "BOSCO"), db)           # tug with static
        rec.handle_message(pos(12, 29.747, -93.882, 9.0, 330, "HAIGUI"), db)      # moving past Sabine Pass
        rec.handle_message(pos(13, 29.744, -93.871, 0.1, 336, "CELSIUS CANBERRA"), db)
    tug = {"MessageType": "ShipStaticData", "MetaData": {"MMSI": 11},
           "Message": {"ShipStaticData": {"Name": "BOSCO", "Type": 52,
                                          "Dimension": {"A": 20, "B": 10, "C": 5, "D": 5}}}}
    rec.handle_message(tug, db)
    rec.handle_message(static(12, "HAIGUI", "USBPT"), db)
    rec.handle_message(static(13, "CELSIUS CANBERRA", "OPEN SEA FOR ORDERS"), db)
    db.commit()
    labels = {r["mmsi"]: r["label"] for r in rec.summarise(db, set())}
    assert labels.get(10) is None and labels.get(11) is None
    assert labels[12] == "POSSIBLE"          # right size, but under way, not moored
    assert labels[13] == "LIKELY"            # moored at Sabine Pass, LNG-carrier length


def test_lng_shaped_ship_heading_to_lng_port_is_likely(tmp_path):
    db = rec.open_db(tmp_path / "ais.sqlite")
    for i in range(3):
        rec.handle_message(pos(20, 29.40, -93.66, 11.8, 315, "HL SEA EAGLE"), db)     # offshore, inbound
        rec.handle_message(pos(21, 28.90, -93.00, 12.0, 90, "SOME TANKER"), db)
        rec.handle_message(pos(22, 28.80, -92.50, 12.0, 90, "CRUDE TANKER"), db)
    rec.handle_message(static(20, "HL SEA EAGLE", "USLCH"), db)
    rec.handle_message(static(21, "SOME TANKER", "NL RTM"), db)
    crude = static(22, "CRUDE TANKER", "NL RTM")
    crude["Message"]["ShipStaticData"]["MaximumStaticDraught"] = 16.5     # deep: crude, not LNG
    rec.handle_message(crude, db)
    db.commit()
    labels = {r["mmsi"]: r["label"] for r in rec.summarise(db, set())}
    assert labels[20] == "LIKELY"       # arriving at Lake Charles to load
    assert labels[21] == "LIKELY"       # LNG-carrier shape, delivering to an LNG import market
    assert labels.get(22) is None       # too deep for an LNG carrier


# ---------- decision lag ----------

PRICE_HEADER = "month,hh_usd,ttf_eur_mwh,eurusd,jkm_usd,jkm_estimate,source_url\n"


def lag_service(tmp_path, svc, rows):
    """The fixture's AIS db, plus a data dir holding today's snapshot and the given monthly rows."""
    import shutil
    from backend.service import DATA
    data = tmp_path / "data"
    data.mkdir()
    for f in DATA.glob("market_data_*.json"):
        shutil.copy(f, data)
    (data / "prices_monthly.csv").write_text(PRICE_HEADER + "".join(rows))
    return Service(svc.db_path, data_dir=data, today=DAY)


def test_decision_lag_without_history_has_no_number(svc):
    e = svc.explain(2 if svc.best_dest() == "Europe" else 1)
    lag = next(r for r in e["reasons"] if r["factor"] == "Decision lag")
    assert lag["effect"] is None


def test_decision_lag_when_old_prices_favoured_the_ship(tmp_path, svc):
    # Today the model prefers Europe (see engine.demo). In Sep/Oct 2026, make Asia far richer:
    # an Asia-bound ship was following those older prices, so decision lag explains its choice.
    assert svc.best_dest() == "Europe"
    rows = [f"2026-{m},3.0,40,1.10,30,true,https://example.org\n" for m in ("09", "10", "11")]
    s = lag_service(tmp_path, svc, rows)
    e = s.explain(2)
    lag = next(r for r in e["reasons"] if r["factor"] == "Decision lag")
    assert lag["effect"] > e["gap"] / 2              # older prices explain most of the gap
    bars = [r for r in e["reasons"] if r["effect"] is not None]
    assert sum(r["effect_usd"] for r in bars) == e["gap_usd"]
    assert "picks Asia, which matches the ship" in lag["signal"]
    assert "2026-10" in lag["signal"] and "30 days: Asia" in lag["signal"]
    assert e["reasons"][0]["factor"] == "Decision lag"   # biggest measured factor first


def test_decision_lag_missing_month_is_flagged(tmp_path, svc):
    s = lag_service(tmp_path, svc, ["2022-01,4.0,80,1.13,30,true,https://example.org\n"])
    lag = next(r for r in s.explain(2)["reasons"] if r["factor"] == "Decision lag")
    assert lag["effect"] is None and "no prices for 2026-10" in lag["signal"]


def test_live_defaults_restrict_suez_and_hormuz(svc):
    assert svc.get_route_states() == {"panama": "restricted", "suez": "restricted", "hormuz": "restricted"}


def test_route_status_table_overrides_live_defaults(tmp_path, svc):
    s = lag_service(tmp_path, svc, [])
    (s.data_dir / "route_status.csv").write_text(
        "chokepoint,state,start_date,end_date,note,source_url\n"
        "suez,open,2026-11-01,,reopened,https://example.org\n"
        "panama,open,2023-08-01,2024-01-31,old row,https://example.org\n")
    s = Service(svc.db_path, data_dir=s.data_dir, today=DAY)
    # Suez row covers today; the old Panama row doesn't, so Panama and Hormuz keep the live defaults.
    assert s.get_route_states() == {"panama": "restricted", "suez": "open", "hormuz": "restricted"}


def test_flip_risk_needs_history_and_is_a_probability(tmp_path, svc):
    assert svc.recommendations(1)["flip_risk"] is None   # no monthly history in the fixture
    import random
    rnd = random.Random(1)
    rows = [f"{y}-{m:02d},3.0,{60 + rnd.uniform(-10, 10):.2f},1.08,{20 + rnd.uniform(-3, 3):.2f},false,x\n"
            for y in (2024, 2025, 2026) for m in range(1, 13) if f"{y}-{m:02d}" <= "2026-11"]
    s = lag_service(tmp_path, svc, rows)
    fr = s.recommendations(1)["flip_risk"]
    assert fr and 0.0 <= fr["probability"] <= 0.5 and fr["spread_vol_month"] > 0
    assert fr["best"] != fr["other"] and fr["gap"] >= 0


def test_ship_at_sea_gets_a_diversion_check(svc):
    # Ship 5 is at the Panama approach heading to Korea: well away from Sabine Pass.
    d = svc.recommendations(5)["diversion"]
    assert d and d["heading_to"] == "Asia" and d["options"]
    assert d["options"][0]["netback"] >= d["options"][-1]["netback"]
    ship = next(s for s in svc.ships() if s["mmsi"] == 5)
    assert ship["best_dest"] == d["best_dest"]
    assert (ship["divert_gain_usd"] is not None) == d["divert"]


def test_diversion_ignores_sunk_costs():
    from datetime import date
    from engine.diversion import diversion
    from engine.prices import SnapshotPrices
    p = SnapshotPrices({"hh": 3.0, "ttf": 11.0, "jkm": 11.0})
    assert diversion("us_gulf", (29.73, -93.87), "Europe", date(2026, 11, 28), {}, p) is None   # at the terminal
    mid = diversion("us_gulf", (38.0, -55.0), "Europe", date(2026, 11, 28), {}, p)
    assert mid["best_dest"] == "Europe" and not mid["divert"]   # halfway to Europe: keep going
    early = diversion("us_gulf", (27.0, -90.5), "Asia", date(2026, 11, 28), {}, SnapshotPrices(
        {"hh": 3.0, "ttf": 14.0, "jkm": 11.0}))
    assert early["divert"] and early["best_dest"] == "Europe" and early["gain_usd"] > 0


def test_second_recorder_ships_are_merged_and_ballast_ships_left_out(tmp_path, svc):
    extra = rec.open_db(tmp_path / "voyage.sqlite")
    for i in range(3):
        extra.execute("INSERT INTO positions VALUES (?,?,?,?,?,?,?,?)",
                      (30, f"2026-11-28T12:0{i}:00", 36.0, -5.6, 17.0, 80.0, 0, "MED GAS"))
        extra.execute("INSERT INTO positions VALUES (?,?,?,?,?,?,?,?)",
                      (31, f"2026-11-28T12:0{i}:00", 50.0, -3.0, 17.0, 250.0, 0, "EMPTY GAS"))
    rec.handle_message(static(30, "MED GAS", "ES HUV"), extra)
    empty = static(31, "EMPTY GAS", "US SAB")
    empty["Message"]["ShipStaticData"]["MaximumStaticDraught"] = 9.4
    rec.handle_message(empty, extra)
    extra.commit()
    svc.extra_dbs = [tmp_path / "voyage.sqlite"]
    ships = {s["mmsi"]: s for s in svc.ships()}
    assert {1, 30} <= set(ships)
    assert ships[30]["region"] == "gibraltar" and ships[30]["guessed_dest"] == "Europe"
    assert ships[30]["best_dest"] in ("Europe", "Asia")       # priced from where it is
    assert 31 not in ships                                     # ballast: not shown


def test_throttle_keeps_one_position_per_ship_per_interval(tmp_path):
    db = rec.open_db(tmp_path / "t.sqlite")
    rec._last_pos.clear()
    for _ in range(5):
        rec.handle_message(pos(40, 25.0, -80.0, 15.0, 90, "FAST GAS"), db, throttle_s=30)
    assert db.execute("SELECT COUNT(*) FROM positions WHERE mmsi=40").fetchone()[0] == 1


def test_ship_out_of_range_gets_an_estimated_position(tmp_path):
    db = rec.open_db(tmp_path / "ais.sqlite")
    for i in range(3):   # leaving through the Florida Straits at 17 kn, heading for Rotterdam
        rec.handle_message(pos(50, 24.3, -81.5, 17.0, 80, "ATLANTIC GAS"), db)
    rec.handle_message(static(50, "ATLANTIC GAS", "NL RTM"), db)
    db.commit()
    s = Service(tmp_path / "ais.sqlite", today=DAY)
    s._now = datetime(2026, 11, 28, 12, 10, tzinfo=timezone.utc)
    fresh = next(x for x in s.ships() if x["mmsi"] == 50)
    assert fresh["position"] == "reported" and fresh["lat"] == 24.3
    s._now = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)      # 24 h later: ~408 nm on
    later = next(x for x in s.ships() if x["mmsi"] == 50)
    assert later["position"] == "estimated" and later["last_seen"]["lat"] == 24.3
    assert later["lat"] > 26 and later["est_track"][0] == [24.3, -81.5]
    from engine.diversion import haversine_nm
    assert 300 < haversine_nm((24.3, -81.5), (later["lat"], later["lon"])) <= 420


def test_ship_sailing_back_to_load_is_not_counted_as_heading_to_europe(tmp_path, svc):
    extra = rec.open_db(tmp_path / "voyage2.sqlite")
    for i in range(3):
        extra.execute("INSERT INTO positions VALUES (?,?,?,?,?,?,?,?)",
                      (60, f"2026-11-28T12:0{i}:00", 50.0, -2.0, 15.0, 250.0, 0, "ORION TEST"))
    back = static(60, "ORION TEST", "SABINE PASS")
    back["Message"]["ShipStaticData"]["MaximumStaticDraught"] = 9.5
    rec.handle_message(back, extra)
    extra.commit()
    svc.extra_dbs = [tmp_path / "voyage2.sqlite"]
    assert 60 not in {s["mmsi"] for s in svc.ships()}      # empty, going back to load: not shown
    assert svc._guess(svc._ship(60)) is None


def test_ocean_regions_and_several_extra_dbs(monkeypatch, tmp_path):
    assert rec.region_of(47.3, -2.2) == "biscay" and rec.region_of(37.95, -8.87) == "iberia"
    assert rec.region_of(38.5, -28.0) == "azores"
    monkeypatch.setenv("LIVE_PRICES", "0")
    monkeypatch.setenv("AIS_DB_EXTRA", f"{tmp_path / 'a.sqlite'}:{tmp_path / 'b c.sqlite'}")
    svc = Service.from_env()
    assert [p.name for p in svc.extra_dbs] == ["a.sqlite", "b c.sqlite"]


def test_estimated_ship_faces_along_its_track_and_slows_in_the_panama_canal():
    from engine import deadreckon as D
    assert D.track_bearing([[0.0, 0.0], [0.0, 1.0]]) == 90.0          # due east
    assert D.track_bearing([[1.0, 0.0], [0.0, 0.0]]) == 180.0         # due south
    assert D.track_bearing([[0.0, 0.0], [0.0, 0.0]]) is None
    # last seen at the Caribbean end of the canal at 14 kn, 1 hour ago: it moves at canal speed
    est = D.estimate("us_gulf", (9.4, -79.9), 14.0, 1.0, "Asia", {"panama": "open"})
    assert est["speed_kn"] == D.CANAL_SPEED_KN and est["heading"] is not None


def test_cargo_size_from_ship_dimensions():
    from engine import cargo as CG
    assert CG.capacity(295, 46)["m3"] == 174_000
    assert CG.capacity(299, 48.5)["m3"] == 180_000
    assert CG.capacity(315, 50)["m3"] == 210_000
    assert CG.capacity(None) is None and CG.capacity(120, 20) is None
    assert CG.cargo_mmbtu(295, 46, 3_600_000) == 3_600_000
    assert CG.cargo_mmbtu(315, 50, 3_600_000) > 4_300_000


def test_bigger_ship_has_bigger_profit_and_gap(svc):
    import sqlite3
    base = svc.recommendations(2)
    assert base["cargo"]["m3"] == 174_000                  # fixture ships are 290 m x 46 m: standard size
    con = sqlite3.connect(svc.db_path)
    con.execute("UPDATE static SET length=315, beam=50 WHERE mmsi=2")
    con.commit(); con.close()
    big = svc.recommendations(2)
    assert big["cargo"]["m3"] == 210_000 and big["cargo"]["estimated"]
    assert big["netbacks"][0]["profit_usd"] > base["netbacks"][0]["profit_usd"]
    e = svc.explain(2)
    assert e["gap_usd"] == round(e["gap"] * big["cargo"]["mmbtu"])
    assert svc.params.cargo_mmbtu == 3_600_000                # the override doesn't leak
    ship = next(s for s in svc.ships() if s["mmsi"] == 2)
    assert ship["cargo_m3"] == 210_000


def test_ais_type_zero_counts_as_unknown():
    # MARVEL EAGLE's transponder started sending type 0 ("not available") in the Panama Canal
    # and it fell off the map. Type 0 should be treated like a missing type.
    row = dict(mmsi=374375000, name="MARVEL EAGLE", ship_type=0, length=299.0, beam=48.0, draught=11.1,
               destination="CRISTOBAL PANAMA", sog=1.0, lat=8.99, lon=-79.6, term_km=4000)
    row_jp = dict(row, destination="JP FTT")
    assert rec.classify(row_jp, set())[0] == "LIKELY"
    assert rec.classify(dict(row_jp, ship_type=70), set())[0] is None    # a cargo ship is still not LNG


def test_sync_meter(svc):
    s = svc.sync()
    assert s["pick"] in ("Europe", "Asia") and s["other"] != s["pick"]
    assert s["gap_usd_cargo"] == round(s["gap_usd_mmbtu"] * 3_600_000)
    assert sum(s["ships"].values()) == len(svc.ships())
    assert s["lag"]["months"] == 1                         # from data/backtest.json
    assert s["lag"]["corr_model"] > s["lag"]["corr_price_gap"]   # beats the plain price gap
    off = s["official"]
    assert off["month"] <= "2026-11" and off["months_behind"] >= 1
    assert abs(sum(off["share"].values()) - 1) < 0.01


def test_sourced_charter_names_the_charterer(svc):
    svc.contracts = {"2": {"charterer": "Example Trading Co.", "about": "carries its own offtake", "source": "https://example.org"}}
    assert svc.recommendations(2)["contract"]["charterer"] == "Example Trading Co."
    assert {s["mmsi"]: s["contract"] for s in svc.ships()}[1] is None
    e = svc.explain(2 if svc.best_dest() == "Europe" else 1)
    if e["mmsi"] == 2:
        c = next(r for r in e["reasons"] if r["factor"] == "Contracts and other reasons")
        assert "Example Trading Co." in c["signal"] and c["source"] == "https://example.org"


def test_contracts_file_has_sources():
    from backend.service import load_contracts, DATA
    c = load_contracts(DATA / "ship_contracts.csv")
    assert c and all(v["source"].startswith("https://") for v in c.values())
    from backend.service import CHARTER_KIND
    assert all(v["kind"] in CHARTER_KIND for v in c.values())


def test_no_hindsight_counts_wrong_calls_as_losses():
    from engine.events import no_hindsight
    from engine.netback import Params
    p = Params()
    rows = [
        # loading-month prices say Europe and Europe really paid $2 more: Asia cargoes are a gain
        {"month": "2022-03", "flows": {"Europe": 0.5, "Asia": 0.5}, "cargoes": 10,
         "netback_spot": {"Europe": 10, "Asia": 9}, "netback": {"Europe": 12, "Asia": 10}},
        # loading-month prices say Asia but Europe really paid $1 more: Europe cargoes are a loss
        {"month": "2022-04", "flows": {"Europe": 0.5, "Asia": 0.5}, "cargoes": 10,
         "netback_spot": {"Europe": 9, "Asia": 10}, "netback": {"Europe": 11, "Asia": 10}},
    ]
    out = no_hindsight(rows, "2022-03", "2022-04", p)
    assert out["gains_usd"] == round(2 * 5 * p.cargo_mmbtu)
    assert out["losses_usd"] == round(-1 * 5 * p.cargo_mmbtu)
    assert out["usd"] == round(1 * 5 * p.cargo_mmbtu)


def test_futures_known_prices_use_loading_month_futures(tmp_path):
    from datetime import date
    from engine.prices import FuturesKnownPrices, Quote
    f = tmp_path / "futures_monthly.csv"
    f.write_text("month,hh_fut_usd,ttf_fut_eur_mwh,eurusd,source_url\n2022-03,4.5,34.12,1.0,x\n")
    rows = {"2022-02": {"jkm": Quote(25.0)}, "2022-03": {"hh": Quote(4.0), "ttf": Quote(40.0), "jkm": Quote(40.0)}}
    p = FuturesKnownPrices(rows, FuturesKnownPrices.load_futures(f))
    load, arr = date(2022, 3, 15), date(2022, 4, 20)
    assert p.arrival("hh", arr, load).price == 4.5
    assert round(p.arrival("ttf", arr, load).price, 6) == 10.0      # 34.12 EUR/MWh at 1.0 = $10/MMBtu
    assert p.arrival("jkm", arr, load).price == 40.0                 # loading-month close
    strict = FuturesKnownPrices(rows, FuturesKnownPrices.load_futures(f), strict=True)
    assert strict.arrival("jkm", arr, load).price == 25.0            # close before loading
    assert p.spot("hh", load).price == 4.0


def test_predict_moves_satellite_sightings_along_the_route_and_drops_ballast():
    from datetime import datetime, timezone
    from engine.predict import predict
    def row(v, tile, e, x):
        return {"vesselId": v, "mmsi": "1" if v == "a" else "2", "shipName": v, "tile": tile,
                "entryTimestamp": e, "exitTimestamp": x, "speed": 17}
    rows = [row("a", [30, -80], "2026-11-23T00:00:00Z", "2026-11-23T10:00:00Z"),
            row("a", [30, -70], "2026-11-23T10:00:00Z", "2026-11-24T00:00:00Z"),
            row("a", [30, -60], "2026-11-24T00:00:00Z", "2026-11-25T23:00:00Z"),
            # same squares in the opposite order: sailing back to the US, empty
            row("b", [30, -60], "2026-11-22T00:00:00Z", "2026-11-23T00:00:00Z"),
            row("b", [30, -70], "2026-11-23T00:00:00Z", "2026-11-24T00:00:00Z")]
    out = predict({"tile_deg": 10, "rows": rows, "vessels": {}}, datetime(2026, 11, 29, 2, tzinfo=timezone.utc))
    assert [p["name"] for p in out] == ["a"]
    p = out[0]
    assert p["dest"] == "Europe" and p["position"] == "predicted"
    assert p["lon"] > p["last_sighting"]["lon"]          # moved on east since the sighting
    assert 10 <= p["speed_kn"] <= 20
    # our own AIS has this ship: no prediction
    assert predict({"tile_deg": 10, "rows": rows, "vessels": {}}, datetime(2026, 11, 29, 2, tzinfo=timezone.utc),
                   exclude_mmsi={1}) == []
    t = datetime(2026, 11, 29, 2, tzinfo=timezone.utc)
    # seen in one square only: direction unknown, left out
    assert predict({"tile_deg": 10, "rows": rows[2:3], "vessels": {}}, t) == []
    # never seen on the US side (an African or Gulf cargo on a shared stretch): left out
    far = [dict(r, tile=[r["tile"][0], r["tile"][1] + 50]) for r in rows]
    assert predict({"tile_deg": 10, "rows": far, "vessels": {}}, t) == []


def test_gfw_is_lng_uses_size_speed_and_tonnage():
    from backend.gfw_sightings import is_lng
    ident = lambda l, v, g: {"combinedSourcesInfo": [{"bestLengthM": [{"value": l}], "maxSpeedKn": [{"value": v}],
                                                      "bestTonnageGt": [{"value": g}]}]}
    assert is_lng(ident(295, 19.5, 113000), "X", set())[0]
    assert not is_lng(ident(295, 15.5, 113000), "X", set())[0]      # too slow
    assert is_lng(ident(274, 15.0, 81000), "GOLAR LNG", set())[0]


def test_gross_tonnage_comes_only_from_the_sourced_table():
    from engine.shipinfo import load_tonnage, ship_info
    t = load_tonnage(DATA / "ship_tonnage.csv")
    assert t[9759240]["gt"] == 128917 and t[9759240]["source"].startswith("https://")
    eagle = {"mmsi": 374375000, "name": "MARVEL EAGLE", "imo": 9759240, "length": 299}
    info = ship_info(eagle, {"gt": 7500}, t)
    assert info["gt"] == 128917 and "vesselfinder" in info["gt_source"]
    # spacing differences in the name still match
    assert ship_info({"name": "GORDON WATERS KNUTSEN", "imo": 9946374}, None, t)["gt"] == 114100
    # an IMO whose registry name differs (wrong IMO from the identity data): no tonnage shown
    assert ship_info({"name": "SOME OTHER SHIP", "imo": 9759240}, None, t)["gt"] is None
    # no table entry: no tonnage, even if GFW has an estimate
    assert ship_info({"name": "X", "imo": 9000001}, {"gt": 90000}, t)["gt"] is None
    # every row has a positive tonnage and a source link
    assert all(v["gt"] > 0 and v["source"].startswith("https://") for v in t.values())


def test_satellite_ships_are_priced_like_ais_ships(tmp_path, svc):
    import json
    from datetime import datetime, timezone
    gfw = tmp_path / "gfw"; gfw.mkdir()
    def row(tile, e, x):
        return {"vesselId": "v1", "mmsi": "538000001", "shipName": "SAT GAS", "tile": tile,
                "entryTimestamp": e, "exitTimestamp": x, "speed": 17}
    (gfw / "sightings.json").write_text(json.dumps({"tile_deg": 10, "vessels": {"v1": {
        "mmsi": "538000001", "name": "SAT GAS", "why": "tanker 295 m, up to 19.5 kn", "length_m": 295, "gt": 113000}},
        "rows": [row([30, -80], "2026-11-23T00:00:00Z", "2026-11-23T10:00:00Z"),
                 row([30, -70], "2026-11-23T10:00:00Z", "2026-11-24T00:00:00Z"),
                 row([30, -60], "2026-11-24T00:00:00Z", "2026-11-25T23:00:00Z")]}))
    n_ais = len(svc.ships())
    svc.gfw_dir = gfw
    svc._now = datetime(2026, 11, 29, 2, tzinfo=timezone.utc)
    ships = svc.ships()
    assert len(ships) == n_ais + 1
    sat = next(s for s in ships if s["mmsi"] == 538000001)
    assert sat["position"] == "predicted" and sat["guessed_dest"] == "Europe"
    assert sat["best_dest"] in ("Europe", "Asia") and sat["cargo_m3"] == 174_000   # standard: GFW length is a model estimate
    assert sat["satellite"]["uncertainty_nm"] > 0
    assert sat["info"]["flag"] == "Marshall Islands" and sat["info"]["length_m"] == 295
    assert sat["info"]["gt"] is None and sat["info"]["speed_kn"]     # GFW's tonnage estimate isn't shown
    ais = next(s for s in ships if s["mmsi"] == 1)
    assert ais["info"]["length_m"] and ais["info"]["sources"].startswith("AIS")
    rec = svc.recommendations(538000001)
    assert rec["diversion"] and rec["diversion"]["heading_to"] == "Europe"
    assert svc.explain(538000001)["mmsi"] == 538000001
    assert len(svc.predicted()) == 1


def test_predict_ships_bound_for_gibraltar_go_to_mediterranean_europe():
    from datetime import datetime, timezone
    from engine.predict import predict
    tiles = [([20, -70], "2026-11-22T00:00:00Z", "2026-11-22T20:00:00Z"),
             ([20, -60], "2026-11-22T20:00:00Z", "2026-11-23T12:00:00Z"),
             ([30, -50], "2026-11-23T12:00:00Z", "2026-11-24T10:00:00Z"),
             ([30, -40], "2026-11-24T10:00:00Z", "2026-11-25T06:00:00Z")]
    rows = [{"vesselId": "m", "mmsi": "538000009", "shipName": "MED GAS", "tile": t,
             "entryTimestamp": e, "exitTimestamp": x, "speed": 16} for t, e, x in tiles]
    out = predict({"tile_deg": 10, "rows": rows, "vessels": {}}, datetime(2026, 11, 28, 2, tzinfo=timezone.utc))
    assert len(out) == 1 and out[0]["dest"] == "Europe" and out[0]["route"].startswith("Mediterranean")
    assert out[0]["lon"] < 28


def test_offline_2022_replay_is_real_not_placeholder():
    import json
    from pathlib import Path
    ev = json.loads((Path(__file__).resolve().parent.parent / "mock" / "event_2022.json").read_text())
    assert ev.get("sources"), "mock/event_2022.json lost its sources: was it overwritten with placeholders?"
    total = sum(m.get("left_usd") or 0 for m in ev["months"]) / 1e9
    # about 8.4bn on futures known at loading (advanced pricing, the default), 9.3bn with hindsight
    assert 8.0 < total < 10.0, f"2022 profit missed is {total:.2f}bn, expected about 8.4bn (or 9.3bn standard)"
    src = (Path(__file__).resolve().parent.parent / "mock" / "make_mocks.py").read_text()
    assert "event_2022.json" not in src.split('"""', 2)[-1], "make_mocks must not write the 2022 replay"


def test_route_reset_goes_back_to_todays_states(svc):
    today = svc.get_route_states()
    assert svc.price_status()["routes_what_if"] is False
    svc.set_route_states({"hormuz": "closed", "panama": "closed"})
    assert svc.price_status()["routes_what_if"] is True
    assert svc.set_route_states({"reset": True, "suez": "closed"}) == {**today, "suez": "closed"}
    assert svc.set_route_states({"reset": True}) == today
    assert svc.price_status()["routes_what_if"] is False


def test_suezmax_crude_tankers_are_not_lng():
    # 29 Nov, Singapore: three Suezmax crude tankers (274-277 m x 48-50 m) declaring "SG ..." were rated
    # LIKELY LNG. The real LNG carrier there, FLEX AURORA (297 x 46), must still count.
    base = dict(ship_type=80, draught=9.2, sog=0.2, lat=1.2, lon=103.9, term_km=9000)
    for name, L, B in (("NORDIC FREEDOM", 274.0, 48.0), ("MINERVA SYMPHONY", 277.0, 50.0), ("ZENITH SPIRIT", 274.0, 48.0)):
        assert rec.classify(dict(base, name=name, length=L, beam=B, destination="SG PEBGC"), set())[0] is None
        assert rec.classify(dict(base, name=name, length=L, beam=B, destination="NL RTM"), set())[0] is None
    # moored next to an LNG terminal is still not enough for a Suezmax
    assert rec.classify(dict(base, name="SOME SUEZMAX", length=274.0, beam=48.0, destination="",
                             term_km=2.0, terminal="Corpus Christi LNG"), set())[0] is None
    lng = dict(base, name="FLEX AURORA", length=297.0, beam=46.0, draught=11.9)
    assert rec.classify(dict(lng, destination="JP FTT"), set())[0] == "LIKELY"
    assert rec.classify(dict(lng, destination="FOR ORDERS"), set())[0] == "POSSIBLE"
    names = rec.load_names(DATA / "lng_carriers.txt")
    assert {"FLEX AURORA", "HARMONIC BREEZE"} <= names
    assert rec.classify(dict(lng, destination="FOR ORDERS"), names)[0] == "LIKELY"
    # the names list can still vouch for a Suezmax-size LNG carrier
    assert rec.classify(dict(base, name="X", length=274.0, beam=48.0, destination=""), {"X"})[0] == "LIKELY"

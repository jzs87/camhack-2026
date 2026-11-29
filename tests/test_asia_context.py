"""Asian import hubs (recorder --regions asia): shown grey as 'origin unknown', never judged."""
import shutil
from datetime import date, datetime, timezone

from backend import ais_lng_test as rec
from backend.service import DATA, Service

DAY = date(2026, 11, 28)


def pos(mmsi, lat, lon, name, sog=12.0, cog=45):
    return {"MessageType": "PositionReport",
            "MetaData": {"MMSI": mmsi, "ShipName": name, "time_utc": "2026-11-28 12:00:00"},
            "Message": {"PositionReport": {"Latitude": lat, "Longitude": lon, "Sog": sog, "Cog": cog}}}


def static(mmsi, name, dest, draught=11.5):
    return {"MessageType": "ShipStaticData", "MetaData": {"MMSI": mmsi},
            "Message": {"ShipStaticData": {"Name": name, "Type": 84, "Destination": dest,
                                           "Dimension": {"A": 240, "B": 50, "C": 24, "D": 22},
                                           "MaximumStaticDraught": draught}}}


def make_service(tmp_path, with_asia=True):
    core = rec.open_db(tmp_path / "core.sqlite")
    for _ in range(3):
        rec.handle_message(pos(1, 29.745, -93.872, "GAS EUROPA", sog=0.1, cog=90), core)
    rec.handle_message(static(1, "GAS EUROPA", "NL RTM"), core)
    core.commit(); core.close()
    asia = rec.open_db(tmp_path / "asia.sqlite")
    for _ in range(3):
        rec.handle_message(pos(11, 35.30, 139.80, "TOKYO ARRIVAL"), asia)        # laden, into Tokyo Bay
        rec.handle_message(pos(12, 1.20, 103.90, "BALLAST HOME"), asia)          # empty, back to load
        rec.handle_message(pos(13, 35.10, 129.00, "LIGHT SHIP", sog=0.2), asia)  # shallow draught
    rec.handle_message(static(11, "TOKYO ARRIVAL", "JP FTT"), asia)
    rec.handle_message(static(12, "BALLAST HOME", "US SAB"), asia)
    rec.handle_message(static(13, "LIGHT SHIP", "KR TYG", draught=9.4), asia)
    asia.commit(); asia.close()
    data = tmp_path / "data"
    shutil.copytree(DATA, data, ignore=shutil.ignore_patterns("prices_monthly.csv"))
    s = Service(tmp_path / "core.sqlite", data_dir=data, today=DAY)
    s._now = datetime(2026, 11, 28, 12, 10, tzinfo=timezone.utc)
    if with_asia:
        s.extra_dbs = [tmp_path / "asia.sqlite"]
    return s


def test_asia_regions_exist():
    assert "tokyo_bay" in rec.REGION_GROUPS["asia"]
    assert rec.region_of(35.3, 139.8) == "tokyo_bay"


def test_laden_asian_arrival_is_shown_grey_and_not_judged(tmp_path):
    s = make_service(tmp_path)
    by = {x["mmsi"]: x for x in s.ships()}
    t = by[11]
    assert t["origin_unknown"] is True and t["region"] == "tokyo_bay"
    assert t["best_dest"] is None and t["disagrees"] is False and t["divert_gain_usd"] is None
    assert t["position"] == "reported"                 # not dead-reckoned along a US route
    assert t["likely_lng"] is True                     # LNG-sized, declaring an Asian import port
    assert 12 not in by                                # sailing back to a US terminal: empty
    assert 13 not in by                                # shallow draught: empty
    assert "origin_unknown" not in by[1]                # priced ships keep the agreed contract


def test_context_ships_dont_change_the_counts(tmp_path):
    (tmp_path / "b").mkdir()
    with_asia, without = make_service(tmp_path).sync(), make_service(tmp_path / "b", with_asia=False).sync()
    assert with_asia["ships"] == without["ships"] and with_asia["wrong_way"] == without["wrong_way"]


def test_context_ship_endpoints_dont_break(tmp_path):
    s = make_service(tmp_path)
    r = s.recommendations(11)
    assert r["diversion"] is None
    assert s.explain(11) is not None

"""Facts about a ship for its card, the same set for every ship whatever its source.

Flag: from the first three digits of the MMSI (the ITU Maritime Identification Digits), unless a
better source (Global Fishing Watch identity data) gives it. Only common shipping flags are listed.
"""
from __future__ import annotations

import csv
import re
from pathlib import Path

_MID = {
    "Belgium": [205], "Cyprus": [209, 210, 212], "Germany": [211, 218], "Malta": [215, 229, 248, 249, 256],
    "Denmark": [219, 220], "Spain": [224, 225], "France": [226, 227, 228], "Finland": [230],
    "United Kingdom": [232, 233, 234, 235], "Gibraltar": [236], "Greece": [237, 239, 240, 241],
    "Netherlands": [244, 245, 246], "Italy": [247], "Portugal": [255], "Norway": [257, 258, 259],
    "Sweden": [265, 266], "Turkey": [271], "Russia": [273], "United States": [303, 338, 366, 367, 368, 369],
    "Bahamas": [308, 309, 311], "Bermuda": [310], "Canada": [316], "Cayman Islands": [319],
    "Mexico": [345], "Panama": [351, 352, 353, 354, 355, 356, 357, 370, 371, 372, 373],
    "Saudi Arabia": [403], "China": [412, 413, 414], "India": [419], "Iran": [422], "Japan": [431, 432],
    "South Korea": [440, 441], "Kuwait": [447], "Qatar": [466], "United Arab Emirates": [470],
    "Hong Kong": [477], "Australia": [503], "Indonesia": [525], "Malaysia": [533],
    "Marshall Islands": [538], "Philippines": [548], "Singapore": [563, 564, 565, 566],
    "Vietnam": [574], "Liberia": [636, 637], "Brazil": [710],
}
FLAG_BY_MID = {mid: c for c, mids in _MID.items() for mid in mids}

# GFW gives flags as ISO 3166 alpha-3 codes
ISO3 = {"MHL": "Marshall Islands", "LBR": "Liberia", "PAN": "Panama", "BHS": "Bahamas", "MLT": "Malta",
        "GRC": "Greece", "SGP": "Singapore", "BMU": "Bermuda", "CYP": "Cyprus", "GBR": "United Kingdom",
        "NOR": "Norway", "JPN": "Japan", "KOR": "South Korea", "CHN": "China", "HKG": "Hong Kong",
        "QAT": "Qatar", "BEL": "Belgium", "FRA": "France", "ESP": "Spain", "ITA": "Italy", "PRT": "Portugal",
        "USA": "United States", "DNK": "Denmark", "NLD": "Netherlands", "DEU": "Germany", "MYS": "Malaysia",
        "IDN": "Indonesia", "IND": "India", "ARE": "United Arab Emirates", "RUS": "Russia", "TUR": "Turkey",
        "IMN": "Isle of Man", "CYM": "Cayman Islands", "GIB": "Gibraltar", "BRA": "Brazil", "AUS": "Australia"}


def flag_from_mmsi(mmsi) -> str | None:
    s = str(mmsi or "")
    return FLAG_BY_MID.get(int(s[:3])) if len(s) == 9 and s.isdigit() else None


def flag_name(code) -> str | None:
    if not code:
        return None
    return ISO3.get(str(code).upper(), str(code))


def _norm(name) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(name or "").upper())


def load_tonnage(path) -> dict:
    """Sourced gross tonnage by IMO (data/ship_tonnage.csv): {imo: {gt, name, source}}."""
    out = {}
    if not Path(path).exists():
        return out
    with Path(path).open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            out[int(row["imo"])] = {"gt": int(row["gt"]), "name": row["name"], "source": row["source_url"]}
    return out


def sourced_gt(imo, name, tonnage: dict | None) -> dict | None:
    """The table's entry, only if the IMO and the ship's name both match (guards against a wrong IMO)."""
    t = (tonnage or {}).get(imo)
    return t if t and _norm(t["name"]) == _norm(name) else None


def ship_info(r: dict, gfw: dict | None = None, tonnage: dict | None = None) -> dict:
    """{imo, flag, length_m, beam_m, gt, draught_m, speed_kn, eta, sources} from an AIS or satellite
    row, filled in from GFW identity data (gfw) where the row has a gap.

    Gross tonnage is shown only from a public source (data/ship_tonnage.csv). GFW's tonnage
    estimate was far off for some carriers (MARVEL EAGLE: 7,500 against 128,917), so it is not shown."""
    g = gfw or {}
    imo = r.get("imo") or g.get("imo")
    flag = flag_name(r.get("flag") or g.get("flag")) or flag_from_mmsi(r.get("mmsi"))
    info = {"imo": int(imo) if str(imo or "").isdigit() and int(imo) > 0 else None,
            "flag": flag,
            "length_m": round(r["length"]) if r.get("length") else (round(g["length_m"]) if g.get("length_m") else None),
            "length_estimated": not r.get("length") and bool(g.get("length_m")),
            "beam_m": round(r["beam"]) if r.get("beam") else None,
            "gt": None, "gt_source": None,
            "draught_m": r.get("draught"),
            "speed_kn": round(r["sog"], 1) if r.get("sog") is not None else None,
            "eta": r.get("eta") or None}
    t = sourced_gt(info["imo"], r.get("name"), tonnage)
    if t:
        info["gt"], info["gt_source"] = t["gt"], t["source"]
    info["sources"] = "AIS" if r.get("position") != "predicted" else "Global Fishing Watch (satellite AIS)"
    if g and r.get("position") != "predicted":
        info["sources"] += " + Global Fishing Watch identity"
    return info

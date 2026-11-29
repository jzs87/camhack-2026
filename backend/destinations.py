"""Turn a ship's free-text AIS destination into a region: Europe, Asia, Egypt or Other.

AIS destinations are typed by the crew and messy: "NL RTM", "NLRTM", "ROTTERDAM",
"USSAB>BEZEE", "FOR ORDERS", "JP FTT". We try, in order:
  1. vague / undecided words -> None ("undecided")
  2. known terminal or port names
  3. UN/LOCODE-style country prefixes (NL, JP, ...)
Returns None when we can't tell. guess_from_course() is a fallback for ships
that are already under way with no useful destination.

Europe includes Turkey, as in DOE's export statistics.
"""
from __future__ import annotations

import re

VAGUE = ("FOR ORDER", "ORDERS", "TBA", "TBN", "TBC", "OPL", "UNKNOWN", "AWAITING", "STANDBY")

PORT_WORDS = {
    "Europe": (
        "ROTTERDAM", "GATE", "EEMSHAVEN", "ZEEBRUGGE", "DUNKIRK", "DUNKERQUE", "MONTOIR",
        "FOS", "LE HAVRE", "GRAIN", "MILFORD", "SOUTH HOOK", "DRAGON", "TEESSIDE",
        "WILHELMSHAVEN", "BRUNSBUTTEL", "BRUNSBUETTEL", "STADE", "MUKRAN", "LUBMIN",
        "SWINOUJSCIE", "SWINEMUNDE", "KLAIPEDA", "INKOO", "BARCELONA", "BILBAO", "HUELVA",
        "CARTAGENA", "SAGUNTO", "MUGARDOS", "SINES", "ROVIGO", "ADRIATIC", "LIVORNO",
        "PIOMBINO", "RAVENNA", "PANIGAGLIA", "KRK", "REVITHOUSSA", "ALEXANDROUPOLIS",
        "ALIAGA", "MARMARA", "DORTYOL", "SAROS", "GIBRALTAR",
    ),
    "Asia": (
        "TOKYO", "FUTTSU", "SODEGAURA", "CHIBA", "YOKOHAMA", "NAGOYA", "CHITA", "SAKAI",
        "HIMEJI", "OITA", "NIIGATA", "INCHEON", "PYEONGTAEK", "TONGYEONG", "BORYEONG",
        "SAMCHEOK", "DANGJIN", "DALIAN", "TIANJIN", "QINGDAO", "RUDONG", "SHANGHAI", "NINGBO",
        "ZHOUSHAN", "DAPENG", "SHENZHEN", "ZHUHAI", "BEIHAI", "FANGCHENG", "YUNG AN",
        "TAICHUNG", "KAOHSIUNG", "MAP TA PHUT", "SINGAPORE", "BATANGAS", "CAI MEP", "PANAMA",
    ),
    "Egypt": ("SOKHNA", "DAMIETTA", "EGYPT", "IDKU"),
    # India, Pakistan, Bangladesh: priced separately (West India Marker) when the extra
    # destinations are on; otherwise they count as Asia, as before.
    "South Asia": ("DAHEJ", "HAZIRA", "DABHOL", "KOCHI", "ENNORE", "MUNDRA", "PORT QASIM",
                   "MOHESHKHALI", "MATARBARI", "CHHARA", "DHAMRA", "JAFRABAD"),
}

COUNTRY_CODES = {
    "Europe": ("NL", "BE", "FR", "GB", "UK", "DE", "ES", "PT", "IT", "PL", "LT", "FI",
               "GR", "HR", "TR", "IE", "MT", "CY", "GI"),
    "Asia": ("JP", "KR", "CN", "TW", "TH", "SG", "VN", "PH", "MY", "HK", "PA"),
    "Egypt": ("EG",),
    "South Asia": ("IN", "PK", "BD"),
}
_CODE_TO_REGION = {c: r for r, codes in COUNTRY_CODES.items() for c in codes}
_US = ("US",)

# Panama ("PA") counts as Asia: a US Gulf LNG carrier heading for the canal is going to the Pacific.


def _last_leg(text: str) -> str:
    """'USSAB>NLRTM' or 'SABINE PASS - ROTTERDAM' -> the destination part."""
    for sep in (">", " TO ", " - ", "=>"):
        if sep in text:
            text = text.split(sep)[-1]
    return text.strip()


def guess_dest(raw: str | None) -> str | None:
    """Region for an AIS destination string, or None if undecided/unknown."""
    region = _guess_dest(raw)
    if region == "South Asia":
        try:
            from engine.routes import EXTRA_DESTINATIONS
        except ImportError:
            EXTRA_DESTINATIONS = False
        if not EXTRA_DESTINATIONS:
            return "Asia"
    return region


def _guess_dest(raw: str | None) -> str | None:
    if not raw:
        return None
    text = re.sub(r"[^A-Z0-9 >\-=]", " ", raw.upper())
    text = re.sub(r"\s+", " ", text).strip()
    if not text or any(v in text for v in VAGUE):
        return None
    leg = _last_leg(text)
    for region, words in PORT_WORDS.items():
        if any(w in leg for w in words):
            return region
    # LOCODE: "NLRTM", "NL RTM", "JP FTT" -> first two letters, if a known country
    m = re.match(r"^([A-Z]{2})(?:\s?[A-Z0-9]{3})?\b", leg)
    if m:
        code = m.group(1)
        if code in _CODE_TO_REGION:
            return _CODE_TO_REGION[code]
        if code in _US:
            return None          # a US port: still loading or shifting berth
        if len(leg) <= 6:        # a LOCODE for a country we don't model
            return "Other"
    return None


def is_undecided(raw: str | None) -> bool:
    if not raw or not raw.strip():
        return True
    return any(v in raw.upper() for v in VAGUE)


def guess_from_course(lat: float | None, lon: float | None, cog: float | None,
                      sog: float | None) -> str | None:
    """Rough fallback for ships under way in the Gulf of Mexico with no useful destination.

    Heading south-east towards the Yucatan Channel / Caribbean -> Asia via Panama.
    Heading east towards the Florida Straits -> Europe. Anything else -> None.
    """
    if None in (lat, lon, cog, sog) or sog < 6:
        return None
    if lon > -84 and 70 <= cog <= 130:           # through the Florida Straits, eastbound
        return "Europe"
    if lon < -84 and lat < 26 and 140 <= cog <= 200:   # south towards the Yucatan Channel
        return "Asia"
    return None

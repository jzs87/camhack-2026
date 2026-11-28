"""How much LNG a ship carries, estimated from its size (AIS length and beam).

AIS gives every ship's length and beam. LNG carriers come in a few standard sizes, so the size
picks out the class, and the class gives the tank capacity. The model's standard cargo
(Params.cargo_mmbtu, 3.6 million MMBtu) is a ~174,000 m3 carrier, so a ship's cargo is scaled from
that. All of it is an estimate: we don't know how full the tanks are or the exact ship.
"""
from __future__ import annotations

REFERENCE_M3 = 174_000     # the standard cargo's carrier (see Params.cargo_mmbtu)

# (min length m, max length m, capacity m3, class) for typical LNG-carrier size classes:
# older 125-140k m3, older membrane 145-155k, modern 170-180k, Q-Flex 210-217k, Q-Max 260-266k.
CLASSES = (
    (250, 280, 138_000, "older carrier"),
    (280, 290, 150_000, "older membrane carrier"),
    (290, 305, 174_000, "modern standard carrier"),
    (305, 330, 210_000, "Q-Flex"),
    (330, 360, 266_000, "Q-Max"),
)
WIDE_BEAM_M = 48.0          # the newest 290-305 m ships are wider and carry ~180,000 m3


def capacity(length: float | None, beam: float | None = None) -> dict | None:
    """{"m3", "class"} for a ship of this size, or None when the size is unknown or not a carrier."""
    if not length:
        return None
    for lo, hi, m3, name in CLASSES:
        if lo <= length < hi:
            if m3 == 174_000 and beam and beam >= WIDE_BEAM_M:
                return {"m3": 180_000, "class": "modern wide carrier"}
            return {"m3": m3, "class": name}
    return None


def cargo_mmbtu(length: float | None, beam: float | None, standard: float) -> float | None:
    """Estimated cargo in MMBtu, scaled from the standard cargo by tank capacity."""
    c = capacity(length, beam)
    return None if c is None else round(standard * c["m3"] / REFERENCE_M3, -3)

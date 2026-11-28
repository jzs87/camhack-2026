"""Show every ship near an LNG terminal and why it is (or isn't) counted as LNG.

    python3 -m backend.diagnose "/path/to/ais_lng.sqlite"
"""
import sqlite3
import sys

from . import ais_lng_test as rec


def main(path):
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    rows = [r for r in rec.summarise(db, rec.load_names())
            if r.get("term_km") is not None and r["term_km"] <= 10]
    rows.sort(key=lambda r: (r["terminal"], r["term_km"]))
    print(f"{'terminal':20} {'km':>4} {'name':24} {'type':>4} {'len':>4} {'beam':>4} "
          f"{'draught':>7} {'kn':>4}  label")
    for r in rows:
        f = lambda v, fmt: format(v, fmt) if v is not None else "-"
        print(f"{r['terminal'][:20]:20} {r['term_km']:4.1f} {(r.get('name') or '?')[:24]:24} "
              f"{f(r.get('ship_type'), '4d'):>4} {f(r.get('length'), '4.0f'):>4} "
              f"{f(r.get('beam'), '4.0f'):>4} {f(r.get('draught'), '7.1f'):>7} "
              f"{f(r.get('sog'), '4.1f'):>4}  {r.get('label') or '-'}")
    print(f"\n{len(rows)} ships within 10 km of a terminal; "
          f"{sum(1 for r in rows if r.get('length') is None)} haven't sent their size.")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(rec.DB_PATH))

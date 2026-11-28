"""Build data/doe_flows_monthly.csv from DOE's cargo-by-cargo workbook
"U.S. LNG Exports and Re-Exports Details (Jan 2016 - Sep 2026).xlsx", sheet "By Vessel and ISO Container".

usage (from the repo root; download the workbook from
https://www.energy.gov/hgeo/articles/natural-gas-imports-and-exports-monthly-2026 first):
    python3 data/tools/make_doe_flows.py <workbook.xlsx> <its URL> data/doe_flows_monthly.csv \
        2021-01 2022-12 2025-10 2026-12

Region groups: Europe includes the UK and Turkiye; Asia is South, Southeast and East Asia;
Middle East, Latin America, Africa (except Egypt) and Canada count as "other".

Counts Activity = Exports, Mode of Transport = Vessel (no ISO containers, no re-exports of foreign gas).
Per month and region: bcf = sum of volumes; cargoes = distinct (date, tanker, terminal), since one
cargo can be split across several export licences. spot_share is left blank: DOE's "Docket Term" is
the term of the export licence, not how the cargo was sold.
"""
import collections
import csv
import sys
from datetime import date, datetime

import openpyxl

EUROPE = {"Belgium", "Croatia", "Finland", "France", "Germany", "Greece", "Italy", "Lithuania", "Malta",
          "Netherlands", "Poland", "Portugal", "Spain", "Turkey", "Turkiye", "Türkiye", "United Kingdom"}
ASIA = {"Bangladesh", "China", "India", "Indonesia", "Japan", "Malaysia", "Pakistan", "Philippines",
        "Singapore", "South Korea", "Korea", "Taiwan", "Thailand", "Vietnam"}
REGIONS = ("europe", "asia", "egypt", "other")

src, url, out = sys.argv[1:4]
windows = list(zip(sys.argv[4::2], sys.argv[5::2]))
ws = openpyxl.load_workbook(src, read_only=True, data_only=True)["By Vessel and ISO Container"]
it = ws.iter_rows(values_only=True)
hdr = next(it)
col = {}
for j, n in enumerate(hdr):
    if n and n not in col:
        col[n] = j

bcf = collections.defaultdict(float)
cargo_keys = collections.defaultdict(set)
other = set()
for r in it:
    d = r[col["Arrival/Departure Date"]]
    if not isinstance(d, (datetime, date)):
        continue
    if r[col["Activity"]] != "Exports" or r[col["Mode of Transport"]] != "Vessel":
        continue
    m = d.strftime("%Y-%m")
    if not any(a <= m <= b for a, b in windows):
        continue
    country = str(r[col["Country"]] or "").strip()
    reg = "europe" if country in EUROPE else "asia" if country in ASIA else "egypt" if country == "Egypt" else "other"
    if reg == "other":
        other.add(country)
    bcf[m, reg] += float(r[col["Volume (MMCF)"]] or 0) / 1000
    cargo_keys[m, reg].add((d.date() if isinstance(d, datetime) else d, r[col["Tanker"]], r[col["Point of Entry or Exit"]]))

months = sorted({m for m, _ in bcf})
with open(out, "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["month", "region", "bcf", "cargoes", "spot_share", "source_url"])
    for m in months:
        for reg in REGIONS:
            w.writerow([m, reg, round(bcf[m, reg], 3), len(cargo_keys[m, reg]), "", url])

print("counted as 'other':", ", ".join(sorted(other)))
for m in months:
    t = sum(bcf[m, r] for r in REGIONS)
    n = sum(len(cargo_keys[m, r]) for r in REGIONS)
    print(m, f"{t:6.1f} Bcf {n:4d} cargoes ", " ".join(f"{r} {bcf[m, r] / t:4.0%}" for r in REGIONS))

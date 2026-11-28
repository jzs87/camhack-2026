import io
import json
import zipfile

from backend.build_prices_monthly import build_rows, eurusd_monthly, read_sheet, world_bank_monthly


def tiny_xlsx():
    """A minimal workbook shaped like the World Bank file: title rows, header row, YYYYMmm rows."""
    strings = ["World Bank Commodity Price Data", "Natural gas, US", "Natural gas, Europe",
               "Liquefied natural gas, Japan", "2022M01", "2022M02"]
    ss = "".join(f"<si><t>{s}</t></si>" for s in strings)
    def row(r, cells):
        return f'<row r="{r}">' + "".join(cells) + "</row>"
    s = lambda ref, i: f'<c r="{ref}" t="s"><v>{i}</v></c>'
    n = lambda ref, v: f'<c r="{ref}"><v>{v}</v></c>'
    sheet = ("<worksheet xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'><sheetData>"
             + row(1, [s("A1", 0)])
             + row(5, [s("B5", 1), s("C5", 2), s("D5", 3)])
             + row(7, [s("A7", 4), n("B7", 4.38), n("C7", 28.5), n("D7", 15.1)])
             + row(8, [s("A8", 5), n("B8", 4.69), n("C8", 27.4), n("D8", 15.6)])
             + "</sheetData></worksheet>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/sharedStrings.xml",
                   f"<sst xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'>{ss}</sst>")
        z.writestr("xl/workbook.xml",
                   "<workbook xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main' "
                   "xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'><sheets>"
                   "<sheet name='AFOSHEET' sheetId='1' r:id='rId1'/>"
                   "<sheet name='Monthly Prices' sheetId='2' r:id='rId2'/></sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels",
                   "<Relationships xmlns='http://schemas.openxmlformats.org/package/2006/relationships'>"
                   "<Relationship Id='rId1' Target='worksheets/sheet1.xml'/>"
                   "<Relationship Id='rId2' Target='worksheets/sheet2.xml'/></Relationships>")
        z.writestr("xl/worksheets/sheet2.xml", sheet)
    return buf.getvalue()


def test_world_bank_parse_and_rows():
    wb = world_bank_monthly(read_sheet(tiny_xlsx()))
    assert wb["2022-01"] == {"hh": 4.38, "ttf": 28.5, "lng_japan": 15.1}
    fx = {"2022-01": 1.13, "2022-02": 1.13}
    rows = build_rows(wb, fx, {"2022-02": (24.0, "https://example.org/jkm")}, ["2022-01:2022-12"])
    assert [r["month"] for r in rows] == ["2022-01", "2022-02"]
    assert rows[0]["ttf_eur_mwh"] == round(28.5 * 3.412 / 1.13, 3) and rows[0]["jkm_estimate"] == "true"
    assert rows[1]["jkm_usd"] == 24.0 and rows[1]["jkm_estimate"] == "false"
    assert "example.org/jkm" in rows[1]["source_url"]


def test_eurusd_monthly_average():
    raw = json.dumps({"chart": {"result": [{"timestamp": [1641024000, 1641110400, 1643702400],
                                            "indicators": {"quote": [{"close": [1.12, 1.14, None]}]}}]}})
    assert abs(eurusd_monthly(raw.encode())["2022-01"] - 1.13) < 1e-9


def test_futures_fill_months_after_world_bank():
    wb = {"2024-12": {"hh": 3.0, "ttf": 13.9, "lng_japan": 12.8}}
    fx = {"2024-12": 1.05, "2026-10": 1.10}
    fut = {"hh": {"2024-12": 9.9, "2026-10": 3.2}, "ttf_eur": {"2024-12": 99.0, "2026-10": 88.0}}
    rows = build_rows(wb, fx, {"2026-10": (27.0, "https://example.org/jkm")}, ["2024-01:2026-12"], fut)
    assert [r["month"] for r in rows] == ["2024-12", "2026-10"]
    assert rows[0]["hh_usd"] == 3.0                      # World Bank wins where it has data
    assert rows[1]["hh_usd"] == 3.2 and rows[1]["ttf_eur_mwh"] == 88.0
    assert "NG=F" in rows[1]["source_url"] and rows[1]["jkm_estimate"] == "false"

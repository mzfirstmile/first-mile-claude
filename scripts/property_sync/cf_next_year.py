#!/usr/bin/env python3
"""Next-year NOI from each property's latest cash-flow workbook (Morris 2026-12-21: the
accounting team's cash-flow forecast beats the approved budget for next year).

  python3 cf_next_year.py OUT_DIR [--year 2027]

Looks in <property>/4 - Accounting/A. Month_Quarter Financials/CASH FLOW (any depth) for the
newest .xlsx whose next-year cash-flow sheet ("Cash Flow 12.31.<yr>", "CASH FLOW <yr>") has a
"Net Operating Income" line. Revenue = TOTAL INCOME for the year from a "... NOI Comparison"
sheet when there is one, else from the "<yr> Budget" sheet; opex = revenue − NOI.
Writes/merges OUT_DIR/next_year_cf.json for finalize.py. Hand-set keys already in that file
(free_rent, narrative) are kept unless the workbook's NOI changed.
"""
import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import PROPERTIES, dropbox_root  # noqa: E402

FOLDER = "4 - Accounting/A. Month_Quarter Financials/CASH FLOW"


def num(v):
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        t = v.replace(",", "").replace("$", "").strip()
        neg = t.startswith("(") and t.endswith(")")
        try:
            x = float(t.strip("()"))
            return -x if neg else x
        except ValueError:
            return None
    return None


def label_value(ws, pat):
    """First numeric value to the right of a cell matching pat."""
    for row in ws.iter_rows(values_only=True):
        for i, c in enumerate(row):
            if isinstance(c, str) and re.search(pat, c, re.I):
                for v in row[i + 1:]:
                    x = num(v)
                    if x is not None:
                        return x
    return None


def total_income(wb, yr):
    for ws in wb.worksheets:
        if re.search(r"noi comparison", ws.title, re.I):
            hdr, rows = None, list(ws.iter_rows(values_only=True))
            for r in rows:
                if any(str(c).strip() == str(yr) for c in r if c is not None):
                    hdr = r
                    break
            for r in rows:
                if r and any(isinstance(c, str) and re.search(r"total income", c, re.I) for c in r) and hdr:
                    col = [i for i, c in enumerate(hdr) if c is not None and str(c).strip() == str(yr)][0]
                    vals = [num(v) for v in r[col:col + 2]]   # value sits under or next to the year label
                    for v in vals:
                        if v:
                            return v
    for ws in wb.worksheets:
        if re.fullmatch(rf"\s*{yr}\s+budget\s*", ws.title, re.I):
            for r in ws.iter_rows(values_only=True):
                if any(isinstance(c, str) and re.search(r"^\s*total income\s*$", c, re.I) for c in r):
                    for i, c in enumerate(r):
                        if isinstance(c, str) and re.search(r"total income", c, re.I):
                            # annual total is the second number after the label (first is $/SF)
                            nums = [num(v) for v in r[i + 1:] if num(v) is not None]
                            return nums[1] if len(nums) > 1 else (nums[0] if nums else None)
    return None


def read(path, yr):
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    cf = [ws for ws in wb.worksheets if re.search(rf"cash flow.*{yr}", ws.title, re.I)]
    if not cf:
        return None
    noi = label_value(cf[0], r"^\s*net operating income")
    if not noi:
        return None
    rev = total_income(wb, yr)
    out = {"year": yr, "noi": round(noi, 2),
           "source": f"{path.name} ({dt.date.fromtimestamp(path.stat().st_mtime):%m/%d/%y}), sheet '{cf[0].title.strip()}'"}
    if rev:
        out["revenue"], out["opex"] = round(rev, 2), round(rev - noi, 2)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out_dir")
    ap.add_argument("--year", type=int, default=dt.date.today().year + 1)
    a = ap.parse_args()
    root = dropbox_root()
    out_f = Path(a.out_dir) / "next_year_cf.json"
    cur = json.loads(out_f.read_text()) if out_f.exists() else {}
    for p in PROPERTIES:
        folder = root / p["folder"] if p.get("folder") else None
        if folder is None or not (folder / FOLDER).exists():
            continue
        files = sorted((f for f in (folder / FOLDER).rglob("*.xlsx") if not f.name.startswith("~")),
                       key=lambda f: f.stat().st_mtime, reverse=True)
        for f in files[:6]:
            try:
                r = read(f, a.year)
            except Exception as e:  # noqa: BLE001
                print(f"  skip {f.name}: {e}")
                continue
            if r:
                old = cur.get(p["id"]) or {}
                if old.get("year") == r["year"] and abs((old.get("noi") or 0) - r["noi"]) < 1:
                    r = {**old, **r}            # same workbook figure: keep hand-set free rent / narrative
                elif old.get("year") == r["year"] and old.get("changes"):
                    r["changes"] = old["changes"]
                    print(f"  CHECK {p['name']}: workbook NOI changed; confirm it does not already include: "
                          + "; ".join(c["reason"] for c in old["changes"]))
                if "revenue" not in r:
                    print(f"  {p['name']}: no TOTAL INCOME found in {f.name}; NOI only — check revenue")
                cur[p["id"]] = r
                print(f"{p['name']}: {a.year} NOI {r['noi']:,.0f} from {r['source']}")
                break
    out_f.write_text(json.dumps(cur, indent=1))


if __name__ == "__main__":
    main()

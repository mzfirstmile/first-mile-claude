#!/usr/bin/env python3
"""The ongoing underwriting is the source of truth (Morris 2026-12-23): update it first, then the PDF and site.
Compares NOI for every year shown on the site / PDF with the property's underwriting file; exits 1 on any gap.
usage: uw_check.py <work folder>"""
import datetime as dt, glob, json, os, sys, warnings
from concurrent.futures import ProcessPoolExecutor
import openpyxl
warnings.filterwarnings("ignore")
ROOT = os.path.expanduser("~/Library/CloudStorage/Dropbox-FirstMileProp/")
A = "Annual CF - Current Q4 2026"
# pid: (file, sheet, NOI row, year row or first year, unit, [first col, last col])
SPEC = {
    "recqfxJfdqCXCLOuD": ("2.1*/61 S*/0*/H*/Ongoing*/61 SP*v16 2026.xlsx", A, 33, 6, 1, 4, 14),
    "recQX1kpeJKqIzvkU": ("2.1*/Paramus Plaza/0*/H*/ongoing*/*v10 2026.xlsx", A, 32, 6, 1, 5, 11),
    "recUUsUChvL3yQ96g": ("2.1*/340*/0*/H*/340 Ongoing*/*2026 actuals v3.xlsx", "Monthly CF", 31, 4, 1, 3, 90),
    "recF3zFKbY4wJ4P40": ("2.1*/1700*/0*/H*/ReCap*/2026/*V16*.xlsx", "Monthly CF", 119, 4, 1, 3, 80),
    "recRBRiverCentr01": ("2.1*/Red Bank*/Und*/*12.30.26 v2.xlsx", "Cash Flows", 38, "2026", 1000, 3, 8),
    "recxF4R64gbb5Sowj": ("2.1*/575*/0*/H*/10 Year Cash Flow/*v12.xlsx", "10 Year Cash Flow", 67, "2026,2027,0,2028,2029,2030,2031", 1, 2, 8),
    "prop_deforest": ("2.1*/1 & 25*/0*/H*/*v23 12.30.xlsx", "Monthly CF", 145, 4, 1, 3, 80),
    "prop_132_40_metropolitan": ("2.2*/132*/**/132-140 Metro UW v13*.xlsx", "Monthly CF", 58, 4, 1, 3, 90),
    "prop_60_18_metropolitan": ("2.2*/60-18*/**/60-18 Metro Uw 12.30.26.xlsx", "Summary", 26, 7, 1, 19, 120),
}   # 41 Flatbush has no underwriting


def run(job):
    pid, work = job
    pat, sheet, row, yr, unit, a, b = SPEC[pid]
    f = [x for x in glob.glob(ROOT + pat, recursive=True) if "~$" not in x and "/Archive/" not in x]
    if len(f) != 1:
        return pid, [f"{len(f)} underwriting files match {pat}"]
    s = openpyxl.load_workbook(f[0], data_only=True)[sheet]
    uw = {}
    for i, c in enumerate(range(a, b + 1)):
        v = s.cell(row, c).value
        if isinstance(yr, int):
            d = s.cell(yr, c).value
            y = d.year if isinstance(d, dt.datetime) else None
        else:
            ys = [int(x) for x in yr.split(",")]
            y = (ys[i] if i < len(ys) else None) if len(ys) > 1 else ys[0] + i
        if y and isinstance(v, (int, float)):
            uw[y] = uw.get(y, 0) + v * unit
    bad = []
    for y in json.load(open(f"{work}/{pid}_forecast.json"))["data"]["years"]:
        n, u = y.get("noi"), uw.get(y["year"])
        g = lambda k: y.get(k) or 0
        cash = n - g("capex") - g("tilc") - g("debt_service") - g("ga") + g("reserve_draw") + g("termination_income") + g("reserve_release") - g("reserve_deposits")
        if y.get("cash_flow_after_debt") is not None and min(abs(cash - y["cash_flow_after_debt"]), abs(cash - g("reserve_release") + g("reserve_deposits") - y["cash_flow_after_debt"])) > 5:
            bad.append(f"{y['year']}: cash after debt {y['cash_flow_after_debt']:,.0f} does not add up ({cash:,.0f})")
        if u is None:
            bad.append(f"{y['year']}: not in the underwriting")
        elif abs(n - u) > max(2500, abs(u) * .001):
            bad.append(f"{y['year']}: PDF NOI {n:,.0f}, underwriting {u:,.0f} ({n - u:+,.0f})")
    return pid, bad


if __name__ == "__main__":
    work = sys.argv[1]
    with ProcessPoolExecutor(3) as ex:
        res = list(ex.map(run, [(p, work) for p in SPEC]))
    for p, bad in res:
        print(p, "ok" if not bad else "MISMATCH " + " | ".join(bad))
    sys.exit(any(b for _, b in res))

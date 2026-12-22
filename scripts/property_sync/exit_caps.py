#!/usr/bin/env python3
"""Levered IRR / equity multiple by exit cap for every deal with projected returns (Morris 2026-12-22).

Reads the levered cash flow, sale price and exit cap from each current underwriting file (cached values, so the
file must have been calculated in Excel), moves only the sale price, and writes <work>/exit_cap.json, which
finalize.py attaches to `returns`. A deal is written only if the base case reproduces the reported IRR and
multiple. Everything else in the model stays put, including any refinance before the sale.

  python3 exit_caps.py ~/fm-jobs/property-sync/work
"""
import glob
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import date, datetime
from pathlib import Path

import openpyxl

ROOT = os.path.expanduser("~/Library/CloudStorage/Dropbox-FirstMileProp/")
CAPS = [0.0675, 0.07, 0.0725, 0.075, 0.0775]
A61 = "Annual CF - Current Q4 2026"
# cf / dates: (sheet, row, first col, last col) · price, cap: (sheet, cell) · cost: share of price paid at sale
# t12 / t12_rows: NOI of the 12 months before the sale with free rent added back (cells x weight, or Monthly CF rows)
# cost includes the 3.5% NJ Graduated Percent Fee on the five NJ deals (Morris 2026-12-22)
# dates None = yearly periods with a plain IRR · sale: date when the file has no dated columns
SPEC = {
    "recqfxJfdqCXCLOuD": dict(file="2.1*/61 S*/0*/H*/Ongoing*/61 SP*v12 2026.xlsx", cf=("Current Returns Summary", 73, "D", "N"),
                              dates=("Current Returns Summary", 9, "D", "N"), price=(A61, "C80"), cap=("Assumptions", "C8"), cost=.065,   # 3% + 3.5% NJ seller fee
                             
                              t12=[(A61, "I34", 1)]),
    "recQX1kpeJKqIzvkU": dict(file="2.1*/Paramus Plaza/0*/H*/ongoing*/*v8 2026.xlsx", cf=("Current Returns Summary", 67, "D", "L"),
                              dates=("Current Returns Summary", 9, "D", "L"), labels="Exit Cap Sensitivity", cost=.065,
                              t12=[(A61, "K32", .5), (A61, "L32", 1)]),
    "recUUsUChvL3yQ96g": dict(file="2.1*/340*/0*/H*/340 Ongoing*/*2026 actuals.xlsx", cf=("Monthly CF", 105, "C", "EE"),
                              dates=("Monthly CF", 4, "C", "EE"), price=("Summary", "H18"), cap=("Summary", "H15"), cost=.075, t12_rows=[(31, 1), (9, -1)]),
    "recF3zFKbY4wJ4P40": dict(file="2.1*/1700*/0*/H*/ReCap*/2026/*V14*.xlsx", cf=("Monthly CF", 251, "C", "EE"),
                              dates=("Monthly CF", 4, "C", "EE"), price=("Summary", "H20"), cap=("Summary", "H17"), cost=.03, t12_rows=[(119, 1), (39, -1)]),
    "recRBRiverCentr01": dict(file="2.1*/Red Bank*/Und*/*12.22.26.xlsx", cf=("Summary", 62, "B", "L"), dates=None, sale="2030-12-31",
                              price=("Summary", "C29"), cap=("Summary", "C27"), cost=.035, t12=[("Cash Flows", "G38", 1)]),   # NJ fee only: the file takes no other selling cost off its exit
    "prop_deforest": dict(file="2.1*/1 & 25*/0*/H*/*v21 11.18 with NJ seller fee.xlsx", cf=("Equity Waterfall", 17, "C", "EE"),
                          dates=("Equity Waterfall", 13, "C", "EE"), price=("Summary", "H20"), cap=("Summary", "H16"), cost=.08, t12_rows=[(145, 1), (47, -1)]),
    "prop_132_40_metropolitan": dict(file="2.2*/132*/**/*cenarios v4*.xlsx", cf=("3 Scenario - Modeling", 48, "C", "H"), dates=None,
                                     sale="2031-12-31", price=("3 Scenario - Modeling", "H11"), cap=("3 Scenario - Modeling", "B5"), cost=.04, t12=[("3 Scenario - Modeling", "H9", 1)]),
    "prop_60_18_metropolitan": dict(file="2.2*/60-18*/**/60-18 Metro Uw 12.22.26.xlsx", cf=("Summary", 49, "S", "DK"),
                                    dates=("Summary", 7, "S", "DK"), price=("Summary", "M46"), cap=("Summary", "B35"), cost=.04, t12=[("Summary", "M@NOI", 1)]),
}


def irr(cf, ds):
    t = [(d - ds[0]).days / 365 for d in ds] if ds else range(len(cf))
    lo, hi = -0.9, 3.0
    for _ in range(200):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if sum(c / (1 + m) ** x for c, x in zip(cf, t)) > 0 else (lo, m)
    return (lo + hi) / 2


MULT = [lambda c: sum(x for x in c if x > 0) / -sum(x for x in c if x < 0), lambda c: 1 + sum(c) / -c[0]]


def run(job):
    pid, ret = job
    s = SPEC[pid]
    f = glob.glob(ROOT + s["file"], recursive=True)
    f = [x for x in f if "~$" not in x and "/Archive/" not in x]
    if len(f) != 1:
        return pid, f"{len(f)} files match {s['file']}"
    wb = openpyxl.load_workbook(f[0], data_only=True)
    row = lambda q: [c.value for c in wb[q[0]][f"{q[2]}{q[1]}:{q[3]}{q[1]}"][0]]
    cf = [v if isinstance(v, (int, float)) else 0 for v in row(s["cf"])]
    ds = [d.date() for d in row(s["dates"]) if isinstance(d, datetime)] if s["dates"] else None
    if ds:
        cf = cf[:len(ds)]
    last = max(i for i, v in enumerate(cf) if v)      # the sale is the last period with cash
    cf, ds = cf[:last + 1], ds[:last + 1] if ds else None
    if s.get("labels"):
        lab = {str(r[1].value or r[0].value): next((c.value for c in r[2:] if isinstance(c.value, (int, float))), None) for r in wb[s["labels"]].iter_rows(max_row=9)}
        cap = lab["Base case exit cap"]
        price = lab["Forward 12-month NOI at sale"] / cap
    else:
        price, cap = (wb[q[0]][q[1]].value for q in (s["price"], s["cap"]))
    base = irr(cf, ds)
    mult = next((m for m in MULT if abs(m(cf) - ret["emx"]) < .006), None)
    if abs(base - ret["irr"]) > .0006 or mult is None:
        return pid, f"base case does not tie: IRR {base:.4f} vs {ret['irr']}, multiple {[round(m(cf), 4) for m in MULT]} vs {ret['emx']}"

    if s.get("t12_rows"):
        m, end = wb["Monthly CF"], next(c.column for c in wb["Monthly CF"][4] if isinstance(c.value, datetime) and c.value.date() == ds[-1])
        t12 = sum(k * (m.cell(q, c).value or 0) for q, k in s["t12_rows"] for c in range(end - 11, end + 1))
    else:
        t12 = 0
        for sh, a, k in s["t12"]:
            if "@" in a:      # column @ row label (column G)
                col, lab_ = a.split("@")
                a = col + str(next(c.row for c in wb[sh]["G"] if c.value == lab_))
            t12 += k * wb[sh][a].value

    def at(c):
        x = cf[:-1] + [cf[-1] + price * (cap / c - 1) * (1 - s["cost"])]
        return {"cap": c, "irr": round(irr(x, ds), 4), "emx": round(mult(x), 4), "price": round(price * cap / c * (1000 if price < 1e6 else 1))}
    return pid, {"sale_date": ds[-1].isoformat() if ds else s["sale"], "base_cap": round(cap, 5), "implied_cap": round(t12 / price, 5), "t12_noi": round(t12 * (1000 if price < 1e6 else 1)), "base": at(cap),
                 "rows": [at(c) for c in CAPS], "source": Path(f[0]).name}


def main():
    work = Path(sys.argv[1]).expanduser()
    jobs = []
    for pid in SPEC:
        d = json.loads((work / f"{pid}_forecast.json").read_text())
        jobs.append((pid, d.get("data", d)["returns"]))
    out, bad = {}, 0
    with ProcessPoolExecutor(4) as ex:
        for pid, r in ex.map(run, jobs):
            if isinstance(r, str):
                bad += 1
                print("PROBLEM", pid, r)
            else:
                out[pid] = r
                print(pid[:12], r["sale_date"], f"base {r['base_cap']:.2%} implied {r['implied_cap']:.2%} {r['base']['irr']:.1%} {r['base']['emx']:.2f}x |",
                      " ".join(f"{x['cap']:.2%}:{x['irr']:.1%}/{x['emx']:.2f}x" for x in r["rows"]))
    (work / "exit_cap.json").write_text(json.dumps(out, indent=1))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()

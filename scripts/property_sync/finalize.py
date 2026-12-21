#!/usr/bin/env python3
"""Last step before upload: make the snapshot JSONs agree with the books.

  python3 finalize.py DIR [--dist DIR/distribution_history.json]

For every <property_id>_<kind>.json in DIR:
  stacking  – tenant naming rules (Lincoln National Life → "… (Osaic)").
  forecast  – current + next year revenue / opex / NOI replaced by gl_totals.py
              (closed actuals + budget for open months; approved budget), cash flow
              after debt recomputed; `history` = prior years since acquisition
              (actual NOI from the GL tables + distributions/AMF from the tax-return /
              ledger history). 575 Broadway gets no distributions (no FM ownership).
Prints every year whose NOI moved more than 2% so the narrative can be checked,
then rewrites the files in place. Upload with push_snapshot.py afterwards.
"""
import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gl_totals import totals  # noqa: E402

NO_DISTRIBUTIONS = {"recxF4R64gbb5Sowj"}          # 575 Broadway – FM has no ownership
SKIP_BOOKS = {"recRBRiverCentr01"}                # Red Bank: Paramount COA, not loaded by sync_gl
RENAMES = [(re.compile(r"^Lincoln National( Life)?(?! .*Osaic).*$", re.I), "Lincoln National Life (Osaic)")]


def rename(t):
    if not t:
        return t
    for rx, new in RENAMES:
        if rx.match(t.strip()):
            return new
    return t


def fix_stacking(d):
    for b in d["data"].get("buildings", []):
        for f in b.get("floors", []):
            for s in f.get("suites", []):
                s["tenant"] = rename(s.get("tenant"))
    for p in d["data"].get("pipeline", []) or []:
        p["tenant"] = rename(p.get("tenant"))


def fix_forecast(d, dist):
    pid, data = d["property_id"], d["data"]
    cur = dt.date.today().year
    years = sorted({y["year"] for y in data["years"]} | set(range(cur - 6, cur)))
    gl = totals(pid, years)
    warn = []
    for y in data["years"]:
        g = gl.get(y["year"]) or gl.get(str(y["year"]))
        if pid in SKIP_BOOKS or y["year"] > cur + 1 or not g or not g.get("revenue"):
            continue
        # current year: only when closed months exist (a budget-only current year can be
        # stale, e.g. 132-40 Metro's 2026 budget still assumes Walgreens all year)
        if y["year"] == cur and not g.get("actual_months"):
            continue
        old = y.get("noi") or 0
        y["noi_workbook"] = old
        y["revenue"], y["opex"], y["noi"] = round(g["revenue"], 2), round(g["opex"], 2), round(g["noi"], 2)
        y["basis"] = g["basis"]
        y["actual_months"] = g.get("actual_months", [])
        if old and abs(y["noi"] - old) / abs(old) > 0.02:
            warn.append(f"{pid} {y['year']}: NOI workbook {old:,.0f} → books {y['noi']:,.0f}")
        y["cash_flow_after_debt"] = round(y["noi"] - (y.get("capex") or 0) - (y.get("tilc") or 0)
                                          - (y.get("debt_service") or 0) + (y.get("reserve_draw") or 0), 2)
    dh = {r["year"]: r for r in (dist.get(pid) or [])}
    hist = []
    for y in years:
        if y >= cur:
            continue
        g = gl.get(y) or gl.get(str(y)) or {}
        row = {"year": y}
        if g.get("revenue") and g.get("basis") == "actual":
            row.update(revenue=round(g["revenue"], 2), opex=round(g["opex"], 2), noi=round(g["noi"], 2))
        if pid not in NO_DISTRIBUTIONS and y in dh:
            row.update(distributed=dh[y].get("distributed"), amf=dh[y].get("amf"),
                       distribution_source=dh[y].get("source"), distribution_confidence=dh[y].get("confidence"))
        if len(row) > 1:
            hist.append(row)
    data["history"] = hist
    if pid in NO_DISTRIBUTIONS:
        for y in data["years"]:
            y.pop("distribution", None)
        data["no_distributions"] = True
    elif cur in dh:
        data["distributed_ytd"] = {"year": cur, "amount": dh[cur].get("distributed"),
                                   "source": dh[cur].get("source")}
    return warn


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--dist")
    a = ap.parse_args()
    d = Path(a.dir)
    dist = json.loads(Path(a.dist or d / "distribution_history.json").read_text())
    warns = []
    for f in sorted(d.glob("*_*.json")):
        if f.name == "distribution_history.json":
            continue
        snap = json.loads(f.read_text())
        if snap.get("kind") == "stacking":
            fix_stacking(snap)
        elif snap.get("kind") == "forecast":
            warns += fix_forecast(snap, dist)
        else:
            continue
        f.write_text(json.dumps(snap, indent=1))
        print("finalized", f.name)
    for w in warns:
        print("CHECK NARRATIVE:", w)


if __name__ == "__main__":
    main()

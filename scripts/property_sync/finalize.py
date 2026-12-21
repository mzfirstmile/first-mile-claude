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


def fmt_m(v):
    return f"${v/1e6:.2f}M" if abs(v) >= 1e6 else f"${v/1e3:,.0f}K"


def add_anoi_roe(pid, data, gl, cur, fr_uw, eq):
    """ANOI = NOI + free rent (books concession lines for book years, the UW file
    otherwise); return on equity = operating distributions / contributed equity."""
    def fr_for(year, row):
        g = gl.get(year) or gl.get(str(year)) or {}
        if pid not in SKIP_BOOKS and g.get("revenue") and row.get("basis", g.get("basis")) in ("actual", "actual+budget", "budget") \
                and year <= cur + 1:
            return g.get("free_rent") or 0
        v = fr_uw.get(str(year))
        return None if v is None else round(v)
    for row in data.get("history", []) + data["years"]:
        fr = fr_for(row["year"], row)
        row.pop("free_rent", None); row.pop("anoi", None)
        if fr is not None and row.get("noi") is not None:
            row["free_rent"], row["anoi"] = fr, round(row["noi"] + fr, 2)
    for y in data["years"]:
        if y["year"] == cur + 1 and y.get("free_rent"):
            note = f" Free rent of {fmt_m(y['free_rent'])} is in this NOI; ANOI with it added back is {fmt_m(y['anoi'])}."
            y["narrative"] = re.sub(r" Free rent of \$[^.]*\.\d*[MK]? is in this NOI;[^.]*\.\d*[MK]?\.", "", y.get("narrative") or "") + note
    data.pop("equity_basis", None)
    if not eq or data.get("no_distributions"):
        return
    amt = float(eq["amount"])
    data["equity_basis"] = {"amount": amt, "label": eq.get("label", "")}
    for h in data.get("history", []):
        if h.get("distributed") is not None:
            op = h["distributed"] - (h.get("capital") or 0)
            h["roe"] = round(op / amt, 4)
    ytd = data.get("distributed_ytd")
    for y in data["years"]:
        y.pop("roe", None); y.pop("roe_ytd", None)
        if y["year"] == cur and ytd and ytd.get("amount") is not None:
            op = ytd["amount"] - (ytd.get("capital") or 0) - (ytd.get("amf_included") or 0)
            y["roe"], y["roe_ytd"] = round(op / amt, 4), True
        elif y.get("distribution") is not None:
            y["roe"] = round((y["distribution"] - (y.get("distribution_capital") or 0)) / amt, 4)


def fix_forecast(d, dist, fr_map=None, eq_map=None):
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
            row.update(distributed=dh[y].get("distributed"), amf=dh[y].get("amf"), capital=dh[y].get("capital"),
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
                                   "capital": dh[cur].get("capital"), "amf_included": dh[cur].get("amf_included"),
                                   "source": dh[cur].get("source")}
    add_anoi_roe(pid, data, gl, cur, (fr_map or {}).get(pid) or {}, (eq_map or {}).get(pid))
    return warn


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--dist")
    a = ap.parse_args()
    d = Path(a.dir)
    dist = json.loads(Path(a.dist or d / "distribution_history.json").read_text())
    # free_rent.json {pid: {year: $}} from the UW files; equity.json {pid: {amount, label}}
    # from the books — both live in the work folder (never the repo)
    fr_map = json.loads((d / "free_rent.json").read_text()) if (d / "free_rent.json").exists() else {}
    eq_map = json.loads((d / "equity.json").read_text()) if (d / "equity.json").exists() else {}
    warns = []
    for f in sorted(d.glob("*_*.json")):
        if f.name in ("distribution_history.json", "free_rent.json", "equity.json"):
            continue
        snap = json.loads(f.read_text())
        if snap.get("kind") == "stacking":
            fix_stacking(snap)
        elif snap.get("kind") == "forecast":
            warns += fix_forecast(snap, dist, fr_map, eq_map)
        else:
            continue
        f.write_text(json.dumps(snap, indent=1))
        print("finalized", f.name)
    for w in warns:
        print("CHECK NARRATIVE:", w)


if __name__ == "__main__":
    main()

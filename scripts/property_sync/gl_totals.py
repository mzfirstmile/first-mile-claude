#!/usr/bin/env python3
"""Year totals per property from the GL tables: closed actuals + budget for the rest.

  python3 gl_totals.py --property 61 [--years 2026 2027]
Prints JSON: {year: {revenue, opex, noi, actual_months:[...], basis}}.
Revenue = GL 4000–4999, OpEx = 5000–6999, below-the-line (debt, capex, reserves) = 7000+.
Only detail ('Reg') accounts are summed; subtotal/total rows are skipped.
"""
import argparse
import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import PROJECT_DIR, find_property, lit, sql  # noqa: E402

GL = {g["code"]: g for g in json.loads((PROJECT_DIR / "data/gl-accounts.json").read_text())}


def is_detail(code, name):
    g = GL.get(code)
    if g:
        return g.get("type") == "Reg"
    n = (name or "").strip().upper()
    return not (n.startswith("TOTAL") or n.startswith("NET ") or n in ("INCOME", "EXPENSES"))


def section(code):
    c = int("".join(ch for ch in str(code) if ch.isdigit())[:4] or 0)   # '5460a' → 5460
    return "revenue" if c < 5000 else "opex" if c < 7000 else "below"


def totals(pid, years):
    out = {}
    for y in years:
        act = sql(f"select gl_code, account_name, month, amount from actuals_line_items where property_id={lit(pid)} and year={y}")
        bud = sql(f"select gl_code, account_name, month, amount from budget_line_items where property_id={lit(pid)} and year={y}")
        closed = sorted({r["month"] for r in act if abs(float(r["amount"])) > 0.004})
        # contiguous closed months from January
        closed = [m for i, m in enumerate(closed, 1) if m == i]
        agg = {"revenue": 0.0, "opex": 0.0, "below": 0.0}
        bud_agg = {"revenue": 0.0, "opex": 0.0, "below": 0.0}
        for r in act:
            if r["month"] in closed and is_detail(r["gl_code"], r["account_name"]):
                agg[section(r["gl_code"])] += float(r["amount"])
        for r in bud:
            if is_detail(r["gl_code"], r["account_name"]):
                bud_agg[section(r["gl_code"])] += float(r["amount"])
                if r["month"] not in closed:
                    agg[section(r["gl_code"])] += float(r["amount"])
        basis = "actual" if len(closed) == 12 else "actual+budget" if closed else "budget"
        out[y] = {"revenue": round(agg["revenue"]), "opex": round(agg["opex"]),
                  "noi": round(agg["revenue"] - agg["opex"]), "below_line": round(agg["below"]),
                  "budget_noi": round(bud_agg["revenue"] - bud_agg["opex"]),
                  "actual_months": closed, "basis": basis, "has_budget": bool(bud)}
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--property", required=True)
    y0 = dt.date.today().year
    ap.add_argument("--years", type=int, nargs="+", default=[y0, y0 + 1])
    a = ap.parse_args()
    print(json.dumps(totals(find_property(a.property)["id"], a.years), indent=1))

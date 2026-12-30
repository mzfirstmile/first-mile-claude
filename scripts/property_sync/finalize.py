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
from common import lit, sql  # noqa: E402
from gl_totals import totals  # noqa: E402

RESERVE_POLICY = {}   # reserve_policy.json: {pid: {year, deposits:[{label, amount, kind}], hold_floor, distribute_surplus}}
GA = {}   # ga.json {pid: {year: $}}: non-recoverable G&A, shown below NOI in every year (never inside it)
CF_NEXT_YEAR = {}   # next_year_cf.json in the work folder: {pid: {year, revenue, opex, noi, free_rent, narrative, source}}
NO_DISTRIBUTIONS = {"recxF4R64gbb5Sowj", "rec5piW2SopCp4Z1b"}   # 575 Broadway, 41 Flatbush – FM manages, no ownership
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


def amf_by_year(pid, cur):
    """Asset management fees from the Investor Waterfalls ledger (imported from the Monthly Distro
    Checklist, 0.2 FMC Executive/4. Accounting). {year: amount} for cur..cur+4; {} if none."""
    rows = sql("select v.slug, v.status, extract(month from l.period)::int m, sum(l.amount) a "
               "from iw_vehicles v join iw_ledger l on l.vehicle_id=v.id and l.entry_type='amf_paid' and l.status='actual' "
               f"where v.property_id={lit(pid)} and extract(year from l.period)={cur} group by 1,2,3")
    if not rows:
        return {}
    ytd = sum(float(r["a"]) for r in rows)
    last_m = max(r["m"] for r in rows)
    monthly = sum(float(r["a"]) for r in rows if r["m"] == last_m and r["status"] == "active")
    out = {cur: round(ytd + monthly * (12 - last_m))}
    for y in range(cur + 1, cur + 6):
        out[y] = round(monthly * 12)
    return out


def add_anoi_roe(pid, data, gl, cur, fr_uw, eq):
    """ANOI = NOI + free rent (books concession lines for book years, the UW file
    otherwise); return on equity = operating distributions / contributed equity."""
    def fr_for(year, row):
        if row.get("free_rent_override") is not None:
            return row["free_rent_override"]
        g = gl.get(year) or gl.get(str(year)) or {}
        if pid not in SKIP_BOOKS and g.get("revenue") and row.get("basis", g.get("basis")) in ("actual", "actual+budget", "budget", "cash flow forecast") \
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
            y["narrative"] = re.sub(r"\s*Free rent of \$[\d.,]+[MK]? is in this NOI; ANOI with it added back is \$[\d.,]+[MK]?\.", "", y.get("narrative") or "") + note
    amf = {} if data.get("no_distributions") else amf_by_year(pid, cur)
    for y in data["years"]:
        y.pop("amf", None)
        if y["year"] in amf and y["year"] >= cur:
            y["amf"] = amf[y["year"]]
        if y.get("amf_override") is not None:   # cash-constrained year: fee actually payable (rest deferred)
            y["amf"] = y["amf_override"]
    for r in data.get("history", []) + data["years"]:
        for k in ("roe", "roe_ytd", "equity_basis", "equity_returned", "equity_added", "sale_net"):
            r.pop(k, None)
    for y in data["years"]:
        if y.pop("distribution_projected", None):
            y["distribution"] = None
    data.pop("equity_basis", None)
    if not eq or data.get("no_distributions"):
        return
    # Equity basis (Morris 2026-12-22): contributed equity less equity returned at a refinance or parcel
    # sale, plus equity added for a shortfall. A change counts from the following year; RoE = operating
    # distributions / the basis at the start of that year. Same rule as the underwriting files.
    share = float(eq.get("share", 1))
    ev, add = ({int(k): float(v) for k, v in (eq.get(n) or {}).items()} for n in ("returned", "added"))
    op_cash = {int(k): float(v) for k, v in (eq.get("operating_cash") or {}).items()}
    rows = {r["year"]: r for r in data.get("history", []) + data["years"]}
    basis = float(eq["amount"])
    data["equity_basis"] = {"amount": basis, "label": eq.get("label", ""), "notes": eq.get("notes") or []}
    for yr in range(min([*rows, *ev, *add]), max(rows) + 1):
        ret, extra = round(min(basis, ev.get(yr, 0)), 2), add.get(yr, 0)
        if yr in rows:
            rows[yr]["equity_basis"] = round(basis, 2)
            if ret:
                rows[yr]["equity_returned"] = ret
            if extra:
                rows[yr]["equity_added"] = extra
        basis = max(0.0, basis - ret + extra)
    sale = eq.get("sale")   # {year, net}: planned sale of the whole property; the forecast stops at that year
    if sale and sale["year"] in rows:
        rows[sale["year"]]["sale_net"] = sale["net"]
    ytd = data.get("distributed_ytd")
    for y in data["years"]:   # no distribution plan yet: project it from the underwriting's operating cash flow
        if y["year"] > cur and y["year"] in op_cash and y.get("distribution") is None:
            op = max(0.0, round(share * op_cash[y["year"]], 2))
            y["distribution"] = round(op + (y.get("distribution_capital") or 0), 2)
            y["distribution_projected"] = True
            if y.get("amf"):
                y["amf"] = min(y["amf"], op)
    for h in data.get("history", []):
        if h.get("distributed") is not None:
            h["roe"] = roe_of(h["distributed"] - (h.get("capital") or 0), h)
    for y in data["years"]:
        if y["year"] == cur and ytd and ytd.get("amount") is not None:
            y["roe"], y["roe_ytd"] = roe_of(ytd["amount"] - (ytd.get("capital") or 0) - (ytd.get("amf_included") or 0), y), True
        elif y.get("distribution") is not None:
            # plan distributions are property-level (before the asset management fee) → investors' net
            y["roe"] = roe_of(y["distribution"] - (y.get("distribution_capital") or 0) - (y.get("amf") or 0), y)


def owned_months(acquired, year):
    """Months owned in `year`, from data.acquired ('2023-12-28', '2026-11' or '2021')."""
    p = [int(x) for x in str(acquired).split("-")]
    if len(p) == 1 or p[0] < year:
        return 12
    if p[0] > year:
        return 0
    return 12 - p[1] + (32 - (p[2] if len(p) > 2 else 1)) / 31


def apply_stub_cost_reserve(data, extra):
    """Stub years (under 3 months owned) are not shown (Morris 2026-12-22). Then yield on cost =
    (NOI + free rent) / purchase cost plus all capital and TI/LC through that year, and the year-end
    leasing & capital reserve balance. Inputs: work folder cost_reserve.json."""
    acq = data.get("acquired")
    if acq:
        data["history"] = [h for h in data.get("history", []) if owned_months(acq, h["year"]) >= 3]
        for y in data["years"]:
            y.pop("stub", None)
            if owned_months(acq, y["year"]) < 3:
                y["stub"] = True
    rows = data.get("history", []) + data["years"]
    for r in rows:
        for k in ("cost_basis", "yield_on_cost", "reserve_balance"):
            r.pop(k, None)
    data["cost_note"], data["reserve_note"] = extra.get("cost_note"), extra.get("reserve_note")
    cap = {int(k): v for k, v in (extra.get("capital") or {}).items()}   # closed years: {capex, tilc}
    for h in data.get("history", []):
        for k in ("capex", "tilc"):
            h.pop(k, None)
        h.update(cap.get(h["year"], {}))
    for r in rows:
        v = (extra.get("reserve_balance") or {}).get(str(r["year"]))
        if v is not None:
            r["reserve_balance"] = v
    cost = extra.get("purchase_cost")
    if not cost:
        return
    adj = {int(k): v for k, v in (extra.get("cost_adjust") or {}).items()}   # e.g. a parcel sold
    first = extra.get("cost_from") or min([r["year"] for r in rows] + list(cap))
    by = {r["year"]: r for r in rows}
    known = True
    for yr in range(first, max(by) + 1):
        r = by.get(yr) or cap.get(yr) or {}
        known = known and r.get("tilc") is not None and r.get("capex") is not None   # a gap makes later totals unreliable
        cost += (r.get("capex") or 0) + (r.get("tilc") or 0) + adj.get(yr, 0)
        if known and yr in by:
            r["cost_basis"] = round(cost, 2)
            if r.get("noi") is not None and owned_months(acq, yr) >= 12:
                r["yield_on_cost"] = round((r["noi"] + (r.get("free_rent") or 0)) / cost, 4)


def roe_of(net, row):
    b = row.get("equity_basis")
    return round(net / b, 4) if b else None   # None = all equity already returned


def fix_forecast(d, dist, fr_map=None, eq_map=None, pnl=None):
    pid, data = d["property_id"], d["data"]
    cur = dt.date.today().year
    years = sorted({y["year"] for y in data["years"]} | set(range(cur - 6, cur)))
    gl = totals(pid, years)
    warn = []
    for y in data["years"]:
        y["ga"] = (GA.get(pid) or {}).get(str(y["year"]))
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
                                          - (y.get("debt_service") or 0) - (y.get("ga") or 0) + (y.get("reserve_draw") or 0) + (y.get("termination_income") or 0), 2)
    ov = CF_NEXT_YEAR.get(pid)
    if ov:   # the property's latest cash-flow workbook beats the approved budget for next year
        for y in data["years"]:
            if y["year"] == ov["year"]:
                y["noi_budget"] = y.get("noi")
                y["revenue"], y["opex"], y["noi"] = ov["revenue"], ov["opex"], ov["noi"]
                for c in ov.get("changes") or []:   # leasing assumptions changed after the workbook was saved
                    y["revenue"] = round(y["revenue"] + (c.get("revenue") or 0), 2)
                    y["opex"] = round(y["opex"] + (c.get("opex") or 0), 2)
                    y["noi"] = round(y["noi"] + (c.get("revenue") or 0) - (c.get("opex") or 0), 2)
                y["basis"] = "cash flow forecast"
                if ov.get("free_rent") is not None:
                    y["free_rent_override"] = ov["free_rent"]
                if ov.get("narrative"):
                    y["narrative"] = ov["narrative"]
                y["cash_flow_after_debt"] = round(y["noi"] - (y.get("capex") or 0) - (y.get("tilc") or 0)
                                                  - (y.get("debt_service") or 0) - (y.get("ga") or 0) + (y.get("reserve_draw") or 0) + (y.get("termination_income") or 0), 2)
                warn.append(f"{pid} {y['year']}: NOI from cash-flow workbook {ov['noi']:,.0f} (budget {y['noi_budget'] or 0:,.0f})")
    dh = {r["year"]: r for r in (dist.get(pid) or [])}
    hist = []
    for y in years:
        if y >= cur:
            continue
        g = gl.get(y) or gl.get(str(y)) or {}
        row = {"year": y}
        if g.get("revenue") and g.get("basis") == "actual":
            row.update(revenue=round(g["revenue"], 2), opex=round(g["opex"], 2), noi=round(g["noi"], 2))
        elif str(y) in ((pnl or {}).get("years") or {}):   # closed year not in our GL tables: year-end report totals
            row.update(pnl["years"][str(y)])
        if row.get("noi") is not None and str(y) in ((pnl or {}).get("partial") or {}):   # first year of ownership, books from the closing date
            row["partial"] = pnl["partial"][str(y)]
        if pid not in NO_DISTRIBUTIONS and y in dh:
            # the row is "net of the fee": take out a fee that is inside the amount (340), it has its own line
            net = None if dh[y].get("distributed") is None else dh[y]["distributed"] - (dh[y].get("amf_included") or 0)
            row.update(distributed=net, amf=dh[y].get("amf"), capital=dh[y].get("capital"),
                       distribution_source=dh[y].get("source"), distribution_confidence=dh[y].get("confidence"))
        if len(row) > 1:
            hist.append(row)
    if not hist and data.get("history_file"):   # books kept outside our GL tables (41 Flatbush: JLL packages)
        hist = [dict(h) for h in data["history_file"]]
    data["history"] = hist
    if (pnl or {}).get("acquired"):   # the site's bar chart starts at this year
        data["acquired"] = pnl["acquired"]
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


def apply_uw_and_capex(snap, uw, cx):
    data = snap["data"]
    data.pop("uw_original", None)
    if uw and uw.get("irr") is not None:
        yrs = {}
        for y, v in (uw.get("years") or {}).items():
            if isinstance(v, dict) and (v.get("noi") is not None or v.get("cfad") is not None):
                yrs[str(y)] = {"noi": v.get("noi"), "cfad": v.get("cfad")}
        data["uw_original"] = {"label": f"{Path(uw.get('file') or '').name} ({uw.get('version_date') or ''})".strip(),
                               "irr": uw["irr"], "emx": uw.get("emx"), "equity": uw.get("equity"),
                               "hold": uw.get("hold"), "years": yrs}
        for k in ("irr_note", "cfad_after_amf"):   # which side of the asset management fee the closing figures sit on
            if uw.get(k):
                data["uw_original"][k] = uw[k]
    projects = (data.get("capex_plan") or {}).get("projects") or []
    norm = lambda t: re.sub(r"[^a-z0-9]", "", (t or "").lower())[:40]
    by = {norm(i.get("project")): i for i in (cx or [])}
    for p in projects:
        for k in ("status", "paid", "paid_dates", "remaining", "expected_pay", "commitment", "tenant"):
            p.pop(k, None)
        i = by.get(norm(p.get("project")))
        if i:
            for k in ("status", "paid", "paid_dates", "remaining", "expected_pay", "commitment", "tenant"):
                if i.get(k) is not None:
                    p[k] = i[k]
        if p.get("commitment") in ("contractual", "speculative") and not p.get("tenant"):
            print(f"WARNING {snap['property_id']}: no tenant tag in capex_status.json for {p['project']}")


def apply_reserve_policy(snap, d, pol):
    """Lender reserve deposits that can be requested back (Morris 2026-12-21): replacement, TI/LC,
    insurance and tax escrows are drawn back during the year against that year's capex, TI/LC and
    premiums, capped at the spend. kind 'floor' = catch-up to a required minimum balance, released
    unless hold_floor. Updates the forecast year and, when present, the next-year cash plan; with
    distribute_surplus the plan's distribution line absorbs the change (fee first, then investors)."""
    yr, deps = pol["year"], pol.get("deposits", [])
    y = next((y for y in snap["data"]["years"] if y["year"] == yr), None)
    if not y or not deps:
        return []
    hold = bool(pol.get("hold_floor"))
    total = round(sum(x["amount"] for x in deps), 2)
    rel = sum(x["amount"] for x in deps if x.get("releasable", True) and not (hold and x.get("kind") == "floor"))
    spend = (y.get("capex") or 0) + (y.get("tilc") or 0) + sum(x["amount"] for x in deps if x.get("kind") in ("insurance", "tax"))
    rel = round(min(rel, spend), 2)
    y.update(reserve_deposits=total, reserve_release=rel, reserve_floor_held=hold)
    y["cash_flow_after_debt"] = round(y["noi"] - (y.get("capex") or 0) - (y.get("tilc") or 0) - (y.get("debt_service") or 0) - (y.get("ga") or 0)
                                      + (y.get("reserve_draw") or 0) + (y.get("termination_income") or 0) - total + rel, 2)
    out = [f"{snap['property_id']} {yr}: reserve deposits {total:,.0f}, released back {rel:,.0f}" + (" (floor held)" if hold else "")]
    cf = d / f"{snap['property_id']}_cash.json"
    if cf.exists():
        c = json.loads(cf.read_text()); ny = c["data"].get("next_year") or {}
        lines = [l for l in ny.get("lines", []) if not re.search(r"deposits released", l["label"], re.I)]
        dl = next((l for l in lines if l["label"].lower().startswith("distributions")), None)
        at = lines.index(dl) if dl else len(lines)
        lines.insert(at, {"label": "Reserve deposits released back against capex / TI / LC and insurance" + (" (minimum-balance catch-up held)" if hold else ""), "amount": rel})
        surplus = round(sum(l["amount"] for l in lines), 2)
        if dl is not None and pol.get("distribute_surplus"):
            dist = max(0.0, round(-dl["amount"] + surplus, 2))
            amf = y.get("amf") or 0
            fee, inv = min(dist, amf), max(0.0, dist - amf)
            dl["amount"] = -dist
            dl["label"] = f"Distributions — First Mile fee {fmt_m(fee)} + investors {fmt_m(inv)}" + (f" ({fmt_m(amf - fee)} of fee deferred)" if fee < amf else "")
            y["distribution"] = dist
            if fee < amf:
                y["amf_override"], y["amf_deferred"], y["amf"] = fee, round(amf - fee, 2), fee
            else:
                y.pop("amf_override", None); y.pop("amf_deferred", None)
            if y.get("equity_basis"):
                y["roe"] = roe_of(dist - (y.get("distribution_capital") or 0) - (y.get("amf") or 0), y)
            out.append(f"  distribution {dist:,.0f} (fee {fee:,.0f}, investors {inv:,.0f})")
        ny["lines"] = lines
        ny["surplus_shortage"] = round(sum(l["amount"] for l in lines), 2)
        cf.write_text(json.dumps(c, indent=1, default=str))
    return out


def apply_income_bridge(snap, b):
    """Attach the income variance only while it ties to both years' revenue; a stale one is left off."""
    snap["data"].pop("income_bridge", None)
    if not b:
        return
    rev = {y["year"]: round(y.get("revenue") or 0) for y in snap["data"]["years"]}
    tie = b["from"] + sum(r["amount"] for r in b["rows"]) == b["to"]
    if tie and rev.get(b["from_year"]) == b["from"] and rev.get(b["to_year"]) == b["to"]:
        snap["data"]["income_bridge"] = {**b, "rows": [{k: v for k, v in r.items() if k != "items"} for r in b["rows"]]}
    else:
        print(f"WARNING {snap['property_id']}: income variance does not match the forecast; run income_bridge.py")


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
    # closing_uw.json {pid: {file, version_date, irr, emx, equity, hold, years:{y:{noi,cfad}}}}:
    # the underwriting at acquisition, shown against today's numbers
    if (d / "reserve_policy.json").exists():
        RESERVE_POLICY.update(json.loads((d / "reserve_policy.json").read_text()))
    if (d / "ga.json").exists():
        GA.update(json.loads((d / "ga.json").read_text()))
    if (d / "next_year_cf.json").exists():
        CF_NEXT_YEAR.update(json.loads((d / "next_year_cf.json").read_text()))
    uw_map = json.loads((d / "closing_uw.json").read_text()) if (d / "closing_uw.json").exists() else {}
    # capex_status.json {pid: [{project, status, paid, paid_dates, remaining, expected_pay}]}
    cx_map = json.loads((d / "capex_status.json").read_text()) if (d / "capex_status.json").exists() else {}
    # pnl_history.json {pid: {acquired, years: {year: {revenue, opex, noi, pnl_source, partial?}}}}
    pnl_map = json.loads((d / "pnl_history.json").read_text()) if (d / "pnl_history.json").exists() else {}
    # cost_reserve.json {pid: {purchase_cost, cost_from?, cost_adjust?, capital: {closed year: {capex, tilc}},
    # cost_note, reserve_balance: {year: $}, reserve_note}}
    cr_map = json.loads((d / "cost_reserve.json").read_text()) if (d / "cost_reserve.json").exists() else {}
    # exit_cap.json (exit_caps.py): returns by exit cap, sale date, exit and implied cap per deal
    ex_map = json.loads((d / "exit_cap.json").read_text()) if (d / "exit_cap.json").exists() else {}
    # income_bridge.json (income_bridge.py in the job's tools folder): this year's income to next year's, by cause
    ib_map = json.loads((d / "income_bridge.json").read_text()) if (d / "income_bridge.json").exists() else {}
    warns = []
    for f in sorted(d.glob("*_*.json")):
        if f.name in ("distribution_history.json", "free_rent.json", "equity.json", "closing_uw.json", "capex_status.json", "next_year_cf.json", "reserve_policy.json", "pnl_history.json", "cost_reserve.json", "exit_cap.json", "ga.json", "income_bridge.json"):
            continue
        snap = json.loads(f.read_text())
        if not isinstance(snap, dict):   # helper lists such as debt_senior.json
            continue
        if snap.get("kind") == "stacking":
            fix_stacking(snap)
        elif snap.get("kind") == "forecast":
            warns += fix_forecast(snap, dist, fr_map, eq_map, pnl_map.get(snap["property_id"]))
            apply_uw_and_capex(snap, uw_map.get(snap["property_id"]), cx_map.get(snap["property_id"]))
            rt, ex = snap["data"].get("returns"), ex_map.get(snap["property_id"])
            if rt:
                rt.pop("exit", None)
                if ex and abs(ex["base"]["irr"] - rt["irr"]) < 0.001:   # stale table: leave it off
                    rt["exit"] = {k: v for k, v in ex.items() if k != "source"}
                elif ex:
                    print(f"WARNING {snap['property_id']}: exit cap table does not match the reported IRR; run exit_caps.py")
            if snap["property_id"] in RESERVE_POLICY:
                for m in apply_reserve_policy(snap, d, RESERVE_POLICY[snap["property_id"]]):
                    print("RESERVES:", m)
            apply_stub_cost_reserve(snap["data"], cr_map.get(snap["property_id"], {}))
            apply_income_bridge(snap, ib_map.get(snap["property_id"]))
        else:
            continue
        f.write_text(json.dumps(snap, indent=1))
        print("finalized", f.name)
    for w in warns:
        print("CHECK NARRATIVE:", w)


if __name__ == "__main__":
    main()

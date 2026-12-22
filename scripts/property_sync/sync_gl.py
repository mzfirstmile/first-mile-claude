#!/usr/bin/env python3
"""Budgets + monthly actuals from Yardi exports → budget_line_items / actuals_line_items.

Searches each property's own folders (and the shared Budgets folder) for Yardi
exports, parses them with yardi.py and writes:
  • budget for the current year and next year — only when the budget year has
    no rows yet or the chosen source file changed since the last load;
  • actuals for the current year, month by month. Sources are applied oldest
    file first, so the newest export of a month wins (post-close adjustments).
    Monthly-layout sheets contribute only columns labelled "Actual" (or whole
    12-month statements); Budget Comparisons contribute their PTD Actual month.

Usage:
  python3 sync_gl.py                 # dry run, all Yardi properties
  python3 sync_gl.py --commit
  python3 sync_gl.py --property 61 --verbose
  python3 sync_gl.py --year 2026     # "current year" override
Prints a JSON summary on the last line (used by run_monthly.py).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import PROPERTIES, dropbox_root, find_property, lit, materialize, sql  # noqa: E402
import yardi  # noqa: E402

SKIP_DIRS = re.compile(r"^(old|archive|archived|old reports|old uw|_claude_tmp)$|^~|\bold\b", re.I)
NAME_HINT = re.compile(r"budget|comparison|12[_ ]?month|twelve|income[_ ]statement|reforecast|cash[ _-]?flow|p&l", re.I)
YARDI_CODE = re.compile(r"\(?(p0{3,}\d+)\)?", re.I)


def walk(root: Path, since: float, in_archive=False):
    if not root.exists():
        return
    for p in root.iterdir():
        if p.name.startswith((".", "~$")):
            continue
        if p.is_dir():
            if SKIP_DIRS.search(p.name):
                # archived folders can hold the only copy of a month's PDF close (1700 Lender Reports/Archive)
                if re.fullmatch(r"archive|archived", p.name, re.I):
                    yield from walk(p, since, True)
                continue
            yield from walk(p, since, in_archive)
        elif p.suffix.lower() == ".pdf" and re.search(r"budget[_ ]comparison", p.name, re.I):
            try:
                if p.stat().st_mtime >= since:
                    yield p
            except OSError:
                pass
        elif not in_archive and p.suffix.lower() in (".xlsx", ".xlsm") and NAME_HINT.search(p.name):
            try:
                if p.stat().st_mtime >= since:
                    yield p
            except OSError:
                pass


def candidate_files(prop, year):
    root = dropbox_root()
    since = dt.datetime(year - 1, 9, 1).timestamp()
    dirs = [root / prop["folder"]]
    if prop["budget_dir"]:
        for y in (year, year + 1):
            dirs.append(root / "2.1 FMC Property Management/0. Overall Property Management/Budgets"
                        / f"{y} Budgets" / prop["budget_dir"])
    seen, out = set(), []
    for d in dirs:
        for f in walk(d, since):
            if f not in seen:
                seen.add(f); out.append(f)
    return sorted(out, key=lambda f: f.stat().st_mtime)


def belongs(res_rows_head: str, prop) -> bool:
    m = YARDI_CODE.search(res_rows_head or "")
    return not m or not prop["yardi"] or m.group(1).lower() == prop["yardi"].lower()


def head_text(path: Path, sheet: str) -> str:
    import openpyxl
    try:
        ws = openpyxl.load_workbook(path, read_only=True, data_only=True)[sheet]
        return " ".join(str(c) for r in ws.iter_rows(max_row=6, values_only=True) for c in r if c)
    except Exception:
        return ""


def collect(prop, year, verbose=False):
    """Return (budget_sources {yr: (file, mtime, rows)}, actual_months {(y,m): (file, mtime, rows)})."""
    budgets, actuals, ytd_ref = {}, {}, []
    today = dt.date.today()
    for f in candidate_files(prop, year):
        materialize(f)
        tree = yardi.twelve_month_tree(f)
        if tree == "bs":   # same Yardi report run on the balance sheet tree: not a P&L
            continue
        try:
            results = yardi.parse(f)
        except Exception as e:
            if verbose:
                print(f"   ! {f.name}: {e}")
            continue
        mtime = f.stat().st_mtime
        for res in results:
            if res.get("layout") == "error" or not res.get("rows"):
                continue
            if not belongs(res.get("head") or head_text(f, res["sheet"]), prop):
                if verbose:
                    print(f"   · skip {f.name} [{res['sheet']}] (other property)")
                continue
            sheet = res["sheet"].strip().lower()
            if res["layout"] == "comparison":
                ym = (res["year"], res["month"])
                rows = [{"gl": r["gl"], "name": r["name"], "amount": r["ptd_actual"] or 0.0}
                        for r in res["rows"]]
                if ym[0] == year and ym < (today.year, today.month) and any(abs(r["amount"]) > 0.004 for r in rows):
                    prev = actuals.get(ym)
                    if not prev or (3, mtime) >= prev[3]:
                        actuals[ym] = (f, mtime, rows, (3, mtime))
                    ytd = {r["gl"]: r["ytd_actual"] for r in res["rows"] if r["ytd_actual"] is not None}
                    if not ytd_ref or ym > ytd_ref[0]:
                        ytd_ref[:] = [ym, ytd, f]
                continue
            # monthly layouts
            by_month = defaultdict(list)
            for r in res["rows"]:
                by_month[(r["year"], r["month"])].append(r)
            is_budget_sheet = (res.get("kind") == "budget" and not res.get("actual_months")) or \
                sheet in ("gl breakdown",) or re.fullmatch(r"(20\d\d )?budget( 20\d\d)?", sheet)
            if re.search(r"leasing|capital|capex|rent roll|ti|lc|bldg", sheet) and sheet != "gl breakdown":
                continue
            if is_budget_sheet:
                yrs = {y for (y, _) in by_month}
                for y in yrs:
                    if y not in (year, year + 1):
                        continue
                    rows = [r for (yy, _), rs in by_month.items() if yy == y for r in rs]
                    if len({(r["year"], r["month"]) for r in rows}) < 12:
                        continue
                    # Prefer the shared Budgets folder's final file (GL Breakdown) over Cash Flow copies
                    rank = (1 if "/Budgets/" in str(f) else 0, mtime)
                    prev = budgets.get(y)
                    if not prev or rank >= prev[3]:
                        budgets[y] = (f, mtime, rows, rank, res["sheet"])
                continue
            act_months = set(map(tuple, res.get("actual_months") or []))
            cls = 1  # reforecast sheet inside a budget file
            if not act_months and res.get("kind") == "actual":
                act_months = set(by_month); cls = 2  # Yardi 12-month statement
            if tree == "is":
                cls = 3  # full-year P&L straight from the ledger: the newest one replaces older monthly reports
            if len({r["gl"] for r in res["rows"] if abs(r["amount"]) > 0.004}) < 25:
                continue   # partial sheet (CAM calc, one schedule) — not a full P&L
            for ym in act_months:
                if ym[0] != year or ym >= (today.year, today.month):
                    continue   # can't be a closed month
                rows = [{"gl": r["gl"], "name": r["name"], "amount": r["amount"]} for r in by_month[ym]]
                if not any(abs(r["amount"]) > 0.004 for r in rows):
                    continue
                prev = actuals.get(ym)
                if not prev or (cls, mtime) >= prev[3]:
                    actuals[ym] = (f, mtime, rows, (cls, mtime))
    return budgets, actuals, ytd_ref


def dedupe(rows):
    """Keep one row per GL (first non-zero wins) — Yardi repeats header/total codes."""
    out = {}
    for r in rows:
        k = r["gl"]
        if k not in out or (abs(out[k]["amount"]) < 0.005 and abs(r["amount"]) > 0.005):
            out[k] = r
    # Accounts under 4000 are balance sheet entries Yardi prints below net cash flow, not income
    return [r for r in out.values() if abs(r["amount"]) > 0.004 and int(re.match(r"\d+", r["gl"])[0]) >= 4000]


def loaded_sources(pid):
    rows = sql(f"select kind, year, month, source_file, extract(epoch from source_mtime) as mt from property_sync_sources where property_id={lit(pid)}")
    return {(r["kind"], r["year"], r["month"]): r for r in rows}


def run(prop, year, commit, verbose):
    rel = lambda f: str(f).split("Dropbox-FirstMileProp/")[-1]
    budgets, actuals, ytd_ref = collect(prop, year, verbose)
    have = loaded_sources(prop["id"])
    counts = {r["year"]: r["n"] for r in sql(f"select year, count(*) n from budget_line_items where property_id={lit(prop['id'])} and year in ({year},{year+1}) group by 1")}
    summary = {"property": prop["name"], "budget": {}, "actuals": {}, "actual_months": []}

    for y, (f, mtime, rows, _rank, sheet) in sorted(budgets.items()):
        prev = have.get(("budget", y, 0))
        changed = not prev or prev["source_file"] != rel(f) or abs(float(prev["mt"] or 0) - mtime) > 1
        # The current year's budget is set: once rows exist, only a reload of the
        # same source (re-saved file) replaces them. Next year's budget follows
        # the newest approved file until the year starts.
        if counts.get(y) and y <= year and (not prev or prev["source_file"] != rel(f)):
            changed = False
        status = "reload" if changed else "unchanged"
        summary["budget"][y] = {"file": rel(f), "sheet": sheet, "status": status}
        if verbose or changed:
            print(f"  budget {y}: {status} ← {rel(f)} [{sheet}]")
        if changed and commit:
            write_budget(prop["id"], y, rows, rel(f), mtime)

    # One month with no report of its own (575 Broadway Oct 2026): derive it from the
    # latest Budget Comparison's YTD minus the other months — exact by construction.
    if ytd_ref:
        (ry, rm), ytd, rf = ytd_ref
        gap = [mm for mm in range(1, rm + 1) if (ry, mm) not in actuals]
        if len(gap) == 1:
            others = defaultdict(float)
            for mm in range(1, rm + 1):
                if (ry, mm) in actuals:
                    for r in dedupe(actuals[(ry, mm)][2]):
                        others[r["gl"]] += r["amount"] or 0.0
            derived = [{"gl": gl, "name": "", "amount": round(v - others.get(gl, 0.0), 2)}
                       for gl, v in ytd.items() if v is not None]
            actuals[(ry, gap[0])] = (rf, rf.stat().st_mtime, derived, (0, 0))
            print(f"  actuals {ry}-{gap[0]:02d}: derived = YTD {ry}-{rm:02d} minus the other months")
    for (y, m), (f, mtime, rows, _r) in sorted(actuals.items()):
        prev = have.get(("actual", y, m))
        changed = not prev or prev["source_file"] != rel(f) or abs(float(prev["mt"] or 0) - mtime) > 1
        summary["actuals"][f"{y}-{m:02d}"] = {"file": rel(f), "status": "reload" if changed else "unchanged"}
        if verbose or changed:
            print(f"  actuals {y}-{m:02d}: {'reload' if changed else 'unchanged'} ← {rel(f)}")
        if changed and commit:
            write_actuals(prop["id"], y, m, dedupe(rows), rel(f), mtime)
    summary["actual_months"] = sorted(f"{y}-{m:02d}" for (y, m) in actuals)
    summary["last_closed"] = summary["actual_months"][-1] if actuals else None
    # Tie-out: our Jan..M monthly actuals vs the latest Budget Comparison's YTD
    if ytd_ref:
        (y, m), ytd, f = ytd_ref
        checks = {}
        for gl in ("4990", "5990", "6990", "7990", "8990", "9990"):
            if gl in ytd:
                ours = sum(next((r["amount"] for r in dedupe(actuals[(y, mm)][2]) if r["gl"] == gl), 0.0)
                           for mm in range(1, m + 1) if (y, mm) in actuals)
                checks[gl] = {"ytd_report": round(ytd[gl], 2), "sum_months": round(ours, 2),
                              "ok": abs(ours - ytd[gl]) <= max(5.0, abs(ytd[gl]) * 0.001)}
        missing = [mm for mm in range(1, m + 1) if (y, mm) not in actuals]
        summary["ytd_check"] = {"through": f"{y}-{m:02d}", "file": rel(f), "missing_months": missing, "lines": checks}
        if verbose or not all(c["ok"] for c in checks.values()) or missing:
            print("  ytd check", json.dumps(summary["ytd_check"]))
    return summary


def _insert(table, pid, rows_sql):
    for i in range(0, len(rows_sql), 400):
        sql(f"insert into {table} (property_id, gl_code, account_name, year, month, amount) values " + ",".join(rows_sql[i:i + 400]))


def write_budget(pid, year, rows, src, mtime):
    vals = [f"({lit(pid)},{lit(r['gl'])},{lit(r['name'])},{r['year']},{r['month']},{round(r['amount'], 2)})"
            for r in rows if abs(r["amount"]) > 0.004]
    # dedupe (gl, month)
    seen, uniq = set(), []
    for r, v in zip([r for r in rows if abs(r["amount"]) > 0.004], vals):
        k = (r["gl"], r["month"])
        if k not in seen:
            seen.add(k); uniq.append(v)
    sql(f"delete from budget_line_items where property_id={lit(pid)} and year={year}")
    _insert("budget_line_items", pid, uniq)
    _mark(pid, "budget", year, 0, src, mtime, len(uniq))


def write_actuals(pid, year, month, rows, src, mtime):
    vals = [f"({lit(pid)},{lit(r['gl'])},{lit(r['name'])},{year},{month},{round(r['amount'], 2)})" for r in rows]
    sql(f"delete from actuals_line_items where property_id={lit(pid)} and year={year} and month={month}")
    if vals:
        _insert("actuals_line_items", pid, vals)
    _mark(pid, "actual", year, month, src, mtime, len(vals))


def _mark(pid, kind, y, m, src, mtime, n):
    ts = dt.datetime.fromtimestamp(mtime, dt.timezone.utc).isoformat()
    sql(f"insert into property_sync_sources (property_id, kind, year, month, source_file, source_mtime, rows, loaded_at) "
        f"values ({lit(pid)},{lit(kind)},{y},{m},{lit(src)},{lit(ts)},{n},now()) "
        f"on conflict (property_id, kind, year, month) do update set source_file=excluded.source_file, "
        f"source_mtime=excluded.source_mtime, rows=excluded.rows, loaded_at=now()")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--property")
    ap.add_argument("--year", type=int, default=dt.date.today().year)
    ap.add_argument("--verbose", "-v", action="store_true")
    a = ap.parse_args()
    # Red Bank's books are Paramount's (own chart of accounts) — loaded by hand, not here.
    props = [find_property(a.property)] if a.property else [p for p in PROPERTIES if p["yardi"] and p["yardi"] != "p0000008"]  # Deforest (p0000008): first Yardi month (Nov 2026) is incomplete, add it once a full close is filed
    out = []
    for p in props:
        print(f"== {p['name']}")
        try:
            out.append(run(p, a.year, a.commit, a.verbose))
        except Exception as e:
            print(f"  ERROR {e}")
            out.append({"property": p["name"], "error": str(e)})
    print(json.dumps({"gl": out}))


if __name__ == "__main__":
    main()

"""Layout-detecting parser for Yardi Excel exports.

Handles the four layouts found in the property folders:
  monthly      – "12 Month Actual to Budget" / 12_Month_Statement / Reforecast,
                 Budget Worksheet (January..December), Cash Flow Summary
                 ("GL Breakdown", datetime month headers, account in col B).
                 Each month column is tagged actual/budget when a label row
                 above says so.
  comparison   – Budget_Comparison: "Period = Nov 2026", PTD/YTD Actual/Budget.
Returns GL rows (4-digit account code + name) with amounts.
"""
from __future__ import annotations

import datetime as dt
import re
import sys
from pathlib import Path

import openpyxl

MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
GL_RE = re.compile(r"^\s*(\d{4})(?:[-.]\d+)?\s*$")
MON_YEAR_RE = re.compile(r"^\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s\-/']*(\d{2,4})\s*$", re.I)
PERIOD_RE = re.compile(r"period\s*=\s*([a-z]{3})[a-z]*\s+(\d{4})(?:\s*-\s*([a-z]{3})[a-z]*\s+(\d{4}))?", re.I)
YEAR_RE = re.compile(r"(20\d{2})")


def _num(v):
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "").replace("$", "")
    neg = s.startswith("(") and s.endswith(")")
    s = s.strip("()")
    try:
        f = float(s)
    except ValueError:
        return None
    return -f if neg else f


def _gl(v):
    if v is None:
        return None
    if isinstance(v, (int, float)) and 1000 <= v < 10000 and float(v).is_integer():
        return str(int(v))
    m = GL_RE.match(str(v))
    return m.group(1) if m else None


def _month_of(cell, year_hint):
    if isinstance(cell, (dt.datetime, dt.date)):
        return cell.year, cell.month
    if not isinstance(cell, str):
        return None
    s = cell.strip()
    m = MON_YEAR_RE.match(s)
    if m:
        y = int(m.group(2))
        y = y + 2000 if y < 100 else y
        return y, MONTHS.index(m.group(1)[:3].lower()) + 1
    low = s.lower()
    if year_hint and low[:3] in MONTHS and (len(low) == 3 or low in
            ["january", "february", "march", "april", "may", "june", "july", "august",
             "september", "october", "november", "december"]):
        return year_hint, MONTHS.index(low[:3]) + 1
    return None


def _year_hint(ws, path: Path):
    for src in (ws.title, path.name):
        m = YEAR_RE.search(src)
        if m:
            return int(m.group(1))
    return None


def _account_cols(rows):
    """Return (code_col, name_col) — the column holding most 4-digit codes."""
    counts = {}
    for r in rows[:400]:
        for i, v in enumerate(r[:4]):
            if _gl(v):
                counts[i] = counts.get(i, 0) + 1
    if not counts:
        return None, None
    c = max(counts, key=counts.get)
    return c, c + 1


def twelve_month_tree(path):
    """Tree of Yardi's "12 Month Actual-Budget" report: "is" (P&L), "bs" (balance sheet) or None if another file.
    The "bs" version shows each month's CHANGE per account, not month-end balances."""
    if Path(path).suffix.lower() not in (".xlsx", ".xlsm"):
        return None
    try:
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        rows = list(wb.worksheets[0].iter_rows(max_row=6, max_col=3, values_only=True))
        wb.close()
    except Exception:
        return None
    head = " ".join(str(c) for r in rows for c in r if c)
    if "12 Month Actual-Budget" not in head:
        return None
    return "bs" if "ysi_bs" in head else "is"


def parse_sheet(path: Path, ws, year_hint=None):
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    if not rows:
        return None
    head_text = " ".join(str(c) for r in rows[:8] for c in r if c is not None)
    year_hint = year_hint or _year_hint(ws, path)
    code_col, name_col = _account_cols(rows)
    if code_col is None:
        return None

    # ── Budget Comparison ──
    if re.search(r"budget comparison", head_text, re.I) or re.search(r"[PM]TD\s+Actual", head_text, re.I):
        pm = PERIOD_RE.search(head_text)
        hdr_i = next((i for i, r in enumerate(rows[:15])
                      if any(isinstance(c, str) and re.search(r"[PM]TD\s+Actual", c, re.I) for c in r)), None)
        if pm and hdr_i is not None:
            hdr = [str(c or "").strip().lower() for c in rows[hdr_i]]
            def col(pat):
                return next((i for i, h in enumerate(hdr) if re.search(pat, h)), None)
            ranged = pm.group(3) and (pm.group(3)[:3].lower(), pm.group(4)) != (pm.group(1)[:3].lower(), pm.group(2))
            end_mon, end_yr = (pm.group(3), pm.group(4)) if pm.group(3) else (pm.group(1), pm.group(2))
            y, m = int(end_yr), MONTHS.index(end_mon[:3].lower()) + 1
            if col(r"mtd\s+actual") is not None:
                # "Budget Comparison (with PTD)": MTD = the month, PTD = Jan..month
                c_mon_a, c_mon_b = col(r"mtd\s+actual"), col(r"mtd\s+budget")
                c_ytd_a, c_ytd_b = col(r"ptd\s+actual"), col(r"ptd\s+budget")
                if pm.group(1)[:3].lower() != "jan":   # PTD covers e.g. Jul–Sep, not YTD
                    c_ytd_a = c_ytd_b = None
            elif ranged:
                # quarterly / multi-month comparison: PTD is not one month
                return {"layout": "comparison_range", "sheet": ws.title, "year": y, "month": m, "rows": []}
            else:
                c_mon_a, c_mon_b = col(r"ptd\s+actual"), col(r"ptd\s+budget")
                c_ytd_a, c_ytd_b = col(r"ytd\s+actual"), col(r"ytd\s+budget")
            c_ann = col(r"annual")
            out = []
            for r in rows[hdr_i + 1:]:
                gl = _gl(r[code_col]) if code_col < len(r) else None
                if not gl:
                    continue
                g = lambda c: _num(r[c]) if c is not None and c < len(r) else None
                out.append({"gl": gl, "name": str(r[name_col] or "").strip(),
                            "ptd_actual": g(c_mon_a), "ptd_budget": g(c_mon_b),
                            "ytd_actual": g(c_ytd_a), "ytd_budget": g(c_ytd_b), "annual_budget": g(c_ann)})
            return {"layout": "comparison", "sheet": ws.title, "year": y, "month": m, "rows": out}

    # ── Monthly layouts: find the header row with ≥ 6 month columns ──
    hdr_i, mcols = None, {}
    for i, r in enumerate(rows[:20]):
        found = {}
        for j, c in enumerate(r):
            ym = _month_of(c, year_hint)
            if ym:
                found[j] = ym
        if len(found) >= 6:
            hdr_i, mcols = i, found
            break
    if hdr_i is None:
        return None
    # A row above (within 3) labelling each column Actual / Budget / Forecast
    tags = {}
    for k in range(max(0, hdr_i - 3), hdr_i):
        lab = rows[k]
        hits = {j: str(lab[j]).strip().lower() for j in mcols if j < len(lab) and isinstance(lab[j], str)
                and re.match(r"(actual|budget|forecast|reforecast)", str(lab[j]).strip(), re.I)}
        if len(hits) >= 6:
            tags = {j: ("actual" if v.startswith("actual") else "budget") for j, v in hits.items()}
    # Keep only the first 12 distinct months (some sheets repeat a quarter block)
    seen, keep = set(), {}
    for j in sorted(mcols):
        if mcols[j] not in seen:
            seen.add(mcols[j]); keep[j] = mcols[j]
    mcols = dict(list(keep.items())[:12])

    kind = None
    if re.search(r"budget worksheet|annual budget|book\s*[:=]\s*(annual )?budget|cash flow summary", head_text, re.I):
        kind = "budget"
    if re.search(r"12 month (statement|trailing)|income statement|book\s*=\s*accrual", head_text, re.I) \
            and not tags and not re.search(r"budget|forecast|projection", head_text, re.I):
        kind = kind or "actual"

    out = []
    seen_gl = set()
    for r in rows[hdr_i + 1:]:
        gl = _gl(r[code_col]) if code_col < len(r) else None
        if not gl:
            continue
        name = str(r[name_col] or "").strip() if name_col < len(r) else ""
        if gl in seen_gl:   # Yardi repeats header/total codes; keep first with numbers
            if not any(_num(r[j]) for j in mcols if j < len(r)):
                continue
        vals = {}
        for j, (y, m) in mcols.items():
            v = _num(r[j]) if j < len(r) else None
            vals[(y, m)] = (v or 0.0, tags.get(j, kind))
        if not any(abs(v[0]) > 0.004 for v in vals.values()) and gl in seen_gl:
            continue
        seen_gl.add(gl)
        for (y, m), (v, t) in vals.items():
            out.append({"gl": gl, "name": name, "year": y, "month": m, "amount": v, "tag": t})
    return {"layout": "monthly", "sheet": ws.title, "kind": kind,
            "months": sorted(set(mcols.values())),
            "actual_months": sorted({mcols[j] for j, t in tags.items() if t == "actual"}),
            "rows": out}



NUM_TOK = re.compile(r"^\(?-?[\d,]+\.\d+\)?$|^N/A$")


def parse_pdf_comparison(path):
    """Yardi Budget Comparison printed to PDF (pdftotext -layout). Same shape as the xlsx parser."""
    import subprocess
    txt = subprocess.run(["pdftotext", "-layout", str(path), "-"], capture_output=True, text=True).stdout
    head = " ".join(txt.splitlines()[:12])
    if not re.search(r"budget comparison", head, re.I):
        return []
    pm = PERIOD_RE.search(head)
    if not pm:
        return []
    if pm.group(3) and (pm.group(3)[:3].lower(), pm.group(4)) != (pm.group(1)[:3].lower(), pm.group(2)):
        return []          # multi-month range: PTD is not one month
    y, m = int(pm.group(2)), MONTHS.index(pm.group(1)[:3].lower()) + 1
    mtd = bool(re.search(r"MTD\s+Actual", txt[:3000], re.I))
    out = []
    for line in txt.splitlines():
        mm = re.match(r"^\s*(\d{4}[a-z]?)\s{2,}(.*?)\s{2,}(\S.*)$", line)
        if not mm:
            continue
        toks = mm.group(3).split()
        if len(toks) != 9 or not all(NUM_TOK.match(t) for t in toks):
            continue
        n = [None if t == "N/A" else _num(t.replace("(", "-").replace(")", "")) for t in toks]
        gl = re.sub(r"\D", "", mm.group(1))
        if mtd:   # MTD actual/budget/var/% then PTD (Jan..month only when period starts Jan)
            out.append({"gl": gl, "name": mm.group(2).strip(), "ptd_actual": n[0], "ptd_budget": n[1],
                        "ytd_actual": None, "ytd_budget": None, "annual_budget": n[8]})
        else:
            out.append({"gl": gl, "name": mm.group(2).strip(), "ptd_actual": n[0], "ptd_budget": n[1],
                        "ytd_actual": n[4], "ytd_budget": n[5], "annual_budget": n[8]})
    return [{"layout": "comparison", "sheet": "pdf", "year": y, "month": m, "rows": out, "head": head}]


def parse(path, sheet: str | None = None, year_hint=None):
    path = Path(path)
    if path.suffix.lower() == ".pdf":
        return parse_pdf_comparison(path)
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheets = [wb[sheet]] if sheet else wb.worksheets
    results = []
    for ws in sheets:
        try:
            r = parse_sheet(path, ws, year_hint)
        except Exception as e:  # one odd sheet shouldn't sink the file
            r = {"layout": "error", "sheet": ws.title, "error": str(e)}
        if r:
            results.append(r)
    return results


if __name__ == "__main__":
    for res in parse(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None):
        rows = res.get("rows", [])
        extra = {k: v for k, v in res.items() if k not in ("rows",)}
        print(extra, len(rows), "rows")
        for r in rows[:6]:
            print("   ", r)

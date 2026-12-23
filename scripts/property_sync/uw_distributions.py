#!/usr/bin/env python3
"""Actual distributions → ongoing underwriting → snapshot inputs (Morris 2026-12-23).

The Investor Waterfalls ledger (fed by the AppFolio batches) is the record of what was paid. This script
rebuilds the "Actual Distributions" tab of each ongoing underwriting file in SPEC from it, keeps the levered
cash flow used for returns linked to that tab, recalculates the file in Excel, and carries the new IRR,
multiple and distributions into the snapshot work folder (forecast JSON + distribution_history.json).
Runs on the 1st inside scripts/appfolio_batches_sync.py, and again at the start of the monthly snapshot job.

  uw_distributions.py [--commit] [--work DIR]     dry run unless --commit; prints one JSON result

Rule for a year in the returns (formula in the workbook, so it updates by itself):
  all 12 months paid              → what was actually paid
  part of the year paid           → the underwriting's figure for the year, or the amount paid if already higher
  no payment yet, a year the underwriting shows short of cash, or the sale year → the underwriting's figure
The file is replaced only if Excel calculated it, no cell turned into an error and the totals tie to the ledger;
the previous copy goes to the folder's Archive. Investor names never enter the workbook.
"""
import argparse, datetime as dt, glob, json, os, shutil, subprocess, sys, tempfile, warnings

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import sql, lit  # noqa: E402
import uw_check  # noqa: E402
import xl_patch  # noqa: E402

warnings.filterwarnings("ignore")
WORK = os.path.expanduser("~/fm-jobs/property-sync/work")
XL_TMP = os.path.expanduser("~/Library/Containers/com.microsoft.Excel/Data/tmp")
TAB, A, S = "Actual Distributions", "Annual CF - Current Q4 2026", "Current Returns Summary"
Y0, NY, R0, D0, DN = 2023, 12, 9, 26, 600      # annual table: first year, years, first row; monthly rows
MON = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()

# share: First Mile's part of the JV (returns are at 100%) · amf: monthly fee added back (returns before the fee)
# cols: year → annual cash flow column · paid/used/model: rows of that sheet · sale: cell with the sale year, or a year
SPEC = {
    "recqfxJfdqCXCLOuD": dict(slug="61-s-paramus", name="61 S Paramus", share=1, amf=0, paid=61, used=62, model=60,
                              cols=dict(zip(range(2024, 2034), "EFGHIJKLMN")), model_from=2027, sale="Assumptions!$C$46",
                              summary=(73, 2024, 2033), irr="C78", emx="C79", noi=33, after="2026 vs 2027 NOI",
                              basis="AppFolio's batch total includes the $52,500 monthly asset management fee. It is left out here, because the returns are after the fee and the cash flow already deducts it."),
    "recQX1kpeJKqIzvkU": dict(slug="paramus-plaza", name="Paramus Plaza", share=.2, amf=5200, paid=None, used=61, model=63,
                              cols=dict(zip(range(2024, 2032), "EFGHIJKL")), model_from=2027, sale="2031",
                              summary=None, irr="C73", emx="C74", noi=32, after="2026 Actual + Budget",
                              basis="AppFolio's batches carry no fee ($0 in its Fee column). The returns are before the $5,200 monthly fee, so it is added back once here, then divided by First Mile's 20% for the full JV."),
}
# 340: the model keeps a month-by-month cash balance (Monthly CF rows 98-105), so payments replace its distributions month by month
M340 = "recUUsUChvL3yQ96g"
SPEC[M340] = dict(batches="340 Mt Kemble", name="340 Mt Kemble", share=1, amf=0, sheet="Monthly CF", first="D", last="EE", after="2027 Forecast", noi=31,
                  irr_at=("Summary", "K2"), emx_at=("Summary", "K3"),
                  basis="AppFolio's 340 Mt Kemble batch: everything the property pays its owners, before the asset management fees the JVs pay out of it. "
                        "The model has no fee, so nothing is deducted or added back.")
NOT_LINKED = {   # why the other deals' returns do not take actual distributions
    "Red Bank": "only the 11/2026 Avalon payment since distributions were suspended; returns use the model's 2026 cash flow",
}


def uw_file(pid):
    f = [x for x in glob.glob(uw_check.ROOT + uw_check.SPEC[pid][0], recursive=True) if "~$" not in x and "/Archive/" not in x]
    if len(f) != 1:
        raise RuntimeError(f"{len(f)} underwriting files match")
    return f[0]


def ledger(slug):
    """[(period, paid date, 'Regular' | 'Capital', amount)], one row per month and type."""
    r = sql("select l.period::text as period, max(l.paid_date)::text as paid, (l.entry_type<>'distribution') as cap, sum(l.amount) as amt "
            f"from iw_vehicles v join iw_ledger l on l.vehicle_id=v.id where v.slug={lit(slug)} and l.status='actual' "
            "and l.entry_type in ('distribution','return_of_capital','capital_event') group by l.period, (l.entry_type<>'distribution') order by 1,3")
    if not isinstance(r, list) or not r:
        raise RuntimeError(f"no ledger rows for {slug}")
    d = lambda x: dt.date.fromisoformat(x[:10]) if x else None
    return [(d(x["period"]), d(x["paid"]), "Capital" if x["cap"] else "Regular", round(float(x["amt"]), 2)) for x in r]


def batches(name):
    """ledger() for a property-level AppFolio investment that is not an investor vehicle (iw_appfolio_batches)."""
    r = sql("select period::text as period, max(batch_date)::text as paid, sum(amount) as amt from iw_appfolio_batches "
            f"where investment={lit(name)} group by period order by 1")
    if not isinstance(r, list) or not r:
        raise RuntimeError(f"no AppFolio batches for {name}")
    d = lambda x: dt.date.fromisoformat(x[:10])
    return [(d(x["period"]), d(x["paid"]), "Regular", round(float(x["amt"]), 2)) for x in r]


def write_monthly(src, dst, s, rows):
    """340: Actual Distributions tab + Monthly CF rows 100-101 read from it. Package-level edit (the file has charts and data tables).

    Paid months (through the last payment on the tab): distribution = what was paid; cash not paid out, or paid beyond the month's
    cash flow, carries in the model's own cash balance. Next 12 months: a shortfall is carried and repaid from cash flow, not
    shown as a capital call. After that the model's own rules apply."""
    q, last, T = f"'{s['sheet']}'!", max(r[0] for r in rows), f"'{TAB}'!"
    out = {1: {2: (f"{s['name']} - Actual Distributions", "title")},
           2: {2: (f"Source: AppFolio distribution batches, through {last:%B %Y}. Rebuilt every month; do not type in this tab.", "sub")},
           3: {2: (s["basis"], "sub")},
           5: {2: ("Actual payments through", "txt"), 4: (f"=EOMONTH(MAX(B{D0}:B{DN}),0)", "mon")}}
    out[R0 - 1] = {c: (h, "head") for c, h in enumerate(["Year", "Regular", "Sale / refinance proceeds", "Total paid (100%)", "Months paid", "Model cash flow after debt, full year",
                                                        "Model cash flow, months paid", "Paid more / (less) than the model's cash flow"], 2)}
    rng, span = (lambda c: f"${c}${D0}:${c}${DN}"), (lambda r: f"{q}${s['first']}${r}:${s['last']}${r}")
    y0 = min(r[0] for r in rows).year
    for i in range(NY):
        r, y = R0 + i, y0 + i
        full = f"=SUMIFS({span(92)},{span(4)},\">=\"&DATE(B{r},1,1),{span(4)},\"<=\"&DATE(B{r},12,31))"
        out[r] = {2: (y, "int"), 3: (f'=SUMIFS({rng("E")},{rng("I")},B{r},{rng("D")},"Regular")', "num"), 4: (f'=SUMIFS({rng("E")},{rng("I")},B{r},{rng("D")},"Capital")', "num"),
                  5: (f"=C{r}+D{r}", "bold"), 6: (f'=COUNTIFS({rng("I")},B{r},{rng("D")},"Regular")', "int"), 7: (full, "lnk"),
                  8: (full[:-1] + f",{span(4)},\"<=\"&$D$5)", "lnk"), 9: (f"=IF(F{r}=0,0,E{r}-H{r})", "num")}
    r = R0 + NY
    out[r] = {2: ("Total", "tot"), **{c: (f"=SUM({x}{R0}:{x}{r - 1})", "tot") for c, x in ((3, "C"), (4, "D"), (5, "E"), (8, "H"), (9, "I"))}, 6: (None, "tot"), 7: (None, "tot")}
    out[r + 1] = {2: ("Paid months feed Monthly CF row 101. Cash not paid out, or paid ahead of cash flow, carries in the model's cash balance (row 104) into later distributions.", "sub")}
    out[r + 2] = {2: ("A shortfall in the 12 months after the last payment is repaid from later cash flow, not shown as a capital call.", "sub")}
    out[D0 - 1] = {c: (h, "head") for c, h in enumerate(["Month", "Date paid", "Type", "Paid to owners", "Model cash flow after debt", "Paid more / (less)", "Cash carried forward in the model", "Year"], 2)}
    for i, (per, paid, typ, amt) in enumerate(rows):
        r = D0 + i
        look = lambda k: f"=SUMIFS({span(k)},{span(4)},EOMONTH(B{r},0))"
        out[r] = {2: (per, "mon"), 3: (paid, "day"), 4: (typ, "inpc"), 5: (amt, "inp"), 6: (look(92), "lnk"), 7: (f"=E{r}-F{r}", "num"), 8: (look(104), "lnk"), 9: (f"=YEAR(B{r})", "int")}
    mid = dst + ".1.xlsx"
    xl_patch.put_sheet(src, mid, TAB, s["after"], out, (2, 12, 15, 15, 18, 16, 18, 18, 19), R0 - 1)
    w, f, ch = openpyxl.load_workbook(mid)[s["sheet"]], {}, {}
    cols = xl_patch.columns(s["first"], s["last"])
    for k, c in enumerate(cols):
        thru, old = f"{T}$D$5", w[f"{c}101"].value
        if not isinstance(old, str) or not old.startswith("="):
            raise RuntimeError(f"{s['sheet']}!{c}101 is not the expected formula")
        wrap = f"=IF({c}$4<={thru},SUMIFS({T}{rng('E')},{T}{rng('B')},EOMONTH({c}$4,-1)+1),"
        ch[f"{c}101"] = old if old.startswith(wrap) else f"{wrap}{old[1:]})"
        ch[f"{c}100"] = f"=IF({c}$4<=EOMONTH({thru},12),0,MIN({c}99+MAX({c}98,0),0))"
    for r in (100, 101):      # cells past the model's last month share formulas with the ones replaced: write them out unchanged
        for c in w[r]:
            if c.column_letter not in cols and c.column > 3 and isinstance(c.value, str) and c.value.startswith("="):
                ch[c.coordinate] = c.value
    xl_patch.patch(mid, dst, {s["sheet"]: ch})
    os.remove(mid)


def on_tab(wb):
    """The payments the workbook already carries, in ledger() form (dates left out)."""
    if TAB not in wb.sheetnames or wb[TAB].cell(D0 - 1, 2).value != "Month":
        return None
    w = wb[TAB]
    day = lambda x: x.date() if isinstance(x, dt.datetime) else x
    return [(day(w.cell(r, 2).value), w.cell(r, 4).value, w.cell(r, 5).value) for r in range(D0, DN + 1) if w.cell(r, 2).value]


def known_dates(wb):
    """Payment dates already on the tab, for ledger rows that have none: {(year, month, amount): date}."""
    if TAB not in wb.sheetnames:
        return {}
    w, out = wb[TAB], {}
    new = w.cell(D0 - 1, 2).value == "Month"
    for r in range(D0 if new else 1, w.max_row + 1):
        paid, amt = w.cell(r, 3 if new else 2).value, w.cell(r, 5).value
        key = w.cell(r, 2).value
        if isinstance(paid, (dt.date, dt.datetime)) and isinstance(amt, (int, float)):
            out[(key.year, key.month, round(amt, 2))] = paid
    return out


def build_tab(wb, s, rows):
    dates = known_dates(wb)
    rows = [(per, paid or dates.get((per.year, per.month, amt)), typ, amt) for per, paid, typ, amt in rows]
    idx = wb.sheetnames.index(TAB) if TAB in wb.sheetnames else wb.sheetnames.index(s["after"]) + 1
    if TAB in wb.sheetnames:
        del wb[TAB]
    w = wb.create_sheet(TAB, idx)
    w.sheet_view.showGridLines = False
    w.sheet_properties.tabColor = "1F6FB2"
    navy, f = "12355B", lambda **k: Font(name="Calibri", size=k.pop("size", 10), **k)
    head = lambda r, vals: [(lambda c: (setattr(c, "font", f(bold=True, color="FFFFFF")), setattr(c, "fill", PatternFill("solid", fgColor=navy)),
                             setattr(c, "alignment", Alignment(horizontal="center", vertical="center", wrap_text=True))))(w.cell(r, i, v)) for i, v in enumerate(vals, 2)]
    money = '#,##0_);(#,##0);"–"_)'
    w["B1"] = f"{s['name']} - Actual Distributions"; w["B1"].font = f(bold=True, size=14, color=navy)
    last = max(r[0] for r in rows)
    w["B2"] = f"Source: Investor Waterfalls ledger (AppFolio distribution batches), through {last:%B %Y}. Rebuilt every month; do not type in this tab."
    w["B3"] = s["basis"]
    for a in ("B2", "B3"):
        w[a].font = f(italic=True, size=9, color="6B7280")
    for r, lab, v, nf in ((4, "First Mile's share of the JV", s["share"], "0%"), (5, "Monthly asset management fee added back", s["amf"], money)):
        w.cell(r, 2, lab).font = f(); c = w.cell(r, 4, v); c.font, c.number_format = f(color="0000FF"), nf
    head(R0 - 1, ["Year", "Regular", "Sale / refinance proceeds", "Total for returns (100% of JV)", "Months paid", "Underwriting for the year",
                  "Underwriting to date (pro rata)", "Paid ahead of / (behind) underwriting"])
    w.row_dimensions[R0 - 1].height = 44
    rng = lambda c: f"${c}${D0}:${c}${DN}"
    for i in range(NY):
        r, y = R0 + i, Y0 + i
        col = s["cols"].get(y)
        vals = [y, f'=SUMIFS({rng("H")},{rng("I")},B{r},{rng("D")},"Regular")', f'=SUMIFS({rng("H")},{rng("I")},B{r},{rng("D")},"Capital")', f"=C{r}+D{r}",
                f'=COUNTIFS({rng("I")},B{r},{rng("D")},"Regular")']
        if col and y >= s["model_from"]:
            vals += [f"='{A}'!{col}{s['model']}", f"=IF(OR(B{r}={s['sale']},F{r}=0),0,G{r}*MIN(F{r},12)/12)", f"=IF(OR(B{r}={s['sale']},F{r}=0),0,E{r}-H{r})"]
        for c, v in enumerate(vals, 2):
            x = w.cell(r, c, v); x.font = f(bold=c == 5, color="008000" if c == 7 else "000000")
            x.number_format = "0" if c in (2, 6) else money
    r = R0 + NY
    for c in range(2, 10):
        x = w.cell(r, c, "Total" if c == 2 else f"=SUM({'ABCDEFGHI'[c-1]}{R0}:{'ABCDEFGHI'[c-1]}{r-1})" if c <= 5 else None)
        x.font, x.number_format, x.border = f(bold=True), money, Border(top=Side(style="thin"))
    w.cell(r + 1, 2, "Returns use what was paid once all 12 months are in. Until then a year stays at the underwriting's figure, or the amount paid if that is already higher.").font = f(italic=True, size=9, color="6B7280")
    w.cell(r + 2, 2, "The sale year, and years the underwriting shows short of cash, always stay at the underwriting.").font = f(italic=True, size=9, color="6B7280")
    head(D0 - 1, ["Month", "Date paid", "Type", "Paid to investors", "Fee added back", "First Mile level", "100% of JV", "Year"])
    for i, (per, paid, typ, amt) in enumerate(rows):
        r = D0 + i
        for c, v in enumerate([per, paid, typ, amt, f'=IF(D{r}="Regular",$D$5,0)', f"=E{r}+F{r}", f"=G{r}/$D$4", f"=YEAR(B{r})"], 2):
            x = w.cell(r, c, v)
            x.font = f(color="0000FF" if c in (2, 3, 4, 5) else "000000")
            x.number_format = {2: "mmm yyyy", 3: "m/d/yyyy", 9: "0"}.get(c, money)
            if c in (2, 3, 4): x.alignment = Alignment(horizontal="center")
    for c, wd in zip("ABCDEFGHI", (2, 12, 15, 15, 18, 14, 17, 17, 19)):
        w.column_dimensions[c].width = wd
    w.freeze_panes = "C9"
    w.page_setup.orientation, w.page_setup.fitToHeight = "landscape", 0
    w.sheet_properties.pageSetUpPr = openpyxl.worksheet.properties.PageSetupProperties(fitToPage=True)


def link(wb, s):
    a, T = wb[A], f"'{TAB}'!"
    for y, c in s["cols"].items():
        r = R0 + y - Y0
        paid, months = f"{T}$E${r}", f"{T}$F${r}"
        if s["paid"]:
            a[f"{c}{s['paid']}"] = f"={paid}"
            src = a[f"G{s['paid']}"]; a[f"{c}{s['paid']}"].number_format = src.number_format
        m = f"{c}{s['model']}"
        if y < s["model_from"]:
            a[f"{c}{s['used']}"] = f"={paid}"
        else:
            if s["paid"] is None:     # Plaza: the memo row carries the modeled figure for every year
                a[m] = f"={c}54+SUM({c}56:{c}59)"; a[m].number_format = a[f"G{s['model']}"].number_format
            a[f"{c}{s['used']}"] = f"=IF(OR({months}=0,{m}<0,{s['sale']}={y}),{m},IF({months}>=12,{paid},MAX({m},{paid})))"
    if s["summary"]:
        row, y1, y2 = s["summary"]
        for y in range(y1, y2 + 1):
            c = s["cols"][y]; wb[S][f"{c}{row}"] = f"='{A}'!{c}{s['used']}"
        a[f"P{s['paid']}"] = f"From the {TAB} tab: Investor Waterfalls ledger, AppFolio distribution batches."
        for q in wb["Sources & Notes"].iter_rows():
            for c in q:
                if isinstance(c.value, str) and "Not re-verified against the distribution ledger" in c.value:
                    c.value = f"From the {TAB} tab (Investor Waterfalls ledger, AppFolio distribution batches)."
    else:
        a["N61"] = (f"Years already paid = actual distributions, grossed up from FM's 20% share including the asset management fee to JV 100% ({TAB} tab). "
                    "Later years = modeled cash flow (row 63) until paid. Rows above are Yardi operations for reference and do not sum to row 61 in the actual years.")
        for w in wb:      # the first version of this tab kept the Chipotle proceeds in D46; now the 2026 sale column
            for r in w.iter_rows():
                for c in r:
                    if w.title != TAB and isinstance(c.value, str) and c.value.startswith("=") and f"{T}D46" in c.value:
                        c.value = c.value.replace(f"{T}D46", f"{T}$D${R0 + 2026 - Y0}")


def calc(path):
    """Recalculate a private copy in Excel; never touches workbooks the user has open."""
    n = f"fm_dist_{os.getpid()}.xlsx"
    p = os.path.join(XL_TMP, n)
    os.makedirs(XL_TMP, exist_ok=True)
    shutil.copyfile(path, p)
    t0 = os.path.getmtime(p)
    try:
        for step in ("open workbook workbook file name p", f'calculate workbook "{n}"', f'save workbook "{n}"', f'close workbook "{n}" saving no'):
            r = subprocess.run(["osascript", "-e", f'set p to (POSIX file "{p}") as text', "-e", f'tell application "Microsoft Excel" to {step}'],
                               capture_output=True, text=True, timeout=60)
            if r.returncode and not step.startswith("calculate"):   # opening with fullCalcOnLoad already calculates
                raise RuntimeError(f"Excel: {step.split()[0]}: {r.stderr.strip()[:160]}")
        if os.path.getmtime(p) <= t0:
            raise RuntimeError("Excel did not save the calculated file")
        shutil.copyfile(p, path)
    finally:
        if os.path.exists(p):
            os.remove(p)


def values(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    return {(w.title, c.coordinate): c.value for w in wb for r in w.iter_rows() for c in r if c.value is not None}


def one(pid, commit):
    s, f = SPEC[pid], uw_file(pid)
    monthly = pid == M340
    A_, irr_, emx_ = s.get("sheet", A), s.get("irr_at") or (S, s["irr"]), s.get("emx_at") or (S, s["emx"])
    rows = batches(s["batches"]) if monthly else ledger(s["slug"])
    out = {"property": s["name"], "file": os.path.basename(f), "through": rows[-1][0].strftime("%b %Y")}
    old = values(f)
    out["irr_before"], out["emx_before"] = old[irr_], old[emx_]
    wb = openpyxl.load_workbook(f)
    same = on_tab(wb) == [(a, t, m) for a, _, t, m in rows]
    new = old
    if not same:
        if os.path.exists(os.path.join(os.path.dirname(f), "~$" + os.path.basename(f))):
            raise RuntimeError("the workbook is open in Excel; close it and run again")
        stamp = os.path.getmtime(f)
        tmp = os.path.join(tempfile.mkdtemp(), os.path.basename(f))
        if monthly:
            write_monthly(f, tmp, s, rows)
        else:
            build_tab(wb, s, rows); link(wb, s)
            wb.calculation.fullCalcOnLoad = True
            wb.save(tmp)
        calc(tmp)
        new = values(tmp)
        err = [k for k, v in new.items() if isinstance(v, str) and v.startswith("#") and not str(old.get(k, "")).startswith("#")]
        lost = [k for k, v in old.items() if isinstance(v, (int, float)) and k[0] != TAB and new.get(k) is None]
        noi = [k for k in old if k[0] == A_ and k[1].lstrip("ABCDEFGHIJKLMNOPQRSTUVWXYZ") == str(s["noi"]) and isinstance(old[k], (int, float)) and abs(old[k] - (new.get(k) or 0)) > .5]
        own = [k for k, v in new.items() if k[0] == "Checks" and v is False]      # the model's own checks tab
        if err or lost or noi or own:
            raise RuntimeError(f"calculated file failed its checks: errors {err[:4]}, blanks {lost[:4]}, NOI moved {noi[:4]}, model checks {own}")
    paid = {}
    for per, _, typ, amt in rows:
        paid[per.year] = paid.get(per.year, 0) + (amt + (s["amf"] if typ == "Regular" else 0)) / s["share"]
    y0 = min(paid) if monthly else Y0
    for y, v in paid.items():
        t = new.get((TAB, f"E{R0 + y - y0}"))
        if t is None or abs(t - v) > 1:
            raise RuntimeError(f"{y}: tab {t} does not tie to the ledger {v:,.0f}")
    ly = rows[-1][0].year
    out.update(updated=not same, irr=new[irr_], emx=new[emx_], year=ly, paid_for_returns=round(paid[ly], 2),
               ahead=round(new.get((TAB, f"I{R0 + ly - y0}")) or 0, 2), committed=bool(commit and not same))
    if not same and commit:
        if os.path.getmtime(f) != stamp:
            raise RuntimeError("the workbook changed while this ran; run again")
        arch = os.path.join(os.path.dirname(f), "Archive"); os.makedirs(arch, exist_ok=True)
        base, n = f"{os.path.splitext(os.path.basename(f))[0]} - before {dt.date.today():%m.%d.%y} distributions", 1
        while os.path.exists(os.path.join(arch, base + (f" ({n})" if n > 1 else "") + ".xlsx")):
            n += 1
        shutil.copy2(f, os.path.join(arch, base + (f" ({n})" if n > 1 else "") + ".xlsx"))
        shutil.copyfile(tmp, f)
    elif not same:
        out["preview"] = tmp
    return out


def dump(path, obj):
    with open(path + ".tmp", "w") as fh:
        json.dump(obj, fh, indent=1, ensure_ascii=False)
    os.replace(path + ".tmp", path)


def update_work(work, res, commit):
    """Snapshot inputs: IRR / multiple / distribution in the forecast JSON, the latest year in distribution_history.json."""
    msg = []
    for pid, r in res.items():
        p = os.path.join(work, f"{pid}_forecast.json")
        if "error" in r or not os.path.exists(p):
            continue
        j = json.load(open(p)); rt = j["data"]["returns"]; new = (round(r["irr"], 4), round(r["emx"], 4))
        y = next((y for y in j["data"]["years"] if y["year"] == r["year"]), None)
        ch = (rt["irr"], rt["emx"]) != new
        rt["irr"], rt["emx"] = new
        if y and not y.get("distribution_projected") and r["paid_for_returns"] and dt.date.today().year >= r["year"] and r["through"].startswith("Dec") \
                and y.get("distribution") != r["paid_for_returns"]:
            y["distribution"] = r["paid_for_returns"]; ch = True
        if ch:
            msg.append(f"{r['property']}: snapshot returns {new[0]:.2%} / {new[1]:.2f}x")
            if commit: dump(p, j)
    p = os.path.join(work, "distribution_history.json")
    h = json.load(open(p))
    q = sql("select v.property_id as pid, v.slug, extract(year from l.period)::int as yr, l.entry_type as etype, sum(l.amount) as amt, max(l.period)::text as last_p "
            "from iw_vehicles v join iw_ledger l on l.vehicle_id=v.id where l.status='actual' and v.kind='equity_jv' and v.property_id is not null "
            "and l.entry_type in ('distribution','return_of_capital','capital_event','amf_paid') group by 1,2,3,4")
    if not isinstance(q, list):
        raise RuntimeError(f"ledger totals failed: {q}")
    top = max(x["yr"] for x in q)
    for pid in h:
        for yr in (top - 1, top):
            x = [i for i in q if i["pid"] == pid and i["yr"] == yr]
            cur = next((e for e in h[pid] if e["year"] == yr), None)
            if not x or (cur and cur["confidence"] != "ledger"):      # tax-return years are settled
                continue
            tot = lambda *t: round(sum(float(i["amt"]) for i in x if i["etype"] in t))
            dist, cap, amf = tot("distribution"), tot("return_of_capital", "capital_event"), tot("amf_paid")
            incl = pid == M340          # 340: what the property paid all owners, the JVs' fees included
            last = max(i["last_p"] for i in x)[:7]
            if incl:
                top_line = [b for b in batches(SPEC[M340]["batches"]) if b[0].year == yr]
                dist, cap = round(sum(b[3] for b in top_line)), 0
                src = f"AppFolio batches paid by the property to all owners {dist:,}, including the {amf:,} asset management fee the JVs pay from it"
            else:
                src = (f"Investor Waterfalls ledger (AppFolio batches): distributions {dist:,}" + (f" + sale / refinance proceeds {cap:,}" if cap else "")
                       + f"; asset management fee {amf:,}")
            e = {"year": yr, "distributed": dist + cap, "amf": amf, "confidence": "ledger", "source": f"Jan-{MON[int(last[5:]) - 1]} {yr}, {src}"}
            if cap: e["capital"] = cap
            if incl: e["amf_included"] = amf
            if cur is None or (cur["distributed"], cur["amf"]) != (e["distributed"], e["amf"]):
                msg.append(f"{pid} {yr}: distributed {(cur or {}).get('distributed') or 0:,} → {e['distributed']:,}, fee {(cur or {}).get('amf') or 0:,} → {amf:,}")
                h[pid] = sorted([z for z in h[pid] if z["year"] != yr] + [e], key=lambda z: z["year"])
    if commit and msg:
        dump(p, h)
    return msg


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--commit", action="store_true"); ap.add_argument("--work", default=WORK)
    a = ap.parse_args()
    res = {}
    for pid in SPEC:      # one at a time: they share Excel
        try:
            res[pid] = one(pid, a.commit)
        except Exception as e:
            res[pid] = {"property": SPEC[pid]["name"], "error": str(e)[:400]}
    try:
        work = update_work(a.work, res, a.commit)
    except Exception as e:
        work = [f"ERROR: {e}"]
    if a.commit and any(r.get("committed") for r in res.values()):      # the exit cap tables follow the new base case
        r = subprocess.run([sys.executable, "-W", "ignore", os.path.join(os.path.dirname(os.path.abspath(__file__)), "exit_caps.py"), a.work], capture_output=True, text=True)
        if r.returncode:
            work.append("ERROR: exit_caps.py: " + " ".join(l for l in r.stdout.splitlines() if "PROBLEM" in l)[:300])
    bad = any("error" in r for r in res.values()) or any(m.startswith("ERROR") for m in work)
    print(json.dumps({"committed": a.commit, "underwriting": list(res.values()), "snapshot_inputs": work, "not_linked": NOT_LINKED}, indent=1, default=str))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()

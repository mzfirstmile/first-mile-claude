#!/usr/bin/env python3
"""Monthly Debt Snapshot PDF — senior mortgages + investor (Ring / yen / USD) loans.

  python3 debt_snapshot.py                 # build for last month, copy to Dropbox
  python3 debt_snapshot.py --no-dropbox    # build only (review)

Inputs
  ~/fm-jobs/property-sync/work/debt_senior.json   curated senior-loan terms (one object per loan; see README).
      Each loan may name `bs_accounts` (balance_sheet_items account names): when the property's newest
      Yardi balance sheet has them, their sum replaces `current_balance` (so balances refresh monthly).
  Supabase iw_vehicles / iw_positions / iw_ledger   investor loans (kind loan | pref_equity), live.
  Supabase property_snapshots (kind forecast)       NOI for DSCR / debt yield.
  USD/JPY from api.frankfurter.dev (ECB), falls back to the last rate used.
Output
  ~/fm-jobs/property-sync/pdfs/<YYYY-MM>/First Mile Debt Snapshot <YYYY-MM>.pdf
  Dropbox 0.2 FMC Executive/10. Property…/Debt Snapshots/First Mile Debt Snapshot - <Mon YYYY>.pdf
Investor names and amounts stay out of the repo: they are read from the database at run time.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import dropbox_root, sql  # noqa: E402

JOB_DIR = Path.home() / "fm-jobs/property-sync"
WORK = JOB_DIR / "work"
SENIOR = WORK / "debt_senior.json"
FX_CACHE = JOB_DIR / "fx_usdjpy.json"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EXEC_PARENT = "0.2 FMC Executive"

# deal order on the report (property_id → label); investor-loan deals are resolved onto these
DEALS = [
    ("recqfxJfdqCXCLOuD", "61 S Paramus"),
    ("recQX1kpeJKqIzvkU", "Paramus Plaza"),
    ("recUUsUChvL3yQ96g", "340 Mt Kemble"),
    ("recF3zFKbY4wJ4P40", "1700 East Putnam (Greenwich)"),
    ("recxF4R64gbb5Sowj", "575 Broadway"),
    ("prop_deforest", "1 & 25 Deforest Ave (Summit)"),
    ("recRBRiverCentr01", "Red Bank — River Centre"),
    ("prop_132_40_metropolitan", "132-40 Metropolitan"),
    ("prop_60_18_metropolitan", "60-18 Metropolitan"),
    ("lifetime_az", "Lifetime Fitness — Arizona"),
]
DEAL_NAME = dict(DEALS)
DEAL_RE = [  # text in vehicle.property_name / position notes → deal
    (r"61 ?s(outh)? ?paramus", "recqfxJfdqCXCLOuD"), (r"paramus plaza", "recQX1kpeJKqIzvkU"),
    (r"greenwich|putnam", "recF3zFKbY4wJ4P40"), (r"deforest|summit", "prop_deforest"),
    (r"kemble", "recUUsUChvL3yQ96g"), (r"oakmanor", "prop_deforest"), (r"arizona|lifetime", "lifetime_az"),
]


def deal_of(text):
    t = (text or "").lower()
    for rx, pid in DEAL_RE:
        if re.search(rx, t):
            return pid
    return None


def usd_jpy():
    try:
        r = subprocess.run(["curl", "-sL", "--max-time", "20", "https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY"],
                           capture_output=True, text=True)
        d = json.loads(r.stdout)
        FX_CACHE.write_text(json.dumps(d))
        return float(d["rates"]["JPY"]), d["date"]
    except Exception:  # noqa: BLE001
        if FX_CACHE.exists():
            d = json.loads(FX_CACHE.read_text())
            return float(d["rates"]["JPY"]), d["date"] + " (cached)"
        return 160.0, "assumed"


def d(s):
    if not s:
        return None
    t = str(s)[:10]
    if re.fullmatch(r"\d{4}-\d{2}", t):
        t += "-01"
    try:
        return dt.date.fromisoformat(t)
    except ValueError:
        return None


def months_between(a, b):
    return (b.year - a.year) * 12 + (b.month - a.month) + (b.day - a.day) / 30.0


def basis_days(dc):
    return 360 if dc and "360" in dc else 365


def period_interest(bal, rate, dc, start, end):
    if not bal or not rate:
        return 0.0
    if dc == "30/360":
        days = (end.year - start.year) * 360 + (end.month - start.month) * 30 + (min(end.day, 30) - min(start.day, 30))
    else:
        days = (end - start).days
    return bal * rate * days / basis_days(dc)


def quarter_end(x):
    q = (x.month - 1) // 3 + 1
    m = q * 3
    nxt = dt.date(x.year + (m == 12), m % 12 + 1, 1)
    return nxt - dt.timedelta(days=1)


# ───────────────────────── investor loans (database) ─────────────────────────
def investor_loans(asof, fx_now):
    veh = sql("select id,slug,name,kind,status,currency,property_name,closing_date,end_date,interest_rate,day_count,"
              "payment_frequency,agreement_terms,notes from iw_vehicles where kind in ('loan','pref_equity')")
    pos = sql("select p.id,p.vehicle_id,p.investor_id,p.commitment,p.currency,p.usd_amount,p.fx_rate,p.rate,p.wire_date,"
              "p.exit_date,p.status,p.notes,i.name inv,i.contact_name contact,i.country from iw_positions p left join iw_investors i on i.id=p.investor_id")
    led = sql("select vehicle_id,investor_id,period,paid_date,entry_type,amount,currency,status,note from iw_ledger "
              "where entry_type in ('principal_paydown','interest_paid')")
    out, converted = [], []
    for v in veh:
        vpos = [p for p in pos if p["vehicle_id"] == v["id"]]
        vled = [l for l in led if l["vehicle_id"] == v["id"]]
        last_int = max([d(l["period"]) for l in vled if l["entry_type"] == "interest_paid" and l["status"] == "actual"] or [None],
                       key=lambda x: x or dt.date.min)
        if v["status"] == "realized":
            for p in vpos:
                if p["status"] == "exited" and "convert" in (p["notes"] or "").lower():
                    converted.append({"name": v["name"], "amount": p["commitment"], "currency": p["currency"],
                                      "date": p["exit_date"], "note": p["notes"]})
            continue
        for p in vpos:
            if p["status"] not in ("active",):
                continue
            paid = sum(l["amount"] for l in vled if l["entry_type"] == "principal_paydown" and l["status"] == "actual"
                       and l["investor_id"] == p["investor_id"] and d(l["period"]) <= asof)
            pieces = [(p["notes"], p["commitment"])]
            m = re.search(r"greenwich\s*¥\s*([\d,.]+)\s*m", (p["notes"] or "").lower())
            if m and v["currency"] == "JPY":   # one holder split across two deals (Greenwich + a 61 S Paramus replacement)
                g = float(m.group(1).replace(",", "")) * 1e6
                pieces = [("Greenwich", g), ("61 South Paramus", p["commitment"] - g)]
            for note, amt in pieces:
                deal = deal_of(note) or deal_of(v["property_name"])
                bal = amt - (paid if note == pieces[0][0] else 0)
                fx0 = (p["fx_rate"] or (amt / p["usd_amount"] if p["usd_amount"] else None)) if v["currency"] == "JPY" else 1
                if len(pieces) > 1:   # split holder: Greenwich piece carries the position's USD; the rest replaced an earlier note
                    if note == "Greenwich":
                        fx0 = amt / p["usd_amount"] if p["usd_amount"] else fx0
                    else:
                        rep = [q for q in vpos if q["status"] == "replaced" and q["fx_rate"]]
                        fx0 = rep[0]["fx_rate"] if rep else fx0
                rate = p["rate"] or v["interest_rate"]
                usd_fund = bal / fx0 if (v["currency"] == "JPY" and fx0) else bal
                usd_now = bal / fx_now if v["currency"] == "JPY" else bal
                flag = None
                if v["slug"] == "pref-fund-ii-jpy" and "oakmanor" in (note or "").lower():
                    flag = "Listed in the Pref Fund II statement at 6% — may duplicate the $1.5M USD loan from the same holder; excluded from totals until confirmed"
                out.append({"vehicle": v["name"], "slug": v["slug"], "kind": v["kind"], "deal": deal,
                            "holder": p["inv"], "contact": p["contact"], "country": p["country"], "currency": v["currency"], "original": amt, "repaid": amt - bal,
                            "balance": bal, "fx_funding": fx0 if v["currency"] == "JPY" else None,
                            "usd_funding": usd_fund, "usd_now": usd_now, "rate": rate, "day_count": v["day_count"],
                            "frequency": v["payment_frequency"], "funded": p["wire_date"], "maturity": v["end_date"],
                            "last_interest_period": str(last_int) if last_int else None, "flag": flag})
    return out, converted


# ───────────────────────── senior loans (curated + balance sheet refresh) ─────────────────────────
def senior_loans():
    if not SENIOR.exists():
        return []
    loans = json.loads(SENIOR.read_text())
    bs_rows = sql("select property_id, period, account_name, amount from balance_sheet_items where not is_header")
    for ln in loans:
        accts = ln.get("bs_accounts") or []
        if not accts:
            continue
        mine = [r for r in bs_rows if r["property_id"] == ln["property_id"]]
        if not mine:
            continue
        per = max(r["period"] for r in mine)
        rows = [r for r in mine if r["period"] == per and r["account_name"] in [a.lstrip("-") for a in accts]]
        if not rows:
            continue
        sign = {a.lstrip("-"): (-1 if a.startswith("-") else 1) for a in accts}
        bal = sum(sign[r["account_name"]] * abs(r["amount"]) for r in rows)
        if bal > 0 and (not ln.get("balance_as_of") or per >= ln["balance_as_of"][:7]):
            ln["statement_balance"] = ln.get("current_balance")
            ln["current_balance"] = round(bal, 2)
            ln["balance_as_of"] = f"{per}-28" if len(per) == 7 else per
            ln["balance_source"] = f"Yardi balance sheet {per}"
    return loans


def noi_by_property(year):
    rows = sql("select distinct on (property_id) property_id, data->'years' ys from property_snapshots "
               "where kind='forecast' order by property_id, as_of desc")
    out = {}
    for r in rows:
        ys = r["ys"] if isinstance(r["ys"], list) else json.loads(r["ys"] or "[]")
        for y in ys:
            if y.get("year") in (year, year + 1):
                out.setdefault(r["property_id"], {})[y["year"]] = y.get("noi")
    return out


# ───────────────────────── HTML ─────────────────────────
def m(x, dec=0):
    if x is None:
        return "—"
    s = f"{abs(x)/1e6:,.2f}M" if abs(x) >= 1e6 else f"{abs(x):,.{dec}f}"
    return ("(" if x < 0 else "") + "$" + s + (")" if x < 0 else "")


def yen(x):
    return "—" if x is None else f"¥{x/1e6:,.{0 if abs(x) >= 1e8 or x % 1e6 == 0 else 2}f}M"


def pct(x, dec=2):
    return "—" if x is None else f"{x*100:.{dec}f}%"


def date_s(x):
    x = d(x)
    return x.strftime("%-m/%-d/%Y") if x else "—"


def esc(s):
    return html.escape(str(s)) if s is not None else ""


CSS = """
@page{size:17in 11in;margin:.45in}
*{box-sizing:border-box}body{font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;color:#1d2433;font-size:10.5px;margin:0}.card{font-size:9.5px}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:16px 0 6px;color:#14315c;border-bottom:2px solid #14315c;padding-bottom:3px}
h3{font-size:12.5px;margin:10px 0 4px;color:#14315c}
.hdr{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #14315c;padding-bottom:8px;margin-bottom:10px}
.sub{color:#5a6475;font-size:11px}
.kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin:8px 0}
.kpi{border:1px solid #d6dbe4;border-radius:6px;padding:7px 9px}.kpi b{display:block;font-size:17px;margin-top:2px}.kpi span{color:#5a6475;font-size:10px}
table{border-collapse:collapse;width:100%}th,td{padding:3px 5px;border-bottom:1px solid #e3e7ee;text-align:right;vertical-align:top}
th{background:#eef2f8;color:#14315c;font-size:9.5px;text-transform:uppercase;letter-spacing:.02em}
td.l,th.l{text-align:left}tr.tot td{font-weight:700;border-top:2px solid #14315c;background:#f6f8fb}
tr.deal td{background:#f6f8fb;font-weight:700;color:#14315c}
.pill{display:inline-block;padding:0 5px;border-radius:8px;font-size:9px;font-weight:600}
.red{background:#fde8e8;color:#a32020}.amb{background:#fff3d6;color:#8a5a00}.grn{background:#e3f4e8;color:#1f6b35}.blu{background:#e8eef8;color:#2b4c7e}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}.grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
.card{border:1px solid #d6dbe4;border-radius:6px;padding:8px 10px;break-inside:avoid}
.card h3{margin-top:0}.kv{display:grid;grid-template-columns:118px 1fr;gap:1px 8px}.kv div:nth-child(odd){color:#5a6475}
.note{color:#5a6475;font-size:9.5px;margin-top:4px}.pb{break-before:page}
.bar{height:12px;display:inline-block;vertical-align:middle}
ul.q{margin:4px 0 0 16px;padding:0}ul.q li{margin:2px 0}
"""


def maturity_pill(mat, asof):
    md = d(mat)
    if not md:
        return ""
    mo = months_between(asof, md)
    if mo < 0:
        return '<span class="pill red">past maturity</span>'
    if mo <= 12:
        return f'<span class="pill red">{mo:.0f} mo</span>'
    if mo <= 24:
        return f'<span class="pill amb">{mo:.0f} mo</span>'
    return f'<span class="pill grn">{mo/12:.1f} yrs</span>'


def ladder_svg(items, asof):
    """items: [(year, senior_usd, investor_usd)]"""
    if not items:
        return ""
    mx = max(s + i for _, s, i in items) or 1
    W, H, bw, T = 760, 170, 48, 18
    gap = (W - 60) / max(len(items), 1)
    parts = [f'<svg width="{W}" height="{H + 34 + T}" xmlns="http://www.w3.org/2000/svg" font-size="10" font-family="Helvetica"><g transform="translate(0,{T})">']
    for k, (yr, s, i) in enumerate(items):
        x = 40 + k * gap
        hs, hi = H * s / mx, H * i / mx
        parts.append(f'<rect x="{x}" y="{H - hs}" width="{bw}" height="{hs}" fill="#14315c"/>')
        parts.append(f'<rect x="{x}" y="{H - hs - hi}" width="{bw}" height="{hi}" fill="#d9a441"/>')
        parts.append(f'<text x="{x + bw/2}" y="{H + 13}" text-anchor="middle">{yr}</text>')
        parts.append(f'<text x="{x + bw/2}" y="{H - hs - hi - 4}" text-anchor="middle" font-weight="700">{m(s + i)}</text>')
    parts.append(f'<rect x="40" y="{H + 20}" width="10" height="10" fill="#14315c"/><text x="54" y="{H + 29}">Senior mortgages</text>'
                 f'<rect x="170" y="{H + 20}" width="10" height="10" fill="#d9a441"/><text x="184" y="{H + 29}">Investor loans (yen at today\'s rate)</text></g></svg>')
    return "".join(parts)


def build_html(asof, label, senior, inv, converted, fx, fx_date, noi):
    yr = asof.year + 1   # forward year for DSCR / debt yield (next year's forecast NOI)
    cur = [s for s in senior if s.get("status", "current") == "current"]
    tot_sr = sum(s.get("current_balance") or 0 for s in cur)
    counted = [i for i in inv if not i["flag"]]
    tot_inv_now = sum(i["usd_now"] for i in counted)
    tot_inv_fund = sum(i["usd_funding"] for i in counted)
    jpy = sum(i["balance"] for i in counted if i["currency"] == "JPY")
    wa_sr = sum((s.get("current_balance") or 0) * (s.get("rate") or 0) for s in cur) / tot_sr if tot_sr else None
    ds_sr = sum(s.get("annual_debt_service") or 0 for s in cur)
    soon = [s for s in cur if d(s.get("maturity_date")) and months_between(asof, d(s["maturity_date"])) <= 24]
    inv_int = sum(i["usd_now"] * (i["rate"] or 0) for i in counted)

    # ── page 1: summary by deal ──
    rows = []
    for pid, name in DEALS:
        sl = [s for s in cur if s["property_id"] == pid]
        il = [i for i in inv if i["deal"] == pid]
        if not sl and not il:
            continue
        sbal = sum(s.get("current_balance") or 0 for s in sl)
        ibal = sum(i["usd_now"] for i in il if not i["flag"])
        n = noi.get(pid, {})
        n_now = n.get(yr) or n.get(yr - 1)
        sds = sum(s.get("annual_debt_service") or 0 for s in sl)
        ids = sum(i["usd_now"] * (i["rate"] or 0) for i in il if not i["flag"])
        dscr = n_now / sds if (n_now and sds) else None
        dscr_all = n_now / (sds + ids) if (n_now and sds + ids) else None
        lenders = "<br>".join(f"{esc(s['lender'])} — {esc(s.get('rate_label') or pct(s.get('rate')) + ' ' + (s.get('rate_type') or ''))}" for s in sl) or "—"
        mats = "<br>".join(f"{date_s(s.get('maturity_date'))}{'*' if s.get('maturity_note') else ''} {maturity_pill(s.get('maturity_date'), asof)}" for s in sl) or "—"
        il = [i for i in il if not i["flag"]]
        invs = "<br>".join(sorted({f"{esc(i['vehicle'].split(' — ')[0])} {pct(i['rate'], 1)}" for i in il})) or "—"
        iyen = sum(i["balance"] for i in il if i["currency"] == "JPY")
        imat = "<br>".join(sorted({date_s(i['maturity']) for i in il})) or "—"
        rows.append(f"<tr><td class='l'><b>{esc(name)}</b></td><td class='l'>{lenders}</td><td>{m(sbal) if sl else '—'}</td><td class='l'>{mats}</td>"
                    f"<td class='l'>{invs}</td><td><b>{yen(iyen) if iyen else '—'}</b></td><td>{m(ibal) if il else '—'}</td><td class='l'>{imat}</td><td><b>{m(sbal + ibal)}</b></td>"
                    f"<td>{m(n_now)}</td><td>{f'{dscr:.2f}x' if dscr else '—'}</td><td>{f'{dscr_all:.2f}x' if dscr_all else '—'}</td>"
                    f"<td>{pct(n_now / sbal, 1) if (n_now and sbal) else '—'}</td></tr>")
    rows.append(f"<tr class='tot'><td class='l'>Total</td><td></td><td>{m(tot_sr)}</td><td></td><td></td><td>{yen(jpy)}</td><td>{m(tot_inv_now)}</td><td></td>"
                f"<td>{m(tot_sr + tot_inv_now)}</td><td></td><td></td><td></td><td></td></tr>")

    # maturity ladder
    years = {}
    for s in cur:
        md = d(s.get("maturity_date"))
        if md:
            years.setdefault(md.year, [0, 0])[0] += s.get("current_balance") or 0
    for i in counted:
        md = d(i["maturity"])
        if md:
            years.setdefault(md.year, [0, 0])[1] += i["usd_now"]
    ladder = ladder_svg([(y, *years[y]) for y in sorted(years)], asof)

    kpis = (f"<div class='kpis'>"
            f"<div class='kpi'><span>Senior mortgage debt</span><b>{m(tot_sr)}</b><span>{len(cur)} loans · W.A. rate {pct(wa_sr)}</span></div>"
            f"<div class='kpi'><span>Investor loans (Ring / yen / USD)</span><b>{m(tot_inv_now)}</b><span>{len(counted)} notes · at ¥{fx:,.2f}/$</span></div>"
            f"<div class='kpi'><span>Total debt</span><b>{m(tot_sr + tot_inv_now)}</b><span>senior + investor</span></div>"
            f"<div class='kpi'><span>Annual debt service</span><b>{m(ds_sr + inv_int)}</b><span>senior {m(ds_sr)} · investor interest {m(inv_int)}</span></div>"
            f"<div class='kpi'><span>Senior maturing ≤ 24 months</span><b>{m(sum(s.get('current_balance') or 0 for s in soon))}</b><span>{len(soon)} loan(s)</span></div>"
            f"<div class='kpi'><span>Yen exposure</span><b>{yen(jpy)}</b><span>{m(tot_inv_fund - tot_inv_now)} {'less' if tot_inv_fund >= tot_inv_now else 'more'} in USD than at funding</span></div>"
            "</div>")

    new = [s for s in cur if d(s.get("origination_date")) and d(s["origination_date"]) > asof]
    later = "".join(f", {esc(DEAL_NAME.get(s['property_id']))} updated for its {d(s['origination_date']):%B %-d} refinance" for s in new)
    p1 = (f"<div class='hdr'><div><h1>First Mile Capital — Debt Snapshot</h1><div class='sub'>Balances as of {asof:%B %-d, %Y}{later} · "
          f"USD/JPY {fx:,.2f} ({esc(fx_date)}, ECB)</div></div><div class='sub'>Prepared {dt.date.today():%B %-d, %Y}</div></div>"
          + kpis +
          "<h2>Debt by property</h2><table><tr><th class='l'>Property</th><th class='l'>Senior lender · rate</th><th>Senior balance</th>"
          "<th class='l'>Senior maturity</th><th class='l'>Investor loans</th><th>Yen due</th><th>Investor loans in USD today</th><th class='l'>Investor maturity</th>"
          f"<th>Total debt</th><th>NOI {yr} (fcst)</th><th>DSCR senior</th><th>DSCR incl. investor</th><th>Debt yield (senior)</th></tr>"
          + "".join(rows) + "</table>"
          f"<div class='note'>NOI is the {yr} forecast from the monthly property snapshot. "
          "DSCR = NOI ÷ annual debt service; investor-loan debt service is interest only at today's yen rate. "
          "Investor loans sit above the property's senior loan in the capital stack — they are owed by First Mile's investing entities, not by the property."
          + "".join(f" * {esc(DEAL_NAME.get(s['property_id']))} maturity {esc(s['maturity_note'])}." for s in cur if s.get("maturity_note")) + "</div>"
          f"<div class='grid2'><div><h2>Maturity ladder</h2>{ladder}</div><div><h2>Watch list</h2>{watch_html(cur, inv, asof)}</div></div>")

    # ── page 2: senior loan cards ──
    cards = []
    for s in cur:
        res = "".join(f"<tr><td class='l'>{esc(r.get('name'))}</td><td>{m(r.get('balance'))}</td><td>{m(r.get('monthly_deposit'))}</td></tr>"
                      for r in (s.get("reserves") or []))
        res = (f"<table style='margin-top:4px'><tr><th class='l'>Reserve</th><th>Balance</th><th>Monthly</th></tr>{res}</table>" if res else "")
        bal_note = (f" <span class='note'>(statement {m(s['statement_balance'])})</span>" if s.get("statement_balance") and abs(s["statement_balance"] - s["current_balance"]) > 1 else "")
        cards.append(
            f"<div class='card'><h3>{esc(DEAL_NAME.get(s['property_id'], s.get('property')))} — {esc(s.get('lender'))}"
            f"{' · ' + esc(s.get('tranche')) if s.get('tranche') and s['tranche'] != 'senior' else ''}</h3><div class='kv'>"
            f"<div>Balance</div><div><b>{m(s.get('current_balance'))}</b> as of {date_s(s.get('balance_as_of'))}{bal_note} · original {m(s.get('original_amount'))}</div>"
            f"<div>Rate</div><div>{pct(s.get('rate'), 3)} {esc(s.get('rate_type') or '')}{' · ' + esc(s['index_spread']) if s.get('index_spread') else ''}"
            f"{' · hedge: ' + esc(s['rate_hedge']) if s.get('rate_hedge') else ''}</div>"
            f"<div>Debt service</div><div>{m(s.get('monthly_debt_service'))}/mo · {m(s.get('annual_debt_service'))}/yr</div>"
            f"<div>Amortization</div><div>{esc(s.get('amortization') or '—')}</div>"
            f"<div>Originated / matures</div><div>{date_s(s.get('origination_date'))} → <b>{date_s(s.get('maturity_date'))}</b> {maturity_pill(s.get('maturity_date'), asof)}{' <i>' + esc(s['maturity_note']) + '</i>' if s.get('maturity_note') else ''}"
            f"{'<br>Extensions: ' + esc(s['extension_options']) if s.get('extension_options') else ''}</div>"
            f"<div>Prepayment</div><div>{esc(s.get('prepayment') or '—')}</div>"
            f"<div>Covenants</div><div>{esc(s.get('covenants') or '—')}</div>"
            f"<div>Recourse</div><div>{esc(s.get('recourse_guarantor') or '—')}</div>"
            f"<div>Servicer / type</div><div>{esc(s.get('servicer') or '—')} · {esc(s.get('loan_type') or '—')}</div>"
            f"<div>Reporting</div><div>{esc(s.get('reporting') or '—')}</div></div>{res}</div>")
    prop = [s for s in senior if s.get("status") == "proposed"]
    prows = "".join(f"<tr><td class='l'>{esc(DEAL_NAME.get(s['property_id']))}</td><td class='l'>{esc(s.get('lender'))}</td>"
                    f"<td>{m(s.get('original_amount') or s.get('current_balance'))}</td><td>{pct(s.get('rate'), 2)}</td>"
                    f"<td class='l'>{esc(s.get('index_spread') or s.get('rate_type') or '')}</td><td class='l'>{esc(s.get('amortization') or '')}</td>"
                    f"<td class='l'>{esc(s.get('notes') or '')}</td></tr>" for s in prop)
    p2 = ("<div class='pb'></div><h2>Senior mortgage terms</h2><div class='grid3'>" + "".join(cards) + "</div>")
    p1 += ((("<h2>Refinancings in progress (not closed)</h2><table><tr><th class='l'>Property</th><th class='l'>Lender</th><th>Amount</th>"
              "<th>Rate</th><th class='l'>Index</th><th class='l'>Amortization</th><th class='l'>Status</th></tr>" + prows + "</table>") if prows else ""))

    # ── page 3: investor loans ──
    irows = []
    for pid, name in DEALS:
        il = [i for i in inv if i["deal"] == pid]
        if not il:
            continue
        irows.append(f"<tr class='deal'><td class='l' colspan='2'>{esc(name)}</td><td>{deal_due(il)[0]}</td><td>{deal_due(il)[1]}</td><td colspan='9'></td></tr>")
        for i in sorted(il, key=lambda x: (x["vehicle"], -(x["balance"] or 0))):
            ccy = i["currency"]
            nxt = next_payment(i, asof)
            irows.append(
                f"<tr{GREY if i['flag'] else ''}><td class='l'><b>{esc(i['holder'])}</b></td><td class='l'>{esc(i['vehicle'])}</td>"
                f"<td><b>{yen(i['balance']) if ccy == 'JPY' else '—'}</b></td><td><b>{m(i['usd_now'])}</b></td>"
                f"<td>{yen(i['original']) if ccy == 'JPY' else m(i['original'])}</td>"
                f"<td>{(yen(i['repaid']) if ccy == 'JPY' else m(i['repaid'])) if i['repaid'] else '—'}</td>"
                f"<td>{('¥%.2f' % i['fx_funding']) if i['fx_funding'] else '—'}</td><td>{m(i['usd_funding'])}</td>"
                f"<td>{pct(i['rate'], 1)} {esc(i['day_count'] or '')}</td><td>{date_s(i['funded'])}</td><td>{date_s(i['maturity'])} {maturity_pill(i['maturity'], asof)}</td>"
                f"<td class='l'>{nxt}</td><td class='l'>{esc(i['flag'] or '')}</td></tr>")
    irows.append(f"<tr class='tot'><td class='l' colspan='2'>Total (excluding rows to confirm)</td><td>{yen(jpy)}</td><td>{m(tot_inv_now)}</td><td colspan='3'></td><td>{m(tot_inv_fund)}</td><td colspan='5'></td></tr>")
    conv = "".join(f"<li>{esc(c['name'])}: {m(c['amount'])} converted {date_s(c['date'])} — {esc(c['note'])}</li>" for c in converted)
    p3 = ("<div class='pb'></div><h2>Investor loans — Ring / yen pref funds and USD loans</h2>"
          "<table><tr><th class='l'>Lender</th><th class='l'>Vehicle</th><th>Yen due</th><th>USD today</th><th>Original</th><th>Repaid</th><th>FX at funding</th>"
          "<th>USD at funding</th><th>Rate</th><th>Funded</th><th>Maturity</th><th class='l'>Next interest payment</th><th class='l'>Note</th></tr>"
          + "".join(irows) + "</table>"
          f"<div class='note'>Yen balances converted at ¥{fx:,.2f}/$ ({esc(fx_date)}). 'USD at funding' uses the rate locked when each note was wired; "
          "the difference is the unhedged FX gain (yen weaker) or loss (yen stronger) on repayment. Interest is paid quarterly in arrears; "
          "the next-payment column is the contractual amount for the current quarter (yen notes at today's rate). "
          "Source: Investor Waterfalls ledger (payments recorded through the latest AppFolio / tracker update).</div>"
          + "<h2>Who the yen lenders are</h2>" + lenders_html(inv)
          + (f"<h3>Converted / repaid</h3><ul class='q'>{conv}</ul>" if conv else ""))
    return f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>Debt Snapshot {label}</title><style>{CSS}</style></head><body>{p1}{p2}{p3}</body></html>"


SENIOR_ALL: list = []
GREY = ' style="color:#8a8f99"'


def deal_due(il):
    il = [i for i in il if not i["flag"]]
    y = sum(i["balance"] for i in il if i["currency"] == "JPY")
    return (yen(y) if y else "—"), m(sum(i["usd_now"] for i in il))


def lenders_html(inv):
    """One line per person behind the yen notes, from the investor records (company, contact, country, deals)."""
    people = {}
    for i in inv:
        people.setdefault(i["contact"] or i["holder"], []).append(i)
    out = []
    for who, notes in people.items():
        jp = [i for i in notes if i["currency"] == "JPY"]
        if not jp:
            continue
        due = sum(i["balance"] for i in jp if not i["flag"])
        cos = [c for c in dict.fromkeys(i["holder"] for i in notes) if c != who]
        by = {}
        for i in notes:
            if not i["flag"]:
                k = (i["deal"], i["currency"])
                by[k] = by.get(k, 0) + i["balance"]
        what = ", ".join(f"{yen(v) if c == 'JPY' else m(v) + ' USD'} on {DEAL_NAME.get(dl, dl)}" for (dl, c), v in by.items())
        since = min((d(i["funded"]) for i in notes if d(i["funded"])), default=None)
        place = f"{esc(notes[0]['country'])}-based" if notes[0]["country"] else ""
        out.append((due, f"<div class='card'><h3>{esc(who)}</h3>{place} {'lender through ' + esc(', '.join(cos)) if cos else 'individual lender'}: "
                         f"{esc(what)}.{f' With First Mile since {since:%B %Y}.' if since else ''}</div>"))
    return "<div class='grid3'>" + "".join(h for _, h in sorted(out, key=lambda x: -x[0])) + "</div>"


def next_payment(i, asof):
    start = d(i["last_interest_period"]) + dt.timedelta(days=1) if i["last_interest_period"] else d(i["funded"])
    if not start:
        return "—"
    end = quarter_end(max(start, asof.replace(day=1)))
    amt = period_interest(i["balance"], i["rate"], i["day_count"], start - (dt.timedelta(days=1) if i["day_count"] != "30/360" else dt.timedelta(0)), end)
    if i["currency"] == "JPY":
        return f"{yen(amt)} (≈{m(i['usd_now'] / i['balance'] * amt if i['balance'] else 0)}) for {start:%-m/%-d}–{end:%-m/%-d/%y}"
    return f"{m(amt)} for {start:%-m/%-d}–{end:%-m/%-d/%y}"


def watch_html(cur, inv, asof):
    items = []
    for s in cur + [x for x in SENIOR_ALL if x.get("status") == "proposed" and x.get("watch")]:
        md = d(s.get("maturity_date")) if s.get("status", "current") == "current" else None
        if md and months_between(asof, md) <= 24 and not s.get("watch"):
            items.append(f"<li><b>{esc(DEAL_NAME.get(s['property_id']))}</b>: {esc(s['lender'])} {m(s.get('current_balance'))} matures {date_s(md)} "
                         f"({months_between(asof, md):.0f} months)</li>")
        if s.get("rate_hedge_expiry") and d(s["rate_hedge_expiry"]) and months_between(asof, d(s["rate_hedge_expiry"])) <= 12:
            items.append(f"<li><b>{esc(DEAL_NAME.get(s['property_id']))}</b>: rate cap expires {date_s(s['rate_hedge_expiry'])}</li>")
        for q in s.get("watch") or []:
            items.append(f"<li><b>{esc(DEAL_NAME.get(s['property_id']))}</b>: {esc(q)}</li>")
    seen = set()
    for i in inv:
        md = d(i["maturity"])
        k = (i["vehicle"], i["deal"])
        if md and months_between(asof, md) <= 24 and k not in seen:
            seen.add(k)
            items.append(f"<li><b>{esc(DEAL_NAME.get(i['deal'], i['deal']))}</b>: {esc(i['vehicle'])} notes mature {date_s(md)}</li>")
        if i["flag"] and k not in seen:
            seen.add(k)
            items.append(f"<li><b>{esc(DEAL_NAME.get(i['deal'], i['deal']))}</b>: {esc(i['flag'])}</li>")
    return "<ul class='q'>" + "".join(items) + "</ul>" if items else "<div class='note'>Nothing maturing within 24 months.</div>"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-dropbox", action="store_true")
    ap.add_argument("--asof", help="YYYY-MM-DD (default: last day of last month)")
    a = ap.parse_args()
    today = dt.date.today()
    asof = d(a.asof) if a.asof else today.replace(day=1) - dt.timedelta(days=1)
    label = asof.strftime("%Y-%m")
    fx, fx_date = usd_jpy()
    senior = senior_loans()
    inv, converted = investor_loans(asof, fx)
    noi = noi_by_property(asof.year)
    out_dir = JOB_DIR / "pdfs" / label
    out_dir.mkdir(parents=True, exist_ok=True)
    html_f = out_dir / f"debt_snapshot_{label}.html"
    SENIOR_ALL[:] = senior
    html_f.write_text(build_html(asof, label, senior, inv, converted, fx, fx_date, noi))
    pdf = out_dir / f"First Mile Debt Snapshot {label}.pdf"
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", f"--print-to-pdf={pdf}",
                    html_f.as_uri()], capture_output=True, timeout=180)
    if not pdf.exists():
        sys.exit("PDF not produced")
    dest = None
    if not a.no_dropbox:
        base = dropbox_root() / EXEC_PARENT
        rep = sorted(base.glob("10. Property*"))
        dd = (rep[0] if rep else base / "10. Property Reporting & Cash Planning") / "Debt Snapshots"
        dd.mkdir(parents=True, exist_ok=True)
        issued = dt.date(asof.year + (asof.month == 12), asof.month % 12 + 1, 1)
        dest = dd / f"First Mile Debt Snapshot - {issued:%b %Y}.pdf"
        shutil.copy2(pdf, dest)
    print(json.dumps({"pdf": str(pdf), "dropbox": str(dest) if dest else None, "senior_loans": len(senior),
                      "investor_notes": len(inv), "usdjpy": fx}, indent=1))


if __name__ == "__main__":
    main()

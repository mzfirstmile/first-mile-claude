#!/usr/bin/env python3
"""Monthly billing audit (Morris 2026-12-30): did we bill, and collect, what each lease says?

  python3 billing_audit.py [--month YYYY-MM] [--json OUT]     # builds the findings and billing/reports/<month>.{json,html}

Expected charges come from the signed leases (billing/leases/<property_id>.json, built per LEASE_ABSTRACT_BRIEF.md), never from Yardi,
the budget or the underwriting. They are tested against:
  1. the Yardi rent roll (what is set up to bill each tenant),   2. booked base rent less concessions in the ledger, month by month,
  3. aged receivables (what was not collected).
Lease data, settled items and results stay in ~/fm-jobs/property-sync/billing (tenant rents never go in this repo).
settled.json: [{"property_id","tenant","kind","note","through":"YYYY-MM"|null}] = differences Morris or Accounting has explained."""
import argparse
import datetime as dt
import html
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import billing_reports as br  # noqa: E402
from common import BY_ID, dropbox_root, sql  # noqa: E402

BDIR = Path.home() / "fm-jobs/property-sync/billing"
AUDITED = ["recqfxJfdqCXCLOuD", "recUUsUChvL3yQ96g", "recF3zFKbY4wJ4P40", "recxF4R64gbb5Sowj", "recQX1kpeJKqIzvkU", "prop_deforest"]
RENT_GL = ("4010", "4015", "4060")   # base rent less free rent / concessions
LICENCE_GL = ("4511", "4512", "4513")   # parking, roof
STOP = {"the", "llc", "inc", "of", "and", "llp", "lp", "co", "company", "corp", "na", "us", "usa", "pc", "pllc", "group", "management", "partners",
        "new", "financial", "services", "advisors", "capital", "bank", "suite", "tenant", "holding", "holdings", "associates", "america", "north"}


def words(t):
    return [w for w in re.findall(r"[a-z0-9]+", (t or "").lower().replace("&", "").replace("'", "")) if len(w) > 1 and w not in STOP]


def suites(t):
    return set(re.findall(r"\d{3,4}", str(t)))


def month_add(ym, n):
    y, m = map(int, ym.split("-")); i = y * 12 + m - 1 + n
    return f"{i // 12}-{i % 12 + 1:02d}"


def days(ym):
    a = dt.date.fromisoformat(ym + "-01")
    return (dt.date.fromisoformat(month_add(ym, 1) + "-01") - a).days


def expected(t, ym):
    """-> (contract rent, free rent, net, partial?) for a month, prorated by day when a step, start, end or free period falls inside it"""
    n, gross, free = days(ym), 0.0, 0.0
    steps = sorted((s for s in t.get("base_rent") or [] if s.get("from") and s.get("monthly") is not None), key=lambda s: s["from"])
    fr = [x for x in t.get("free_rent") or [] if x.get("from") and x.get("to")]
    kinds = set()
    for d in range(1, n + 1):
        day = f"{ym}-{d:02d}"
        if (t.get("expiration") and day > t["expiration"]) or (t.get("left") and day > t["left"]):
            kinds.add(0); continue
        cur = [s for s in steps if s["from"] <= day]
        r = cur[-1]["monthly"] / n if cur else 0.0
        pct = max([x.get("pct", 100) for x in fr if x["from"] <= day <= x["to"]] or [0]) / 100
        gross += r; free += r * pct; kinds.add((round(r, 4), pct))
    return round(gross, 2), round(free, 2), round(gross - free, 2), len(kinds) > 1


def find_reports(pid):
    root = dropbox_root() / BY_ID[pid]["folder"]
    r = subprocess.run(["find", str(root), "-type", "f", "(", "-iname", "*rentroll*.pdf", "-o", "-iname", "*rent roll*.pdf", "-o", "-iname", "agingsummary*.pdf",
                        "-o", "-iname", "*aging report*.pdf", ")", "-mtime", "-200"], capture_output=True, text=True, timeout=90)
    fs = sorted((Path(x) for x in r.stdout.splitlines()), key=lambda p: -p.stat().st_mtime)
    got = {}
    for kind, rx, fn in (("roll", r"rent ?roll", br.rent_roll), ("aging", r"aging", br.aging)):
        best = None
        for p in [p for p in fs if re.search(rx, p.name, re.I)][:8]:
            try:
                x = fn(p)
            except Exception:  # noqa: BLE001 - unreadable copy: try the next one
                continue
            code = BY_ID[pid]["yardi"]
            if x["as_of"] and x["rows"] and code in br.text(p)[:3000] and (not best or x["as_of"] > best["as_of"]):
                best = x | {"path": str(p.relative_to(dropbox_root()))}
        got[kind] = best
    return got


def match(rows, tenants, unit=True):
    """row index -> tenant index. A manual "yardi" pattern on the lease record wins, then shared words, then suites."""
    out = {}
    for i, r in enumerate(rows):
        best = (0, None)
        for j, t in enumerate(tenants):
            blob = (r.get("unit", "") + " " + r["tenant"]).lower()
            if t.get("yardi"):
                s = 100 if re.search(t["yardi"], blob, re.I) else 0
            else:
                a, b = set(words(r["tenant"] + " " + r.get("unit", ""))), set(words(t["tenant"]))
                s = 3 * len(a & b) + (sum(any(x[:6] == y[:6] for y in b if len(y) > 5) for x in a if len(x) > 5) > 0)
                if unit and s:
                    s += len(suites(r.get("unit")) & suites(" ".join(map(str, t.get("suites") or []))))
            if s > best[0]:
                best = (s, j)
        if best[1] is not None:
            out[i] = best[1]
    return out


def audit(pid, ym):
    name = BY_ID[pid]["name"]
    lf = BDIR / "leases" / f"{pid}.json"
    res = {"property_id": pid, "property": name, "findings": [], "upcoming": [], "receivables": [], "months": [], "questions": [], "reports": {}}
    if not lf.exists():
        res["findings"].append({"kind": "leases", "tenant": "", "text": "No lease record on file, not tested.", "monthly": None}); return res
    T = json.loads(lf.read_text())["tenants"]
    rep = find_reports(pid); roll, ag = rep["roll"], rep["aging"]
    F = lambda kind, t, text, monthly=None, **k: res["findings"].append({"kind": kind, "tenant": t, "text": text, "monthly": monthly, **k})  # noqa: E731
    for k, lab in (("roll", "rent roll"), ("aging", "aged receivables")):
        x = rep[k]; res["reports"][k] = x and {"as_of": x["as_of"], "file": x["path"], "ties": x["ties"]}
        if not x:
            F("report", "", f"No {lab} report found in the last 6 months.")
        else:
            if x["as_of"][:7] < ym:
                F("report", "", f"Latest {lab} is dated {x['as_of']}. Need one for {ym}.")
            if not x["ties"]:
                F("report", "", f"The {lab} dated {x['as_of']} could not be read completely; its lines do not add to its total.")
    if roll:
        rm = roll["as_of"][:7]; mp = match(roll["rows"], T); seen = {}
        for i, r in enumerate(roll["rows"]):
            if i in mp:
                seen.setdefault(mp[i], []).append(r)
            else:
                F("no_lease", r["tenant"], f"On the rent roll at ${r['monthly']:,.2f} a month, but no signed lease was found.", r["monthly"])
        for j, t in enumerate(T):
            g, fr, net, part = expected(t, rm); R = seen.get(j)
            if not R:
                if g > 1 and not t.get("separate_charge"):
                    F("not_on_roll", t["tenant"], f"Lease in force ({t.get('commencement')} to {t.get('expiration')}) but not on the {rm} rent roll. Rent due ${net:,.2f} that month.", net)
                continue
            billed = round(sum(r["monthly"] for r in R), 2)
            if t.get("base_rent") and not t.get("separate_charge"):
                ok = [g, net] + ([s["monthly"] for s in t["base_rent"]] if part else [])
                if min(abs(billed - x) for x in ok) > 1:
                    st = [s for s in t["base_rent"] if s["from"][:7] <= rm]
                    F("rent", t["tenant"], f"Rent roll bills ${billed:,.2f} a month; the lease says ${g:,.2f}" + (f" with ${fr:,.2f} free" if fr else "") + ".",
                      round(net - billed, 2), since=max((s["from"] for s in st), default=None), source=st[-1].get("source") if st else None)
            ends = {r["end"] for r in R}
            if t.get("expiration") and t["expiration"] not in ends and min(abs((dt.date.fromisoformat(e) - dt.date.fromisoformat(t["expiration"])).days) for e in ends) > 3:
                F("term", t["tenant"], f"Yardi lease end {', '.join(sorted(ends))}; signed lease ends {t['expiration']}.")
            sf = sum(r["sf"] for r in R)
            if sf and t.get("sf") and abs(sf - t["sf"]) > 1:
                F("term", t["tenant"], f"Yardi area {sf:,.0f} SF; signed lease {t['sf']:,.0f} SF.")
    # ledger, month by month: catches a step billed late even when today's rent roll is right
    gl = {(r["month"], r["gl_code"]): float(r["a"]) for r in sql(
        f"select month, gl_code, sum(amount) a from actuals_line_items where property_id='{pid}' and year={ym[:4]} and gl_code in {RENT_GL + LICENCE_GL} group by 1,2")}
    for m in range(1, int(ym[5:]) + 1):
        k = f"{ym[:4]}-{m:02d}"
        booked = round(sum(gl.get((m, c), 0) for c in RENT_GL), 2)
        if not any(gl.get((m, c)) for c in RENT_GL):
            continue
        due = round(sum(expected(t, k)[2] for t in T if not t.get("separate_charge")), 2)
        res["months"].append({"month": k, "booked": booked, "lease": due, "diff": round(booked - due, 2)})
    if ag:
        mp = match(ag["rows"], T, unit=False)
        for i, r in enumerate(ag["rows"]):
            late = round(r["d60"] + r["d90"] + r["over90"], 2)
            res["receivables"].append({"tenant": T[mp[i]]["tenant"] if i in mp else r["tenant"], "over30": late, "over90": r["over90"], "owed": r["current"], "prepaid": r["prepaid"],
                                       "open": [o for o in ag["open"] if o["tenant"] == r["tenant"] and o["owed"] > 0]})
    end = (dt.date.fromisoformat(month_add(ym, 1) + "-01") + dt.timedelta(days=75)).isoformat()
    for t in T:
        s = sorted((x for x in t.get("base_rent") or [] if x.get("from") and x.get("monthly") is not None), key=lambda x: x["from"])
        for a, b in zip([None] + s, s):
            if ym + "-32" < b["from"] <= end and not (t.get("expiration") and b["from"] > t["expiration"]):
                res["upcoming"].append({"tenant": t["tenant"], "date": b["from"], "what": f"rent {'$' + format(a['monthly'], ',.2f') + ' → ' if a else 'starts at '}${b['monthly']:,.2f} a month"})
        for x in t.get("free_rent") or []:
            if x.get("to") and ym + "-32" < x["to"] <= end:
                res["upcoming"].append({"tenant": t["tenant"], "date": x["to"], "what": f"free rent ends ({x.get('what', '')})"})
        if t.get("expiration") and ym + "-32" < t["expiration"] <= end:
            res["upcoming"].append({"tenant": t["tenant"], "date": t["expiration"], "what": "lease ends"})
        res["questions"] += [{"tenant": t["tenant"], "q": q} for q in t.get("open") or []]
    res["upcoming"].sort(key=lambda x: x["date"])
    sf = BDIR / "settled.json"
    for s in json.loads(sf.read_text()) if sf.exists() else []:
        if s["property_id"] == pid and (not s.get("through") or s["through"] >= ym):
            for x in res["findings"]:
                if x["tenant"] == s["tenant"] and x["kind"] == s["kind"]:
                    x["settled"] = s["note"]
    return res


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--month"); ap.add_argument("--only")
    a = ap.parse_args()
    ym = a.month or (dt.date.today().replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    ids = [p for p in AUDITED if not a.only or a.only.lower() in BY_ID[p]["name"].lower()]
    with ThreadPoolExecutor(3) as ex:
        out = list(ex.map(lambda p: audit(p, ym), ids))
    (BDIR / "reports").mkdir(parents=True, exist_ok=True)
    f = BDIR / "reports" / f"{ym}.json"
    if not a.only:
        f.write_text(json.dumps({"month": ym, "built": dt.datetime.now().isoformat(timespec="seconds"), "properties": out}, indent=1))
    for r in out:
        print(f"\n## {r['property']}  rent roll {(r['reports'].get('roll') or {}).get('as_of')}  aging {(r['reports'].get('aging') or {}).get('as_of')}")
        for x in r["findings"]:
            print(f"  [{x['kind']}] {x['tenant']}: {x['text']}" + (f"  (gap {x['monthly']:+,.2f}/mo since {x.get('since')})" if x["kind"] == "rent" else "") + (f"  SETTLED: {x['settled']}" if x.get("settled") else ""))
        print("  ledger less lease by month:", " ".join(f"{m['month'][5:]}:{m['diff']:+,.0f}" for m in r["months"]))
        for x in r["receivables"]:
            if x["over30"] > 0:
                print(f"  [late] {x['tenant']}: over 30 days ${x['over30']:,.2f}, over 90 ${x['over90']:,.2f}")
        for x in r["upcoming"]:
            print(f"  [next] {x['date']} {x['tenant']}: {x['what']}")
        for x in r["questions"]:
            print(f"  [ask] {x['tenant']}: {x['q']}")


if __name__ == "__main__":
    main()

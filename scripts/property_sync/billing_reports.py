#!/usr/bin/env python3
"""Readers for the Yardi reports behind the monthly billing audit: rent roll, aged receivables (summary and detail) and Accounting's
deposit tracker. Tenant names and amounts are read at run time; none are stored in this repo."""
import datetime as dt
import re
import subprocess
from pathlib import Path

NUM = r"-?[\d,]+\.\d\d"
ROLL = re.compile(rf"^(p\d{{7}})\s+(.*?)\s+(?:Commercial|Retail|Office|Residential)\s+({NUM})\s+(\d\d/\d\d/\d{{4}})\s+(\d\d/\d\d/\d{{4}})\s+(\d+)\s+(.*)$")


def f(x):
    return float(x.replace(",", ""))


def text(path):
    if str(path).lower().endswith(".pdf"):
        return subprocess.run(["pdftotext", "-layout", str(path), "-"], capture_output=True, text=True, timeout=60).stdout
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True)
    return "\n".join("   ".join("" if c is None else str(c) for c in r) for ws in wb for r in ws.iter_rows(values_only=True))


def rent_roll(path):
    """-> {as_of, rows:[{unit, tenant, sf, start, end, monthly, rec_psf, misc_psf}], total}. Checks the rows against the report's own total."""
    t = text(path)
    m = re.search(r"From Date:\s*(\d\d)/(\d\d)/(\d{4})", t)
    out = {"file": Path(path).name, "as_of": f"{m[3]}-{m[1]}-{m[2]}" if m else None, "rows": [], "total": None}
    lines = t.split("\n")
    for i, l in enumerate(lines):
        mt = re.match(rf"^Total\s+({NUM})\s+({NUM})", l)
        if mt:
            out["total"] = f(mt[2])
        r = ROLL.match(l)
        if not r:
            continue
        head = re.split(r"\s{2,}", r[2].strip())
        unit, name = (head[0], " ".join(head[1:])) if len(head) > 1 else ("", head[0])
        if len(head) == 1:
            q = re.match(r"^(\S*\d\S*,?|[A-Z0-9-]{3,}(?=\s))\s+(.*)$", head[0])
            if q:
                unit, name = q[1], q[2]
        for k in lines[i + 1:i + 7]:   # wrapped unit / name lines: anything indented, no numbers columns
            if re.match(r"^p\d{7}|^Total|^\s*$|^Rent Roll|Page \d", k) or re.search(NUM, k):
                break
            parts = [(x.start(), x.group()) for x in re.finditer(r"\S+(?: \S+)*", k)]
            for pos, w in parts:
                if pos < l.find(name[:6]) - 1 if name else False:
                    unit += " " + w
                else:
                    name += " " + w
        v = re.findall(NUM, r[7])
        out["rows"].append({"unit": unit.strip(), "tenant": re.sub(r"\s+", " ", name).strip(), "sf": f(r[3]), "start": iso(r[4]), "end": iso(r[5]),
                            "monthly": f(v[0]), "annual": f(v[2]), "psf": f(v[3]) if len(v) > 3 else None,
                            "rec_psf": f(v[4]) if len(v) > 4 else None, "misc_psf": f(v[5]) if len(v) > 5 else None})
    s = sum(x["monthly"] for x in out["rows"])
    out["ties"] = out["total"] is not None and abs(s - out["total"]) < 1
    return out


def iso(d):
    return f"{d[6:]}-{d[:2]}-{d[3:5]}"


def aging(path):
    """-> {as_of, rows:[{code, tenant, status, current, d30, d60, d90, over90, prepaid, total}], ties}"""
    t = text(path)
    m = re.search(r"Age As Of:\s*(\d\d/\d\d/\d{4})", t)
    out = {"file": Path(path).name, "as_of": iso(m[1]) if m else None, "rows": [], "open": []}
    lines = t.split("\n")
    detail = "Charge" in t[:900] or "Tran#" in t[:900]
    seven = re.compile(rf"\s({NUM})\s+({NUM})\s+({NUM})\s+({NUM})\s+({NUM})\s+({NUM})\s+({NUM})\s*$")
    keys = ("current", "d30", "d60", "d90", "over90", "prepaid", "total")
    gt = None
    if detail:
        cur = None
        for l in lines:
            h = re.match(r"^\s*(.+?) \((t\d{7})\)\s*$", l)
            if h:
                cur = {"code": h[2], "tenant": h[1].strip(), "status": "", **{k: 0.0 for k in keys}}
                out["rows"].append(cur)
                continue
            v = seven.search(" " + l)
            if v and re.match(r"^p\d{7}\s", l) and cur is not None and re.search(r"\s[CR]-\d+\s", l):
                x = [f(a) for a in v.groups()]
                for k, a in zip(keys, x):
                    cur[k] = round(cur[k] + a, 2)
                c = re.search(r"\s(C-\d+)\s+(\S+)\s+(\d\d/\d\d/\d{4})", l)
                if c and x[0]:
                    out["open"].append({"tenant": cur["tenant"], "charge": c[1], "what": c[2], "date": iso(c[3]), "owed": x[0]})
            elif v and re.match(r"^Grand", l):
                gt = f(v[7])
    else:
        for i, l in enumerate(lines):
            v = seven.search(" " + l)
            c = re.search(r"\s(t\d{7})\s+(.*)$", l)
            if v and c:
                rest = re.sub(rf"(\s+{NUM}){{7}}\s*$", "", c[2])
                st = re.search(r"\s*(Current|Past|Future|Eviction|Notice)\s*$", rest)
                name = rest[:st.start()].strip() if st else rest.strip()
                k = lines[i + 1] if i + 1 < len(lines) else ""
                at = l.find(name[:8])
                if len(k) > at > 0 and k[at:].strip() and not re.search(NUM, k):
                    name += " " + k[at:].strip()
                out["rows"].append({"code": c[1], "tenant": name, "status": st[1] if st else "", **dict(zip(keys, map(f, v.groups())))})
            elif v and l.startswith("Grand Total"):
                gt = f(v[7])
    out["ties"] = gt is not None and abs(sum(r["total"] for r in out["rows"]) - gt) < 1
    return out


def deposits(path):
    """Accounting's deposit tracker ('AR Tracking.xlsx', tab main) -> [{prop, tenant, date, amount, note}]"""
    import openpyxl
    ws = openpyxl.load_workbook(path, data_only=True, read_only=True)["main"]
    out = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        if r[0] and isinstance(r[2], dt.datetime) and isinstance(r[3], (int, float)):
            out.append({"prop": str(r[0]).strip(), "tenant": str(r[1] or "").strip(), "date": r[2].date().isoformat(), "amount": float(r[3]), "note": r[4]})
    return out

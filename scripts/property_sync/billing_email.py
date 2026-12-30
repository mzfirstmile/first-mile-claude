#!/usr/bin/env python3
"""Billing audit email to Morris and Anthony (Morris 2026-12-30).

  python3 billing_email.py [--month YYYY-MM]          # preview -> billing/reports/<month>.html
  python3 billing_email.py [--month YYYY-MM] --send   # sends once per month to BILLING_TO, records it

Built from billing/reports/<month>_review.json, written after every finding of billing_audit.py was checked against the lease:
{"headline": "...", "flags": [{"property","tenant","issue","monthly","since","total","source","action"}],
 "collect": [{"property","tenant","over30","over90","note"}], "upcoming": [{"property","tenant","date","what"}],
 "confirm": [{"property","tenant","question"}], "reports": [{"property","need"}], "clean": ["..."], "scope": "..."}
An unchecked difference belongs in "confirm", never in "flags"."""
import argparse
import datetime as dt
import html
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_monthly as rm  # noqa: E402

BDIR = Path.home() / "fm-jobs/property-sync/billing/reports"
BILLING_TO = ["mz@firstmilecap.com", "aalapatt@firstmilecap.com"]
E = lambda x: html.escape(str(x if x is not None else ""), quote=False)  # noqa: E731
M = lambda v: "" if v is None else (f"${v:,.0f}" if v >= 0 else f"(${-v:,.0f})")  # noqa: E731
D = lambda s: f"{int(s[5:7])}/{int(s[8:10])}/{s[2:4]}" if s and len(str(s)) == 10 else (s or "")  # noqa: E731


def table(cols, rows, right=()):
    th = "".join(f'<th style="background:#1f3a5f;color:#fff;padding:6px 8px;text-align:{"right" if i in right else "left"};font-size:12px">{c}</th>' for i, c in enumerate(cols))
    tr = "".join("<tr>" + "".join(f'<td style="border-bottom:1px solid #dde3ea;padding:6px 8px;font-size:13px;vertical-align:top;text-align:{"right" if i in right else "left"}">{c}</td>'
                                  for i, c in enumerate(r)) + "</tr>" for r in rows)
    return f'<table cellspacing="0" style="border-collapse:collapse;width:100%;margin:6px 0 18px"><tr>{th}</tr>{tr}</table>'


def build(r, month):
    h = [f"<p>{E(r['headline'])}</p>"]
    if r.get("flags"):
        h += ["<h3>Fix in Yardi or bill the tenant</h3>", table(["Property", "Tenant", "What is wrong", "Per month", "To date", "Lease source", "What to do"],
              [[E(x["property"]), f"<b>{E(x['tenant'])}</b>", E(x["issue"]), M(x.get("monthly")), M(x.get("total")), E(x.get("source")), E(x.get("action"))] for x in r["flags"]], (3, 4))]
    if r.get("collect"):
        h += ["<h3>Billed but not collected</h3>", table(["Property", "Tenant", "Over 30 days", "Over 90 days", "Note"],
              [[E(x["property"]), f"<b>{E(x['tenant'])}</b>", M(x["over30"]), M(x["over90"]), E(x.get("note"))] for x in r["collect"]], (2, 3))]
    if r.get("upcoming"):
        h += ["<h3>Changes to set up in the next few months</h3>", table(["Date", "Property", "Tenant", "Change"],
              [[D(x["date"]), E(x["property"]), f"<b>{E(x['tenant'])}</b>", E(x["what"])] for x in sorted(r["upcoming"], key=lambda x: x["date"])])]
    if r.get("confirm"):
        h += ["<h3>Not confirmed yet</h3><p>These could be billing errors or could have an explanation we don't have on file.</p>",
              table(["Property", "Tenant", "Question"], [[E(x["property"]), f"<b>{E(x['tenant'])}</b>", E(x["question"])] for x in r["confirm"]])]
    if r.get("reports"):
        h += ["<h3>Reports needed from Accounting</h3>", table(["Property", "Report"], [[E(x["property"]), E(x["need"])] for x in r["reports"]])]
    if r.get("clean"):
        h += ["<h3>Checked and correct</h3><ul>" + "".join(f"<li>{E(x)}</li>" for x in r["clean"]) + "</ul>"]
    h += [f'<p style="font-size:12px;color:#5b6775">{E(r.get("scope", ""))}</p>', "<p>Reply to this email with corrections or explanations and they will be recorded for next month.</p>"]
    return '<div style="font-family:Arial,sans-serif;color:#1d2733;max-width:980px">' + "".join(h) + "</div>"


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--month"); ap.add_argument("--send", action="store_true"); a = ap.parse_args()
    ym = a.month or (dt.date.today().replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    f = BDIR / f"{ym}_review.json"
    if not f.exists():
        sys.exit(f"{f.name} not written: check each finding of billing_audit.py against the lease first")
    r = json.loads(f.read_text()); title = f"Billing audit: {dt.date.fromisoformat(ym + '-01'):%B %Y}"
    body = build(r, ym); (BDIR / f"{ym}.html").write_text(f"<title>{title}</title>" + body + rm.SIGNATURE)
    if not a.send:
        print("preview", BDIR / f"{ym}.html"); return
    st = rm.load_state(); s = st.setdefault(ym, {})
    if s.get("billing_emailed"):
        sys.exit(f"already sent {s['billing_emailed']}")
    print(rm.send_email(BILLING_TO, title, body + rm.SIGNATURE))
    s["billing_emailed"] = dt.datetime.now().isoformat(timespec="seconds"); rm.save_state(st)


if __name__ == "__main__":
    main()

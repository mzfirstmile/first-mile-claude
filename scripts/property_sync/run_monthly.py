#!/usr/bin/env python3
"""Monthly property sync + partner snapshot — the steps the scheduled Claude task runs.

  python3 run_monthly.py should-run          # prints run | recheck | skip  (+ reason)
  python3 run_monthly.py gl                   # load budgets + closed months (sync_gl --commit),
                                              #   record which properties closed last month
  (Claude then refreshes the snapshots: README "Monthly refresh", finalize.py, push_snapshot.py)
  python3 run_monthly.py pdfs                 # print the 11×17 PDFs (one combined + one per property)
                                              #   + the Debt Snapshot (debt_snapshot.py; also `debt` alone)
  python3 run_monthly.py email [--partners]   # send the combined PDF; Morris only unless --partners
                                              #   AND state.partners_approved is true
  python3 run_monthly.py done [--note "…"]    # mark the month finished, log property_sync_runs

Schedule: the 15th (first pass), then daily from the 20th until the month goes out (recheck — only properties whose prior month
wasn't closed on the 15th are re-synced). If a month still isn't closed, nothing is sent until Morris says so.
State: ~/fm-jobs/property-sync/state.json.
"""
import argparse
import base64
import datetime as dt
import json
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import PROJECT_DIR, PROPERTIES, SUPABASE_URL, anon_key, dropbox_root, lit, sql  # noqa: E402

JOB_DIR = Path.home() / "fm-jobs/property-sync"
STATE = JOB_DIR / "state.json"
PARTNERS = ["mz@firstmilecap.com", "rc@firstmilecap.com", "ty@firstmilecap.com", "src@cacq.com",
            "aalapatt@firstmilecap.com",   # Anthony Alapatt (added 2026-12-21)
            "rz@firstmilecap.com",         # Rasheq Zarif (added 2026-12-21)
            "ek@firstmilecap.com"]         # Ehud (Oody) Kupperman (added 2026-12-21, from January)
MORRIS = ["mz@firstmilecap.com"]
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PORT = 8765
SNAP_DIR_NAME = "0. Overall Property Management/Monthly Property Snapshots"
EXEC_SNAP_PARENT = "0.2 FMC Executive"   # combined PDF goes to <"10. Property …" folder>/Portfolio Monthly Snapshots
SYNCED = [p for p in PROPERTIES if p.get("yardi") and p["id"] != "prop_deforest"]   # Yardi books. Red Bank: Paramount keeps them. Deforest: add once its first full close is filed


def load_state():
    return json.loads(STATE.read_text()) if STATE.exists() else {}


def save_state(s):
    JOB_DIR.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(s, indent=1))


def target_month(today=None):
    today = today or dt.date.today()
    first = today.replace(day=1)
    prev = first - dt.timedelta(days=1)
    return prev.year, prev.month


def tkey(y, m):
    return f"{y}-{m:02d}"


def cmd_should_run(_):
    today = dt.date.today()
    y, m = target_month(today)
    s = load_state().get(tkey(y, m), {})
    if today.day < 15:
        print("skip  before the 15th"); return
    if s.get("status") == "done":
        print("skip  already done for", tkey(y, m)); return
    if (s.get("emailed") or {}).get("to") == "partners":
        print("skip  already sent to the partners for", tkey(y, m)); return
    if today.day < 20:
        if s.get("first_pass"):
            print("skip  first pass done; recheck on the 20th"); return
        print("run   first pass for", tkey(y, m)); return
    # from the 20th: every day until the month goes out (Morris 2026-12-22)
    print("recheck  open:", ",".join(s.get("open", [])) or "none", "(also finishes the month if the 15th was missed)")


def closed_months(pid, year):
    rows = sql(f"SELECT DISTINCT month FROM actuals_line_items WHERE property_id = {lit(pid)} AND year = {year} ORDER BY 1")
    return [r["month"] for r in rows]


def cmd_gl(a):
    y, m = target_month()
    st = load_state()
    s = st.setdefault(tkey(y, m), {})
    props = SYNCED
    if s.get("first_pass") and s.get("open"):
        props = [p for p in SYNCED if p["id"] in s["open"]]
    log = JOB_DIR / f"gl_{tkey(y, m)}_{dt.datetime.now():%d%H%M}.log"
    JOB_DIR.mkdir(parents=True, exist_ok=True)
    for p in props:
        r = subprocess.run([sys.executable, "-u", str(Path(__file__).parent / "sync_gl.py"), "--commit", "--property", p["id"]],
                           capture_output=True, text=True)
        log.open("a").write(r.stdout + r.stderr)
    # balance sheets (newest printed period per property, xlsx or pdf) → balance_sheet_items
    r = subprocess.run([sys.executable, "-u", str(PROJECT_DIR / "scripts/sync_balance_sheets.py"), "--commit"],
                       capture_output=True, text=True)
    log.open("a").write("\n== balance sheets ==\n" + r.stdout + r.stderr)
    bs = {row["property_id"]: row["p"] for row in sql("select property_id, max(period) p from balance_sheet_items group by 1")}
    status = {}
    for p in SYNCED:
        months = closed_months(p["id"], y)
        status[p["name"]] = {"closed_through": max(months) if months else None, "closed": m in months,
                             "balance_sheet": bs.get(p["id"])}
    s["open"] = [p["id"] for p in SYNCED if not status[p["name"]]["closed"]]
    s["status_by_property"] = status
    s["first_pass" if dt.date.today().day < 20 else "recheck"] = dt.datetime.now().isoformat(timespec="seconds")
    save_state(st)
    # distributions paid (Investor Waterfalls ledger) → ongoing underwriting + snapshot inputs
    r = subprocess.run([sys.executable, str(Path(__file__).parent / "uw_distributions.py"), "--commit"], capture_output=True, text=True)
    log.open("a").write("\n== distributions ==\n" + r.stdout + r.stderr)
    try:
        dist = json.loads(r.stdout)
    except ValueError:
        dist = {"error": (r.stderr or r.stdout)[-400:]}
    print(json.dumps({"target": tkey(y, m), "log": str(log), "properties": status, "distributions": dist}, indent=1))


def _server():
    with socket.socket() as so:
        if so.connect_ex(("127.0.0.1", PORT)) == 0:
            return None
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
                            cwd=PROJECT_DIR, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.5)
    return proc


def print_pdf(query, out):
    url = f"http://127.0.0.1:{PORT}/partner-report.html?prop={query}"
    subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
                    "--disable-pdf-tagging",   # tags add ~1 MB to the combined PDF (email limit 2.9 MB)
                    "--virtual-time-budget=60000", f"--print-to-pdf={out}", url],
                   capture_output=True, timeout=240)
    if not out.exists() or out.stat().st_size < 20000:
        raise RuntimeError(f"PDF not produced: {out}")
    try:  # lossless: Chrome writes uncompressed duplicate fonts/objects (~12% smaller, keeps the combined PDF under the email limit)
        import warnings
        from pypdf import PdfWriter
        warnings.filterwarnings("ignore")
        w = PdfWriter(clone_from=str(out))
        for pg in w.pages:
            pg.compress_content_streams(level=9)
        w.compress_identical_objects(remove_identicals=True, remove_orphans=True)
        tmp = out.with_suffix(".tmp.pdf"); w.write(str(tmp))
        if 20000 < tmp.stat().st_size < out.stat().st_size:
            tmp.replace(out)
        else:
            tmp.unlink()
    except Exception as e:  # noqa: BLE001
        print(f"  (compression skipped: {e})")


def layout_check():
    """Checks every printed page of every property (Morris 2026-12-22): each list is a different length."""
    import html as _h
    url = f"http://127.0.0.1:{PORT}/partner-report.html?prop=all"
    r = subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--window-size=1700,1100", "--virtual-time-budget=60000",
                        "--dump-dom", url], capture_output=True, text=True, timeout=240)
    pages = [json.loads(_h.unescape(x)) for x in re.findall(r'data-layout="([^"]*)"', r.stdout)]
    want = 3 * len(PROPERTIES)   # stacking, cash flow, income variance
    if len(pages) < want:
        print(f"LAYOUT CHECK INCOMPLETE: {len(pages)} pages read, at least {want} expected")
    n = 0
    for i, p in enumerate(pages, 1):
        for b in p["problems"]:
            n += 1; print(f"LAYOUT p{i} {p['page']}: {b}")
    print(f"layout check: {len(pages)} pages, {n} problem(s), smallest text {min([p['zoom'] for p in pages] or [0]):.0%}")
    return len(pages) >= want and n == 0


def cmd_pdfs(_):
    # underwriting first, then the PDF (Morris 2026-12-23): stop if any NOI differs from its underwriting file
    if subprocess.run([sys.executable, str(Path(__file__).with_name("uw_check.py")), str(JOB_DIR / "work")]).returncode:
        sys.exit("PDFs not built: update the underwriting first, then make the forecast files match it")
    y, m = target_month()
    label = dt.date(y, m, 1).strftime("%Y-%m")
    out_dir = JOB_DIR / "pdfs" / label
    out_dir.mkdir(parents=True, exist_ok=True)
    srv = _server()
    made = []
    try:
        combined = out_dir / f"First Mile Property Snapshots {label}.pdf"
        print_pdf("all", combined); made.append(combined)
        layout_ok = layout_check()
        for p in PROPERTIES:
            f = out_dir / f"{p['name']} snapshot {label}.pdf"
            try:
                print_pdf(p["id"], f); made.append(f)
            except Exception as e:  # property with no snapshot yet
                print("skip", p["name"], e)
    finally:
        if srv:
            srv.terminate()
    dest = dropbox_root() / "2.1 FMC Property Management" / SNAP_DIR_NAME / label
    try:
        dest.mkdir(parents=True, exist_ok=True)
        for f in made:
            shutil.copy2(f, dest / f.name)
    except Exception as e:
        print("dropbox copy failed:", e)
        dest = None
    try:  # combined PDF also filed for the exec team (Morris 2026-12-21)
        base = dropbox_root() / EXEC_SNAP_PARENT
        rep = sorted(base.glob("10. Property*"))   # "10. Property Reporting & Cash Planning" (matched loosely in case it is renamed)
        exec_dir = (rep[0] if rep else base / "10. Property Reporting & Cash Planning") / "Portfolio Monthly Snapshots"
        exec_dir.mkdir(parents=True, exist_ok=True)
        issued = dt.date(y + (m == 12), m % 12 + 1, 1)   # sent the month after the books month, as the PDF header says
        shutil.copy2(combined, exec_dir / f"First Mile Portfolio Snapshot - {issued:%b %Y}.pdf")
    except Exception as e:
        print("exec folder copy failed:", e)
    debt = cmd_debt(None)   # Debt Snapshot PDF → 10. Property…/Debt Snapshots (Morris 2026-12-22)
    st = load_state(); st.setdefault(tkey(y, m), {})["pdfs"] = [str(f) for f in made]
    st[tkey(y, m)]["debt_pdf"] = debt   # None when the build failed, so an old copy is never emailed
    save_state(st)
    print(json.dumps({"combined": str(combined), "size_mb": round(combined.stat().st_size / 1e6, 2),
                      "files": len(made), "layout_ok": layout_ok, "dropbox": str(dest) if dest else None}, indent=1))


def cmd_debt(_):
    """Build the Debt Snapshot (senior + investor loans) for last month and file it in Dropbox."""
    r = subprocess.run([sys.executable, "-u", str(Path(__file__).parent / "debt_snapshot.py")], capture_output=True, text=True)
    print(r.stdout + r.stderr)
    try:
        return json.loads(r.stdout[r.stdout.index("{"):])["pdf"]
    except Exception:  # noqa: BLE001
        print("debt snapshot failed")
        return None


def send_email(to, subject, html, attachments=(), cc=None):
    body = {"to": to, "subject": subject, "body": html, "bodyType": "HTML", "sentBy": "property-sync"}
    if cc:
        body["cc"] = cc
    if attachments:
        body["attachments"] = [{"name": Path(f).name, "contentType": "application/pdf",
                                "contentBytes": base64.b64encode(Path(f).read_bytes()).decode()} for f in attachments]
    payload = json.dumps(body)
    r = subprocess.run(["curl", "-sS", "-X", "POST", f"{SUPABASE_URL}/functions/v1/send-email",
                        "-H", f"Authorization: Bearer {anon_key()}", "-H", "Content-Type: application/json",
                        "--data-binary", "@-"], input=payload, capture_output=True, text=True, timeout=120)
    if r.returncode or '"error"' in r.stdout:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout


SIGNATURE = ('<p>Thank you,<br>First Mile AI Assistant</p><p>362 Fifth Avenue, 9th Floor<br>New York, NY 10001<br>'
             '(201) 549-9232 (text enabled)<br><a href="https://firstmilecap.com">FirstMileCap.com</a></p>'
             '<img src="https://admin.firstmilecap.com/assets/First_Mile_Capital_Logo_RGB.png" alt="First Mile Capital" style="width:200px;margin-top:8px;">')


def cmd_email(a):
    y, m = target_month()
    st = load_state(); s = st.get(tkey(y, m), {})
    pdfs = [Path(f) for f in s.get("pdfs", []) if Path(f).exists()]
    if not pdfs:
        sys.exit("run `pdfs` first")
    combined = pdfs[0]
    debt = Path(s["debt_pdf"]) if s.get("debt_pdf") and Path(s["debt_pdf"]).exists() else None   # goes out with the snapshots (Morris 2026-12-22)
    if not debt:
        print("WARNING: no Debt Snapshot for this month — run `debt` / `pdfs`; emailing without it")
    # --approved = Morris approved THIS send in chat; it does not set the standing flag
    partners = a.partners and (st.get("partners_approved") or a.approved)
    if a.partners and not partners:
        print("partners_approved is not set — sending to Morris only")
    month = dt.date(y, m, 1).strftime("%B %Y")
    # Never send on an unclosed month without asking Morris first (2026-12-22). preflight emails him the question;
    # --ignore-open only after he answers "go ahead".
    still_open = [p["name"] for p in SYNCED if m not in closed_months(p["id"], y)]
    if still_open and not a.ignore_open:
        print(f"NOT SENT: {month} books are not closed for {', '.join(still_open)}. Ask Morris first (`preflight` emails him); "
              "use --ignore-open only if he says to go ahead.")
        sys.exit(2)
    # Lease and assumption questions are asked before anything goes out, every month (Morris 2026-12-22)
    hold = question_holds(s)
    if hold:
        print("NOT SENT: " + hold + " See README, 'Ask Morris before emailing'.")
        sys.exit(2)
    if not s.get("billing_emailed"):   # runs with the snapshots every month (Morris 2026-12-30)
        print("WARNING: the billing audit for this month has not been emailed (billing_audit.py, then billing_email.py --send)")
    intro = (f"<p>Attached {'are the monthly property snapshot and the debt snapshot' if debt else 'is the monthly property snapshot'} for {month}.</p>"
             "<p><b>Page 1, portfolio summary:</b></p><ul>"
             "<li>Projected IRR and equity multiple for each property, next to the original underwriting at closing</li>"
             "<li>Current- and next-year NOI, and next-year cash after debt service and capital</li>"
             "<li>Next year's planned distributions: gross, less First Mile's asset management fee, net to investors, "
             "with gross and net return on equity</li></ul>"
             "<p>Each property then has two 11×17 pages: the stacking plan with current base rents, year-end occupancy, "
             "cash and reserves; and the annual cash flow with prior years' distributions, the 5-year NOI forecast and "
             "the capital plan with paid / unpaid status.</p>")
    if debt:
        intro += ("<p><b>Debt snapshot (separate PDF):</b> every senior mortgage and investor loan, with balances, rates, maturities, "
                  "coverage and key terms. Yen loans show the yen due and today's US dollar equivalent.</p>")
    elif not partners:
        intro += "<p><b>The debt snapshot is missing this month</b> because the PDF did not build.</p>"
    if not partners:
        intro = ("<p><b>Review copy — this went to Morris only.</b> Reply to approve sending it to the partners.</p>" + intro)
    intro += f'<p>The same view is on the portal: <a href="https://admin.firstmilecap.com/#financials">Property Financials</a>.</p>'
    files = [combined] + ([debt] if debt else [])
    for f in files:   # send-email adds large files one request at a time; each one still has to fit in a request
        if f.stat().st_size > 2.9e6:
            raise SystemExit(f"{f.name} is {f.stat().st_size/1e6:.1f} MB — too large for one Graph request; send per property")
    out = send_email(PARTNERS if partners else MORRIS, f"Monthly property snapshots — {month}", intro + SIGNATURE, files)
    s["emailed"] = {"at": dt.datetime.now().isoformat(timespec="seconds"), "to": "partners" if partners else "morris"}
    save_state(st)
    print(out)


def near_expiry(months=12):
    """Leased suites whose lease ends within `months`: each needs a renewal answer from Morris, or a stated reason it is settled."""
    end = (dt.date.today() + dt.timedelta(days=int(months * 30.5))).isoformat()
    names = {p["id"]: p["name"] for p in PROPERTIES}
    out = []
    for r in sql("select distinct on (property_id) property_id, data from property_snapshots where kind='stacking' order by property_id, as_of desc"):
        for b in r["data"].get("buildings") or []:
            for fl in b.get("floors") or []:
                for u in fl.get("suites") or []:
                    x = str(u.get("lease_exp") or "")
                    if u.get("status") != "vacant" and x and x[:10] <= end:
                        out.append({"property": names.get(r["property_id"], r["property_id"]), "suite": str(u.get("suite")),
                                    "tenant": u.get("tenant"), "sf": u.get("sf"), "exp": x[:10], "note": u.get("exp_note") or u.get("rent_note")})
    return sorted(out, key=lambda x: x["exp"])


def question_holds(s):
    q = s.get("questions") or {}
    if not q.get("reviewed_at"):
        return "the lease / assumption review has not been done this month (`questions`)."
    n = [str(x["n"]) for x in q.get("items", []) if not x.get("answer")]
    if n:
        return f"{len(n)} question(s) to Morris still unanswered (no. {', '.join(n)})."
    return ""


def cmd_questions(a):
    """Lists near-term expirations; records, emails and closes the questions Morris must answer before the email."""
    y, m = target_month()
    st = load_state(); s = st.setdefault(tkey(y, m), {}); q = s.setdefault("questions", {"items": []})
    if a.add:
        prop, text, assumed = (a.add.split("|") + ["", ""])[:3]
        if not text.strip():
            sys.exit('use --add "Property|question|what the forecast assumes now"')
        q["items"].append({"n": len(q["items"]) + 1, "property": prop.strip(), "q": text.strip(), "assumed": assumed.strip()})
    if a.answer:
        n, text = a.answer
        it = next((x for x in q["items"] if x["n"] == int(n)), None)
        if not it or not text.strip():
            sys.exit("no such question, or empty answer")
        it.update(answer=text.strip(), answered_at=dt.datetime.now().isoformat(timespec="seconds"))
    if a.reviewed:   # says which near-term expirations are settled and why
        q["reviewed_at"] = dt.datetime.now().isoformat(timespec="seconds"); q["review_note"] = a.reviewed
    openq = [x for x in q["items"] if not x.get("answer")]
    if a.send and openq:
        last = q.get("asked_at")
        new = any(not x.get("asked") for x in openq)
        if new or not last or dt.datetime.now() - dt.datetime.fromisoformat(last) >= dt.timedelta(days=5, hours=-2):
            import html as _h
            rows = "".join(f"<tr><td>{x['n']}</td><td>{_h.escape(x['property'])}</td><td>{_h.escape(x['q'])}</td><td>{_h.escape(x['assumed'])}</td></tr>" for x in openq)
            send_email(MORRIS, f"Property audit — lease questions before the {dt.date(y, m, 1):%B %Y} snapshots",
                       "<p>Before I send this month's snapshots, please answer these. Reply with the number and the answer. Nothing goes out until they are answered.</p>"
                       '<table border="1" cellpadding="4" style="border-collapse:collapse;font-size:12px"><tr><th>#</th><th>Property</th><th>Question</th><th>What the forecast assumes now</th></tr>'
                       + rows + "</table>" + SIGNATURE)
            for x in openq: x["asked"] = True
            q["asked_at"] = dt.datetime.now().isoformat(timespec="seconds"); print("emailed Morris", len(openq), "question(s)")
        else:
            print(f"already asked on {last[:10]}; no new email")
    save_state(st)
    print("Leases ending within 12 months:")
    for x in near_expiry():
        print(f"  {x['exp']}  {x['property']} {x['suite']} {x['tenant']} {x['sf']} SF  {x['note'] or ''}")
    print(json.dumps(q, indent=1)); print("HOLD: " + question_holds(s) if question_holds(s) else "CLEAR to email")
    sys.exit(2 if question_holds(s) else 0)


def cmd_done(a):
    y, m = target_month()
    st = load_state(); s = st.setdefault(tkey(y, m), {})
    s["status"] = "done"; save_state(st)
    summary = json.dumps({k: s.get(k) for k in ("status_by_property", "emailed", "pdfs")} | {"note": a.note})
    sql(f"INSERT INTO property_sync_runs (target_month, pass, status, summary) VALUES "
        f"({lit(tkey(y, m))}, {lit('recheck' if s.get('recheck') else 'first')}, 'done', {lit(summary)}::jsonb)")
    print("logged", tkey(y, m))


def preflight_gaps(y, m):
    """Inputs the snapshot needs for month (y, m). Returns [(property, what's missing, where to put it)]."""
    gaps = []
    names = {p["id"]: p["name"] for p in PROPERTIES}
    acts = {r["property_id"]: r["m"] for r in sql(f"select property_id, max(month) m from actuals_line_items where year={y} group by 1")}
    bud = {(r["property_id"], r["year"]) for r in sql(f"select distinct property_id, year from budget_line_items where year in ({y},{y + 1})")}
    bs = {r["property_id"]: r["p"] for r in sql("select property_id, max(period) p from balance_sheet_items group by 1")}
    dist = {r["property_id"]: r["p"] for r in sql(
        "select v.property_id, max(l.period) p from iw_vehicles v join iw_ledger l on l.vehicle_id=v.id "
        "where v.kind='equity_jv' and v.status='active' and v.property_id is not null and l.status='actual' "
        "and l.entry_type in ('distribution','amf_paid','return_of_capital') group by 1")}
    active_jv = {r["property_id"] for r in sql(
        "select distinct property_id from iw_vehicles where kind='equity_jv' and status='active' and property_id is not null")}
    fc = {r["property_id"]: r for r in sql(
        "select distinct on (property_id) property_id, as_of, data->'uw_original' uw from property_snapshots "
        "where kind='forecast' order by property_id, as_of desc")}
    want = f"{y}-{m:02d}"
    for p in SYNCED:
        pid, n = p["id"], p["name"]
        if (acts.get(pid) or 0) < m:
            last = acts.get(pid)
            gaps.append((n, f"{dt.date(y, m, 1):%B} books not found (actuals through {dt.date(y, last, 1):%B} only)" if last else f"no {y} actuals",
                         "Yardi Budget Comparison (xlsx or pdf) for the month in the property's Accounting folder"))
        if (bs.get(pid) or "") < want:
            gaps.append((n, f"{dt.date(y, m, 1):%B} balance sheet not found (latest {bs.get(pid) or 'none'})",
                         "Yardi Balance Sheet for the month in the property folder"))
        for yr in (y, y + 1):
            if (pid, yr) not in bud:
                gaps.append((n, f"no approved {yr} budget loaded", f"Budgets/{yr} Budgets/<property> in 0. Overall Property Management"))
    for pid in active_jv:
        if (dist.get(pid) or "") < want:
            gaps.append((names.get(pid, pid), f"no distribution / AMF recorded for {dt.date(y, m, 1):%B} (last {dist.get(pid) or 'none'})",
                         "AppFolio distribution batch for the month (or tell me nothing was paid)"))
    for p in PROPERTIES:
        r = fc.get(p["id"])
        if r and not r.get("uw") and p["id"] not in ("recxF4R64gbb5Sowj", "rec5piW2SopCp4Z1b"):   # 575, 41 Flatbush: asset management only, no acquisition UW
            gaps.append((p["name"], "no closing underwriting on file to compare against", "the at-closing UW model in the property's UW folder"))
    return gaps


def cmd_preflight(a):
    y, m = target_month()
    gaps = preflight_gaps(y, m)
    st = load_state(); s = st.setdefault(tkey(y, m), {})
    now, old = dt.datetime.now(), s.get("preflight") or {}
    asked = old.get("asked", [])          # gaps Morris has already been emailed about this month
    asked_at = old.get("asked_at")
    s["preflight"] = {"at": now.isoformat(timespec="seconds"), "gaps": gaps, "asked": asked, "asked_at": asked_at}
    # the job runs daily from the 20th: email only for something new, then a reminder every 5 days
    due = not asked_at or now - dt.datetime.fromisoformat(asked_at) >= dt.timedelta(days=5, hours=-2)
    new = [g for g in gaps if list(g[:2]) not in asked]
    if gaps and not a.no_email and not a.ignore and not new and not due:
        print(f"already asked Morris on {asked_at[:10]}; no new email")
    elif gaps and not a.no_email and not a.ignore:
        rows = "".join(f"<tr><td>{n}</td><td>{w}</td><td>{h}</td></tr>" for n, w, h in gaps)
        html = (f"<p>Before I build the {dt.date(y, m, 1):%B %Y} property snapshots, these inputs are missing. "
                "Reply here once they're in Dropbox (or tell me to go ahead without them, or that a property paid nothing) "
                "and I'll build and send the snapshots.</p>"
                '<table border="1" cellpadding="4" style="border-collapse:collapse;font-size:12px">'
                f"<tr><th>Property</th><th>Missing</th><th>Where it should come from</th></tr>{rows}</table>")
        send_email(MORRIS, f"Property audit — missing inputs for the {dt.date(y, m, 1):%B %Y} snapshots", html + SIGNATURE)
        s["preflight"].update(emailed=True, asked=[list(g[:2]) for g in gaps], asked_at=now.isoformat(timespec="seconds"))
    save_state(st)
    print(json.dumps({"target": tkey(y, m), "gaps": gaps}, indent=1))
    sys.exit(2 if gaps and not a.ignore else 0)


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("should-run")
    sub.add_parser("gl")
    sub.add_parser("pdfs")
    sub.add_parser("debt")
    pf = sub.add_parser("preflight"); pf.add_argument("--no-email", action="store_true"); pf.add_argument("--ignore", action="store_true")
    e = sub.add_parser("email"); e.add_argument("--partners", action="store_true"); e.add_argument("--approved", action="store_true"); e.add_argument("--ignore-open", action="store_true")
    qu = sub.add_parser("questions"); qu.add_argument("--add"); qu.add_argument("--answer", nargs=2, metavar=("N", "TEXT")); qu.add_argument("--reviewed"); qu.add_argument("--send", action="store_true")
    d = sub.add_parser("done"); d.add_argument("--note", default="")
    a = ap.parse_args()
    {"should-run": cmd_should_run, "gl": cmd_gl, "preflight": cmd_preflight, "pdfs": cmd_pdfs, "debt": cmd_debt, "questions": cmd_questions, "email": cmd_email, "done": cmd_done}[a.cmd](a)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Monthly property sync + partner snapshot — the steps the scheduled Claude task runs.

  python3 run_monthly.py should-run          # prints run | recheck | skip  (+ reason)
  python3 run_monthly.py gl                   # load budgets + closed months (sync_gl --commit),
                                              #   record which properties closed last month
  (Claude then refreshes the snapshots: README "Monthly refresh", finalize.py, push_snapshot.py)
  python3 run_monthly.py pdfs                 # print the 11×17 PDFs (one combined + one per property)
  python3 run_monthly.py email [--partners]   # send the combined PDF; Morris only unless --partners
                                              #   AND state.partners_approved is true
  python3 run_monthly.py done [--note "…"]    # mark the month finished, log property_sync_runs

Schedule: the 15th (first pass) and the 20th (recheck — only properties whose prior month
wasn't closed on the 15th are re-synced; the PDF goes out once, after the last pass that ran).
State: ~/fm-jobs/property-sync/state.json.
"""
import argparse
import base64
import datetime as dt
import json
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
            "aalapatt@firstmilecap.com"]   # Anthony Alapatt (added 2026-12-21)
MORRIS = ["mz@firstmilecap.com"]
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PORT = 8765
SNAP_DIR_NAME = "0. Overall Property Management/Monthly Property Snapshots"
SYNCED = [p for p in PROPERTIES if p.get("yardi") and p["id"] != "recRBRiverCentr01"]   # Yardi books (Red Bank = Paramount COA)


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
    if today.day < 20:
        if s.get("first_pass"):
            print("skip  first pass done; recheck on the 20th"); return
        print("run   first pass for", tkey(y, m)); return
    if s.get("recheck"):
        print("skip  recheck already ran"); return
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
    print(json.dumps({"target": tkey(y, m), "log": str(log), "properties": status}, indent=1))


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
                    "--virtual-time-budget=60000", f"--print-to-pdf={out}", url],
                   capture_output=True, timeout=240)
    if not out.exists() or out.stat().st_size < 20000:
        raise RuntimeError(f"PDF not produced: {out}")


def cmd_pdfs(_):
    y, m = target_month()
    label = dt.date(y, m, 1).strftime("%Y-%m")
    out_dir = JOB_DIR / "pdfs" / label
    out_dir.mkdir(parents=True, exist_ok=True)
    srv = _server()
    made = []
    try:
        combined = out_dir / f"First Mile Property Snapshots {label}.pdf"
        print_pdf("all", combined); made.append(combined)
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
    st = load_state(); st.setdefault(tkey(y, m), {})["pdfs"] = [str(f) for f in made]; save_state(st)
    print(json.dumps({"combined": str(combined), "size_mb": round(combined.stat().st_size / 1e6, 2),
                      "files": len(made), "dropbox": str(dest) if dest else None}, indent=1))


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
    partners = a.partners and st.get("partners_approved")
    if a.partners and not partners:
        print("partners_approved is not set — sending to Morris only")
    month = dt.date(y, m, 1).strftime("%B %Y")
    status = s.get("status_by_property", {})
    rows = "".join(f"<tr><td>{n}</td><td>{'closed' if v['closed'] else 'not closed yet'}</td>"
                   f"<td>{dt.date(y, v['closed_through'], 1).strftime('%b') if v['closed_through'] else '—'}</td></tr>"
                   for n, v in status.items())
    intro = (f"<p>Attached is the monthly property snapshot for {month}: one 11×17 landscape spread per property "
             "(stacking plan with current base rents, year-end occupancy, cash and reserves; annual cash flow with "
             "prior years' distributions, the 5-year NOI forecast and the capital plan).</p>")
    if not partners:
        intro = ("<p><b>Review copy — this went to Morris only.</b> Reply to approve sending it to the partners.</p>" + intro)
    if rows:
        intro += f'<table border="1" cellpadding="4" style="border-collapse:collapse;font-size:12px"><tr><th>Property</th><th>{dt.date(y, m, 1):%B} books</th><th>Actuals through</th></tr>{rows}</table>'
    intro += f'<p>The same view is on the portal: <a href="https://admin.firstmilecap.com/#financials">Property Financials</a>.</p>'
    total = sum(f.stat().st_size for f in [combined])
    if total > 2.9e6:
        raise SystemExit(f"combined PDF is {total/1e6:.1f} MB — too large for one Graph request; send per property")
    out = send_email(PARTNERS if partners else MORRIS, f"Monthly property snapshots — {month}", intro + SIGNATURE, [combined])
    s["emailed"] = {"at": dt.datetime.now().isoformat(timespec="seconds"), "to": "partners" if partners else "morris"}
    save_state(st)
    print(out)


def cmd_done(a):
    y, m = target_month()
    st = load_state(); s = st.setdefault(tkey(y, m), {})
    s["status"] = "done"; save_state(st)
    summary = json.dumps({k: s.get(k) for k in ("status_by_property", "emailed", "pdfs")} | {"note": a.note})
    sql(f"INSERT INTO property_sync_runs (target_month, pass, status, summary) VALUES "
        f"({lit(tkey(y, m))}, {lit('recheck' if s.get('recheck') else 'first')}, 'done', {lit(summary)}::jsonb)")
    print("logged", tkey(y, m))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("should-run")
    sub.add_parser("gl")
    sub.add_parser("pdfs")
    e = sub.add_parser("email"); e.add_argument("--partners", action="store_true")
    d = sub.add_parser("done"); d.add_argument("--note", default="")
    a = ap.parse_args()
    {"should-run": cmd_should_run, "gl": cmd_gl, "pdfs": cmd_pdfs, "email": cmd_email, "done": cmd_done}[a.cmd](a)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Email loop for the monthly property snapshots / audit.

Replies from Morris or Anthony to a "Monthly property snapshots" or "Property audit"
email are tagged ai_category='snapshot_feedback' by the auto-reply edge function (which
sends a short acknowledgement). The scheduled Claude task `property-snapshot-feedback`
works them from here:

  python3 feedback.py pending              # JSON list of unhandled replies (+ thread history)
  python3 feedback.py reply ID FILE.html   # threaded reply from aiassistant@ (signature added)
  python3 feedback.py done ID [--note ..]  # mark handled
State: ~/fm-jobs/property-sync/feedback_state.json
"""
import argparse
import datetime as dt
import json
import sys
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import SUPABASE_URL, anon_key, lit, sql  # noqa: E402

STATE = Path.home() / "fm-jobs/property-sync/feedback_state.json"


def load():
    return json.loads(STATE.read_text()) if STATE.exists() else {"handled": {}}


def save(s):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(s, indent=1))


def pending():
    st = load()
    rows = sql("select id, conversation_id, from_address, subject, received_at, body_text from emails "
               "where ai_category='snapshot_feedback' and received_at > now() - interval '30 days' "
               "order by received_at")
    out = []
    for r in rows:
        if str(r["id"]) in st["handled"]:
            continue
        thread = []
        if r.get("conversation_id"):
            thread = sql("select from_address, received_at, left(body_text, 4000) body from emails "
                         f"where conversation_id={lit(r['conversation_id'])} and id<>{lit(r['id'])} "
                         "order by received_at")
        r["thread"] = thread
        out.append(r)
    print(json.dumps(out, indent=1, default=str))


def reply(eid, html_file):
    html = Path(html_file).read_text()
    k = anon_key()
    res = requests.post(f"{SUPABASE_URL}/functions/v1/auto-reply",
                        headers={"Authorization": f"Bearer {k}", "apikey": k, "Content-Type": "application/json"},
                        json={"action": "thread_reply", "emailId": eid, "html": html}, timeout=120)
    print(res.status_code, res.text[:300])
    if res.status_code != 200:
        sys.exit(1)


def done(eid, note):
    st = load()
    st["handled"][str(eid)] = {"at": dt.datetime.now().isoformat(timespec="seconds"), "note": note}
    save(st)
    print("marked", eid)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("pending")
    r = sub.add_parser("reply"); r.add_argument("id"); r.add_argument("file")
    d = sub.add_parser("done"); d.add_argument("id"); d.add_argument("--note", default="")
    a = ap.parse_args()
    if a.cmd == "pending":
        pending()
    elif a.cmd == "reply":
        reply(a.id, a.file)
    else:
        done(a.id, a.note)

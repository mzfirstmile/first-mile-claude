#!/usr/bin/env python3
"""Validate a snapshot JSON and upsert it into property_snapshots.

  python3 push_snapshot.py FILE.json [--dry-run]

FILE.json = {"property_id", "kind": stacking|forecast|cash, "as_of": "YYYY-MM-DD",
             "period_label", "source_file", "data": {...}, "notes"}
Shapes of `data` are documented in README.md; this checks the essentials so a
bad extraction fails loudly instead of rendering an empty page.
"""
import datetime as dt
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BY_ID, dropbox_root, rest  # noqa: E402


def need(cond, msg):
    if not cond:
        raise SystemExit(f"invalid snapshot: {msg}")


def check_stacking(d):
    need(isinstance(d.get("buildings"), list) and d["buildings"], "stacking.buildings[] required")
    for b in d["buildings"]:
        need(isinstance(b.get("floors"), list) and b["floors"], f"building {b.get('name')} has no floors")
        for fl in b["floors"]:
            need("floor" in fl and isinstance(fl.get("suites"), list), "floor needs floor + suites[]")
            for s in fl["suites"]:
                need(isinstance(s.get("sf"), (int, float)) and s["sf"] > 0, f"suite {s} needs sf > 0")
                need(s.get("status") in ("leased", "vacant", "signed", "expiring"), f"suite status {s.get('status')}")
    tot = sum(s["sf"] for b in d["buildings"] for f in b["floors"] for s in f["suites"])
    if d.get("total_rsf"):
        need(abs(tot - d["total_rsf"]) <= max(50, 0.03 * d["total_rsf"]),
             f"suite SF {tot:,.0f} ≠ total_rsf {d['total_rsf']:,.0f}")


def check_forecast(d):
    yrs = d.get("years")
    need(isinstance(yrs, list) and len(yrs) >= 3, "forecast.years[] (≥3) required")
    for y in yrs:
        need(isinstance(y.get("year"), int) and isinstance(y.get("noi"), (int, float)), f"year row {y}")
        need(y.get("basis") in ("actual", "actual+budget", "budget", "cash flow forecast", "uw", "estimate", "in-place leases"), f"year basis {y.get('basis')}")


def check_cash(d):
    need(isinstance(d.get("lines"), list) and d["lines"], "cash.lines[] required")
    for l in d["lines"]:
        need("label" in l and isinstance(l.get("amount"), (int, float)), f"cash line {l}")


CHECKS = {"stacking": check_stacking, "forecast": check_forecast, "cash": check_cash}


def main():
    p = Path(sys.argv[1]); dry = "--dry-run" in sys.argv
    snap = json.loads(p.read_text())
    need(snap.get("property_id") in BY_ID, f"unknown property_id {snap.get('property_id')}")
    need(snap.get("kind") in CHECKS, "kind must be stacking|forecast|cash")
    dt.date.fromisoformat(snap["as_of"])
    CHECKS[snap["kind"]](snap["data"])
    src = snap.get("source_file")
    if src and not snap.get("source_modified"):
        f = dropbox_root() / src
        if f.exists():
            snap["source_modified"] = dt.datetime.fromtimestamp(f.stat().st_mtime, dt.timezone.utc).isoformat()
    row = {k: snap.get(k) for k in ("property_id", "kind", "as_of", "period_label", "source_file",
                                     "source_modified", "data", "notes")}
    row["synced_by"] = os.environ.get("SYNC_BY", "monthly-sync")
    if dry:
        print("ok (dry run)", snap["property_id"], snap["kind"], snap["as_of"]); return
    rest("POST", "property_snapshots?on_conflict=property_id,kind,as_of", [row],
         prefer="resolution=merge-duplicates,return=minimal")
    print("saved", snap["property_id"], snap["kind"], snap["as_of"])


if __name__ == "__main__":
    main()

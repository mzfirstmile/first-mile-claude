"""Shared config for the monthly property sync (Dropbox → Supabase).

Properties, where their files live, Supabase access, and small helpers.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parents[2]
CONFIG_JS = PROJECT_DIR / "config.js"
SUPABASE_URL = "https://qrtleqasnhbnruodlgpt.supabase.co"

DROPBOX_CANDIDATES = [
    Path.home() / "Library" / "CloudStorage" / "Dropbox-FirstMileProp",
    Path.home() / "First Mile Prop Dropbox",
    Path.home() / "Library" / "CloudStorage" / "First Mile Prop Dropbox",
]


def dropbox_root() -> Path:
    for p in DROPBOX_CANDIDATES:
        if (p / "2.1 FMC Property Management").exists():
            return p
    raise SystemExit("Dropbox root not found (looked for '2.1 FMC Property Management')")


# property_id → folder (relative to Dropbox root) + Yardi code + sources.
# `budget_dir` = per-property folder under 0. Overall Property Management/Budgets/<year> Budgets
PROPERTIES = [
    {"id": "recqfxJfdqCXCLOuD", "name": "61 S Paramus", "yardi": "p0000005",
     "folder": "2.1 FMC Property Management/61 S Paramus", "budget_dir": "61"},
    {"id": "recQX1kpeJKqIzvkU", "name": "Paramus Plaza", "yardi": "p0000003",
     "folder": "2.1 FMC Property Management/Paramus Plaza", "budget_dir": "545 - Paramus Plaza"},
    {"id": "recUUsUChvL3yQ96g", "name": "340 Mount Kemble", "yardi": "p0000004",
     "folder": "2.1 FMC Property Management/340 Mt Kemble Morristown", "budget_dir": "340"},
    {"id": "recF3zFKbY4wJ4P40", "name": "1700 East Putnam", "yardi": "p0000007",
     "folder": "2.1 FMC Property Management/1700 East Putnam, Greenwich", "budget_dir": "1700"},
    {"id": "recxF4R64gbb5Sowj", "name": "575 Broadway", "yardi": "p0000006",
     "folder": "2.1 FMC Property Management/575 Broadway", "budget_dir": "575"},
    # 41 Flatbush: First Mile is asset manager only; JLL keeps the books (no Yardi sync) – refresh by hand
    {"id": "rec5piW2SopCp4Z1b", "name": "41 Flatbush", "yardi": None,
     "folder": "2.1 FMC Property Management/41 Flatbush", "budget_dir": None},
    {"id": "recRBRiverCentr01", "name": "Red Bank - River Center", "yardi": None,  # books kept by Paramount
     "folder": "2.1 FMC Property Management/Red Bank - 1 River Centre", "budget_dir": None},
    {"id": "prop_deforest", "name": "1 & 25 Deforest Ave", "yardi": "p0000008",
     "folder": "2.1 FMC Property Management/1 & 25 Deforest Ave Summit, NJ", "budget_dir": None},
    {"id": "prop_132_40_metropolitan", "name": "132-40 Metropolitan Ave", "yardi": None,
     "folder": "2.2 Passive Investments/132-40 Metropolitan Ave", "budget_dir": None},
    {"id": "prop_60_18_metropolitan", "name": "60-18 Metropolitan Ave", "yardi": None,
     "folder": "2.2 Passive Investments/60-18 Metropolitan Ave", "budget_dir": None},
]
BY_ID = {p["id"]: p for p in PROPERTIES}


def find_property(q: str) -> dict:
    ql = q.lower()
    for p in PROPERTIES:
        if ql in (p["id"].lower(), p["name"].lower(), (p["yardi"] or "").lower()) or ql in p["name"].lower():
            return p
    raise SystemExit(f"Unknown property: {q}")


def anon_key() -> str:
    env = os.environ.get("SUPABASE_KEY")
    if env:
        return env
    for cand in (CONFIG_JS, Path.home() / "fm-jobs" / "supabase_anon_key"):
        if cand.exists():
            txt = cand.read_text()
            m = re.search(r"SUPABASE_KEY\s*=\s*['\"]([^'\"]+)", txt)
            if m:
                return m.group(1)
            if txt.strip().startswith("eyJ"):
                return txt.strip()
    raise SystemExit("Supabase anon key not found (config.js or ~/fm-jobs/supabase_anon_key)")


def _curl(args: list[str], body: str | None = None) -> str:
    """Use curl (macOS system python's LibreSSL can be flaky)."""
    cmd = ["curl", "-sS", "--max-time", "120"] + args
    r = subprocess.run(cmd, input=body, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"curl failed: {r.stderr.strip()}")
    return r.stdout


def sql(query: str):
    """Run SQL via the exec_sql RPC. One SELECT returns rows; DML returns {success}."""
    k = anon_key()
    out = _curl(["-X", "POST", f"{SUPABASE_URL}/rest/v1/rpc/exec_sql",
                 "-H", f"apikey: {k}", "-H", f"Authorization: Bearer {k}",
                 "-H", "Content-Type: application/json", "--data-binary", "@-"],
                json.dumps({"query": query}))
    try:
        res = json.loads(out)
    except json.JSONDecodeError:
        raise RuntimeError(f"exec_sql bad response: {out[:300]}")
    if isinstance(res, dict) and (res.get("error") or res.get("code")):
        raise RuntimeError(f"exec_sql error: {res}")
    return res


def rest(method: str, path: str, body=None, prefer: str | None = None):
    k = anon_key()
    args = ["-X", method, f"{SUPABASE_URL}/rest/v1/{path}",
            "-H", f"apikey: {k}", "-H", f"Authorization: Bearer {k}",
            "-H", "Content-Type: application/json", "-w", "\n%{http_code}"]
    if prefer:
        args += ["-H", f"Prefer: {prefer}"]
    data = None
    if body is not None:
        args += ["--data-binary", "@-"]
        data = json.dumps(body, default=str)
    out = _curl(args, data)
    txt, _, code = out.rpartition("\n")
    if not code.startswith("2"):
        raise RuntimeError(f"REST {method} {path} → {code}: {txt[:400]}")
    return json.loads(txt) if txt.strip() else None


def lit(v) -> str:
    """SQL literal."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(round(v, 2)) if isinstance(v, float) else str(v)
    return "'" + str(v).replace("'", "''") + "'"


def materialize(path: Path, timeout: float = 90) -> Path:
    """Reading a byte forces Dropbox File Provider to download an online-only file."""
    deadline = time.time() + timeout
    while True:
        try:
            with open(path, "rb") as f:
                f.read(16)
            size1 = path.stat().st_size
            time.sleep(0.3)
            if path.stat().st_size == size1 and size1 > 0:
                return path
        except OSError:
            pass
        if time.time() > deadline:
            return path
        time.sleep(1)

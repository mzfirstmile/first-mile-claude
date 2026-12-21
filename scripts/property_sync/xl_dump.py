#!/usr/bin/env python3
"""Print a workbook as text so the monthly Claude run can read hand-built files.

  python3 xl_dump.py FILE                  # list sheets
  python3 xl_dump.py FILE "Sheet" [rows] [cols]
Cells are values (cached formula results); merged/blank cells are skipped.
"""
import datetime as dt
import sys
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import materialize  # noqa: E402


def fmt(v):
    if isinstance(v, float):
        return f"{v:.4f}".rstrip("0").rstrip(".") if abs(v) < 10 else f"{v:,.2f}"
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    return str(v).replace("\n", " / ")


def main():
    p = Path(sys.argv[1]); materialize(p)
    wb = openpyxl.load_workbook(p, read_only=True, data_only=True)
    if len(sys.argv) == 2:
        for ws in wb.worksheets:
            print(f"{ws.title!r}  rows={ws.max_row} cols={ws.max_column}")
        return
    ws = wb[sys.argv[2]]
    maxr = int(sys.argv[3]) if len(sys.argv) > 3 else 200
    maxc = int(sys.argv[4]) if len(sys.argv) > 4 else 40
    for i, row in enumerate(ws.iter_rows(max_row=maxr, max_col=maxc, values_only=True), 1):
        cells = [f"{openpyxl.utils.get_column_letter(j)}={fmt(v)}" for j, v in enumerate(row, 1)
                 if v is not None and str(v).strip() != ""]
        if cells:
            print(f"{i}: " + " | ".join(cells))


if __name__ == "__main__":
    main()

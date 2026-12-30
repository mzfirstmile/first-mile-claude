"""Edit an .xlsx at the package level so charts, images, data tables and printer settings survive (openpyxl drops them).

patch(src, dst, {sheet: {cell: value | "=formula"}}) sets cells and keeps their style.
put_sheet(src, dst, name, after, rows, widths, freeze) adds or replaces a whole sheet; rows = {row: {col: (value, style)}},
styles are the names in STYLES. Recalculate in Excel afterwards (values are written without cached results).
"""
import datetime as dt
import html
import re
import zipfile

from openpyxl.utils import column_index_from_string, get_column_letter as cl

STYLES = ("title", "sub", "head", "txt", "inp", "inpc", "num", "bold", "int", "mon", "day", "tot", "lnk")
serial = lambda d: (dt.date(d.year, d.month, d.day) - dt.date(1899, 12, 30)).days


def _parts(z):
    wb, rel = z.read("xl/workbook.xml").decode(), z.read("xl/_rels/workbook.xml.rels").decode()
    tgt = {re.search(r'Id="([^"]*)"', m)[1]: re.search(r'Target="([^"]*)"', m)[1] for m in re.findall(r"<Relationship [^>]*>", rel)}
    out = {}
    for m in re.findall(r"<sheet [^>]*>", wb):
        t = tgt[re.search(r'r:id="([^"]*)"', m)[1]]
        out[html.unescape(re.search(r'name="([^"]*)"', m)[1])] = t.lstrip("/") if t.startswith("/") else "xl/" + t
    return wb, rel, out


def _cell(a, at, v):
    if v is None:
        return f'<c r="{a}"{at}/>'
    if isinstance(v, (dt.date, dt.datetime)):
        v = serial(v)
    if isinstance(v, str) and v.startswith("="):
        return f'<c r="{a}"{at}><f>{html.escape(v[1:], quote=False)}</f></c>'
    if isinstance(v, str):
        return f'<c r="{a}"{at} t="inlineStr"><is><t xml:space="preserve">{html.escape(v, quote=False)}</t></is></c>'
    return f'<c r="{a}"{at}><v>{v}</v></c>'


def _write(z, dst, repl):
    """Copy the package with replaced / added parts, without the calculation chain, set to calculate on open."""
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as o:
        for i in z.infolist():
            if i.filename == "xl/calcChain.xml":
                continue
            b = repl.pop(i.filename, None)
            b = z.read(i.filename) if b is None else b.encode() if isinstance(b, str) else b
            if i.filename == "[Content_Types].xml":
                b = re.sub(rb"<Override [^>]*calcChain[^>]*/>", b"", b)
            if i.filename == "xl/_rels/workbook.xml.rels":
                b = re.sub(rb"<Relationship [^>]*calcChain[^>]*/>", b"", b)
            if i.filename == "xl/workbook.xml":      # keep the workbook's own calculation mode
                b = re.sub(rb"<calcPr([^>]*?)/>", lambda m: b"<calcPr" + re.sub(rb'\s*fullCalcOnLoad="\d"', b"", m[1]) + b' fullCalcOnLoad="1"/>', b)
            o.writestr(i, b)
        for n, b in repl.items():
            o.writestr(n, b)


def patch(src, dst, changes):
    z = zipfile.ZipFile(src)
    _, _, parts = _parts(z)
    repl = {}
    for sh, cells in changes.items():
        x = z.read(parts[sh]).decode()
        masters = set()
        byrow = {}
        for a, v in cells.items():
            byrow.setdefault(int(re.search(r"\d+", a)[0]), {})[a] = v
        for rn, row in byrow.items():
            rm = re.search(rf'(<row r="{rn}"[^>]*?)>(.*?)</row>', x, re.S)
            if rm is None:
                raise RuntimeError(f"{sh}: row {rn} not in the file")

            def sub(m):
                a = m[1]
                if a not in row:
                    return m[0]
                q = re.search(r'<f[^>]*t="shared"[^>]*si="(\d+)"', m[3] or "")
                if q and 'ref="' in re.search(r"<f[^>]*>", m[3])[0]:
                    masters.add(q[1])
                return _cell(a, re.sub(r'\s+(t|cm|vm)="[^"]*"', "", m[2]), row.pop(a))
            body = re.sub(r'<c r="([A-Z]+\d+)"([^>]*?)(?:/>|>(.*?)</c>)', sub, rm[2], flags=re.S)
            if row:
                raise RuntimeError(f"{sh}: cells not in the file: {sorted(row)[:4]}")
            x = x[:rm.start()] + rm[1] + ">" + body + "</row>" + x[rm.end():]
        for q in masters:      # a shared formula's master went away: nothing may still depend on it
            if re.search(rf'<f[^>]*t="shared"[^>]*si="{q}"', x):
                raise RuntimeError(f"{sh}: shared formula {q} would be orphaned")
        repl[parts[sh]] = x
    _write(z, dst, repl)


def _styles(s):
    def add(tag, items):
        nonlocal s
        m = re.search(rf"<{tag}\b[^>]*>", s)
        if m is None:      # no custom number formats yet
            s = re.sub(r"(<styleSheet[^>]*>)", rf'\1<{tag} count="0"></{tag}>', s, count=1)
            m = re.search(rf"<{tag}\b[^>]*>", s)
        n = int(re.search(r'count="(\d+)"', m[0])[1])
        s = s.replace(m[0], re.sub(r'count="\d+"', f'count="{n + len(items)}"', m[0]), 1).replace(f"</{tag}>", "".join(items) + f"</{tag}>", 1)
        return n
    fo = lambda x, c="000000", b=0, i=0: f'<font>{"<b/>" if b else ""}{"<i/>" if i else ""}<sz val="{x}"/><color rgb="FF{c}"/><name val="Calibri"/><family val="2"/></font>'
    f = add("fonts", [fo(14, "12355B", 1), fo(9, "6B7280", 0, 1), fo(10, "FFFFFF", 1), fo(10), fo(10, "0000FF"), fo(10, "000000", 1), fo(10, "008000")])
    p = add("fills", ['<fill><patternFill patternType="solid"><fgColor rgb="FF12355B"/><bgColor indexed="64"/></patternFill></fill>'])
    b = add("borders", ['<border><left/><right/><top style="thin"><color rgb="FF7F8C9A"/></top><bottom/><diagonal/></border>'])
    nf = max([int(q) for q in re.findall(r'numFmtId="(\d+)" formatCode', s)] + [200]) + 1
    add("numFmts", [f'<numFmt numFmtId="{nf}" formatCode="#,##0_);\\(#,##0\\);&quot;–&quot;_)"/>', f'<numFmt numFmtId="{nf + 1}" formatCode="mmm\\ yyyy"/>'])
    ctr = '<alignment horizontal="center" vertical="center" wrapText="1"/>'
    spec = {"title": (0, 0, 0, 0, ""), "sub": (1, 0, 0, 0, ""), "head": (2, p, 0, 0, ctr), "txt": (3, 0, 0, 0, ""), "inp": (4, 0, 0, nf, ""), "inpc": (4, 0, 0, 0, ctr),
            "num": (3, 0, 0, nf, ""), "bold": (5, 0, 0, nf, ""), "int": (3, 0, 0, 1, ctr), "mon": (4, 0, 0, nf + 1, ctr), "day": (4, 0, 0, 14, ctr),
            "tot": (5, 0, b, nf, ""), "lnk": (6, 0, 0, nf, "")}
    base = add("cellXfs", [f'<xf numFmtId="{n}" fontId="{f + fi}" fillId="{fl}" borderId="{bd}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"'
                           + (f' applyAlignment="1">{al}</xf>' if al else "/>") for fi, fl, bd, n, al in (spec[k] for k in STYLES)])
    return s, {k: base + i for i, k in enumerate(STYLES)}


def put_sheet(src, dst, name, after, rows, widths, freeze):
    z = zipfile.ZipFile(src)
    wb, rel, parts = _parts(z)
    sty, st = _styles(z.read("xl/styles.xml").decode())
    o = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><tabColor rgb="FF1F6FB2"/>'
         '<pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0">'
         f'<pane ySplit="{freeze}" topLeftCell="A{freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="14"/><cols>']
    o += [f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths, 1)] + ["</cols><sheetData>"]
    for r in sorted(rows):
        tall = any(s == "head" for _, s in rows[r].values())
        o.append(f'<row r="{r}"' + (' ht="44" customHeight="1"' if tall else "") + ">" + "".join(_cell(f"{cl(c)}{r}", f' s="{st[s]}"', v) for c, (v, s) in sorted(rows[r].items())) + "</row>")
    o.append('</sheetData><pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup orientation="landscape" fitToHeight="0"/></worksheet>')
    repl = {"xl/styles.xml": sty}
    if name in parts:
        repl[parts[name]] = "".join(o)
    else:
        els = re.findall(r"<sheet [^>]*>", wb)
        pos = [html.unescape(re.search(r'name="([^"]*)"', e)[1]) for e in els].index(after) + 1
        sid = max(int(re.search(r'sheetId="(\d+)"', e)[1]) for e in els) + 1
        part, rid = "fmdist", "rIdFMdist"
        while f"xl/worksheets/{part}.xml" in z.namelist() or f'"{rid}"' in rel:      # the file already has an added sheet
            part, rid = part + "x", rid + "x"
        wb = wb.replace(els[pos - 1], els[pos - 1] + f'<sheet name="{name}" sheetId="{sid}" r:id="{rid}"/>', 1)
        bump = lambda m: f'{m[1]}"{int(m[2]) + (int(m[2]) >= pos)}"'      # sheet positions used by names and views
        wb = re.sub(r'(localSheetId=)"(\d+)"', bump, wb)
        wb = re.sub(r'((?:activeTab|firstSheet)=)"(\d+)"', bump, wb)
        repl["xl/workbook.xml"] = wb
        repl["xl/_rels/workbook.xml.rels"] = rel.replace("</Relationships>", f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/{part}.xml"/></Relationships>')
        repl["[Content_Types].xml"] = z.read("[Content_Types].xml").decode().replace("</Types>", f'<Override PartName="/xl/worksheets/{part}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')
        repl[f"xl/worksheets/{part}.xml"] = "".join(o)
    _write(z, dst, repl)


def columns(a, b):
    return [cl(i) for i in range(column_index_from_string(a), column_index_from_string(b) + 1)]

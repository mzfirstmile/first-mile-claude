#!/usr/bin/env python3
"""Monthly AppFolio IM distribution-batch sync for the Investor Waterfalls module.

Run by the Claude scheduled task "AppFolio distribution batches" (desktop app) on the 1st, once the
prior month's distributions have all posted (Morris 2026-12-23; it used to run on the 23rd):
  1. `should-run`      → exit 0 if today is the first weekday on/after the 1st (or later in the
                          month while this month hasn't synced yet), else exit 3.
  2. Claude opens app.appfolioim.com/1mprop/reporting/distribution_batches in the browser pane and
     clicks "Download as CSV" (or rebuilds the CSV from the page table).
     If AppFolio asks to sign in / for an OTP → `login-needed` (emails Morris instructions, once a day).
  3. `import <csv>`    → saves the CSV to Dropbox, loads new batches into iw_appfolio_batches,
                          adds missing ledger rows for vehicles linked to an AppFolio investment,
                          stamps paid dates, updates the ongoing underwriting files and snapshot inputs
                          (property_sync/uw_distributions.py), and emails Morris a summary.

No secrets here: the Supabase anon (publishable) key is read from ~/fm-jobs/supabase_anon_key.
Investor names/amounts only ever live in the database, the Dropbox file and the email.
"""
import csv, datetime as dt, html, json, os, re, shutil, subprocess, sys, urllib.request, urllib.error

SUPABASE_URL = 'https://qrtleqasnhbnruodlgpt.supabase.co'
KEY_FILE = os.path.expanduser('~/fm-jobs/supabase_anon_key')
STATE_FILE = os.path.expanduser('~/fm-jobs/appfolio/state.json')
DROPBOX_DIR = os.path.expanduser('~/Library/CloudStorage/Dropbox-FirstMileProp/0.2 FMC Executive/4. Accounting/Distribution reports Appfolio')
NOTIFY_TO = 'mz@firstmilecap.com'
PORTAL = 'https://admin.firstmilecap.com/#investorwaterfalls'
APPFOLIO_URL = 'https://app.appfolioim.com/1mprop/reporting/distribution_batches'
INV_DIST = ('distribution', 'return_of_capital', 'capital_event')
SIGNATURE = ('<p>Thank you,<br>First Mile AI Assistant</p><p>362 Fifth Avenue, 9th Floor<br>New York, NY 10001<br>'
             '(201) 549-9232 (text enabled)<br><a href="https://firstmilecap.com">FirstMileCap.com</a></p>'
             '<img src="https://admin.firstmilecap.com/assets/First_Mile_Capital_Logo_RGB.png" alt="First Mile Capital" style="width:200px;margin-top:8px;">')


# ── plumbing ──────────────────────────────────────────────
def _key():
    return open(KEY_FILE).read().strip()

def _post(path, body):
    req = urllib.request.Request(SUPABASE_URL + path, data=json.dumps(body).encode(),
                                 headers={'apikey': _key(), 'Authorization': 'Bearer ' + _key(), 'Content-Type': 'application/json'})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=90).read().decode() or 'null')
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'{path}: HTTP {e.code} {e.read().decode()[:300]}')

def sql(q):
    r = _post('/rest/v1/rpc/exec_sql', {'query': q})
    if isinstance(r, dict) and r.get('error'):
        raise RuntimeError(f'SQL error: {r}')
    return r

def lit(v):
    if v is None:
        return 'null'
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"

def send_email(subject, body_html):
    return _post('/functions/v1/send-email', {'to': NOTIFY_TO, 'subject': subject, 'body': body_html + SIGNATURE,
                                              'sentBy': 'appfolio-batches-sync'})

def state():
    try:
        return json.load(open(STATE_FILE))
    except Exception:
        return {}

def save_state(s):
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    json.dump(s, open(STATE_FILE, 'w'), indent=1)


# ── schedule gate ─────────────────────────────────────────
def first_weekday_of_month(d):
    x = d.replace(day=1)
    while x.weekday() >= 5:
        x += dt.timedelta(days=1)
    return x

def should_run(today=None):
    today = today or dt.date.today()
    if today < first_weekday_of_month(today):
        return False
    return state().get('last_success_month') != today.strftime('%Y-%m')


# ── CSV parsing ───────────────────────────────────────────
MON = {m: i for i, m in enumerate(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], 1)}

def _date(s):
    m = re.match(r'^\s*(\d{1,2})/(\d{1,2})/(\d{2,4})\s*$', s or '')
    if not m:
        return None
    y = int(m.group(3)); y = 2000 + y if y < 100 else y
    return f'{y}-{int(m.group(1)):02d}-{int(m.group(2)):02d}'

def _period(s, fallback):
    m = re.match(r'^\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{4})\s*$', s or '')
    if m and m.group(1).lower() in MON:
        return f'{m.group(2)}-{MON[m.group(1).lower()]:02d}-01'
    return fallback[:7] + '-01'

def parse_csv(path):
    rows = list(csv.DictReader(open(path, newline='', encoding='utf-8-sig')))
    out = []
    for r in rows:
        r = {k.strip().lower(): (v or '').strip() for k, v in r.items() if k}
        d = _date(r.get('date'))
        amt = re.sub(r'[$,\s]', '', r.get('amount', ''))
        if amt.startswith('(') and amt.endswith(')'):
            amt = '-' + amt[1:-1]
        if not d or not r.get('investment') or not amt:
            continue
        out.append({'batch_date': d, 'effective_date': _date(r.get('effective date')), 'investment': r['investment'],
                    'period': _period(r.get('period'), d), 'description': r.get('description', ''),
                    'source_type': r.get('source') or None,
                    'dist_types': ', '.join(x.strip() for x in re.split(r'[\r\n]+', r.get('type', '')) if x.strip()) or None,
                    'amount': float(amt)})
    if not out:
        raise RuntimeError(f'No batch rows parsed from {path} — is it the Distribution Batches export?')
    return out


# ── underwriting ──────────────────────────────────────────
def update_underwriting():
    """Carry the ledger's distributions into the ongoing underwriting files and the snapshot inputs.
    Returns (email html, short status). Never raises: the import itself is already done."""
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'property_sync', 'uw_distributions.py')
    try:
        r = subprocess.run([sys.executable, script, '--commit'], capture_output=True, text=True, timeout=400)
        d = json.loads(r.stdout)
    except Exception as e:
        return f'<p><b style="color:#b91c1c">Underwriting files not updated:</b> {html.escape(str(e)[:300])}. The monthly snapshot job tries again on the 15th.</p>', 'failed'
    cell = lambda c: f'<td style="padding:4px 10px;border-bottom:1px solid #eee">{c}</td>'
    rows = []
    for u in d['underwriting']:
        if 'error' in u:
            rows.append(cell(html.escape(u['property'])) + f'<td colspan=4 style="padding:4px 10px;color:#b91c1c">Not updated: {html.escape(u["error"])}</td>')
            continue
        gap = u['ahead']
        rows.append(cell(html.escape(u['property'])) + cell(f"{u['year']}: ${u['paid_for_returns']:,.0f}")
                    + cell('–' if not gap else f"${abs(gap):,.0f} {'more' if gap > 0 else 'less'} than underwritten to date")
                    + cell(f"{u['irr_before']:.2%} → {u['irr']:.2%}" if u['updated'] else f"{u['irr']:.2%} (no change)") + cell(f"{u['emx']:.2f}x"))
    err = [m for m in d['snapshot_inputs'] if m.startswith('ERROR')]
    body = ('<p><b>Ongoing underwriting</b> (Actual Distributions tab; the monthly snapshot PDFs pick this up)</p>'
            '<table style="border-collapse:collapse;font-size:13px"><tr><th align=left>Property</th><th align=left>Paid, 100% of JV</th><th align=left>Against underwriting</th>'
            '<th align=left>IRR</th><th align=left>Multiple</th></tr>' + ''.join(f'<tr>{r}</tr>' for r in rows) + '</table>'
            + ''.join(f'<p style="color:#b91c1c">{html.escape(m)}</p>' for m in err))
    return body, 'failed' if err or any('error' in u for u in d['underwriting']) else 'ok'


# ── import ────────────────────────────────────────────────
def do_import(path, test=False):
    """test=True: parse + compare only — no Dropbox copy, no DB writes, no email, no state change."""
    batches = parse_csv(path)
    today = dt.date.today()

    # 1. Dropbox copy
    os.makedirs(DROPBOX_DIR, exist_ok=True)
    dest = os.path.join(DROPBOX_DIR, f'Distribution_Batches_{today:%m_%d_%Y}.csv')
    if not test and os.path.abspath(path) != os.path.abspath(dest):
        shutil.copyfile(path, dest)

    # 2. new batches only
    existing = {(r['batch_date'], r['investment'], r['description'] or '', round(float(r['amount']), 2))
                for r in (sql("select batch_date::text, investment, description, amount from iw_appfolio_batches") or [])}
    ignored = {r['investment'] for r in (sql("select distinct investment from iw_appfolio_batches where ignored") or [])}
    new = []
    seen = set()
    for b in batches:
        k = (b['batch_date'], b['investment'], b['description'] or '', round(b['amount'], 2))
        if k in existing or k in seen:
            continue
        seen.add(k); new.append(b)
    if new and not test:
        vals = ','.join('(' + ','.join(lit(x) for x in (b['batch_date'], b['effective_date'], b['investment'], b['period'], b['description'],
                                                        b['source_type'], b['dist_types'], b['amount'], b['investment'] in ignored,
                                                        os.path.basename(dest), 'appfolio-batches-sync')) + ')' for b in new)
        sql('insert into iw_appfolio_batches(batch_date,effective_date,investment,period,description,source_type,dist_types,amount,ignored,import_file,imported_by) '
            f'values {vals} on conflict do nothing')

    # 3. ledger: vehicles linked to an AppFolio investment
    vehicles = sql("select id, slug, name, equity, amf_pct, appfolio_names, coalesce(agreement_terms->>'amf_via_appfolio','true') amf_via_af from iw_vehicles") or []
    investors = {r['name'].lower(): r['id'] for r in (sql('select id, name from iw_investors') or [])}
    by_name = {}
    for v in vehicles:
        for n in v.get('appfolio_names') or []:
            by_name[n.lower()] = v
    groups = {}
    unlinked = {}
    for b in new:
        if b['investment'] in ignored:
            continue
        v = by_name.get(b['investment'].lower())
        if not v:
            unlinked.setdefault(b['investment'], []).append(b)
            continue
        groups.setdefault((v['id'], b['period'], b['investment']), {'v': v, 'batches': []})['batches'].append(b)

    actions = []
    for (vid, period, inv), g in sorted(groups.items(), key=lambda x: (x[0][1], x[1]['v']['name'])):
        v = g['v']; bs = g['batches']; total = round(sum(b['amount'] for b in bs), 2)
        inv_id = investors.get(inv.lower())
        led = sql(f"select entry_type, amount, paid_date from iw_ledger where vehicle_id={lit(vid)} and period={lit(period)} and status='actual' "
                  f"and entry_type in ('distribution','return_of_capital','capital_event','amf_paid')"
                  + (f" and investor_id={lit(inv_id)}" if inv_id else '')) or []
        paid = min(b['batch_date'] for b in bs)
        if led:
            dist = sum(float(r['amount']) for r in led if r['entry_type'] in INV_DIST)
            amf = sum(float(r['amount']) for r in led if r['entry_type'] == 'amf_paid')
            ok = abs(total - (dist + amf)) <= max(1, total * 0.0005) or (amf and abs(total - dist) <= max(1, total * 0.0005))
            types = "'distribution','return_of_capital','capital_event'" + (",'amf_paid'" if v['amf_via_af'] != 'false' else '')
            if not test:
                sql(f"update iw_ledger set paid_date={lit(paid)} where vehicle_id={lit(vid)} and period={lit(period)} and status='actual' and paid_date is null and entry_type in ({types})")
            actions.append((v['name'], period, total, 'already in ledger — ' + ('ties out' if ok else f'DIFFERENT (ledger {dist + amf:,.2f})'), not ok))
            continue
        # no ledger rows yet → split into FM's AMF (expected monthly per the agreement) + investor distribution
        amf_exp = round(float(v['equity'] or 0) * float(v['amf_pct'] or 0) / 12, 2)
        has_fee = any('fee' in (b['dist_types'] or '').lower() for b in bs)
        amf_part = amf_exp if (has_fee and v['amf_via_af'] != 'false' and 0 < amf_exp < total) else 0
        is_cap = any(re.search(r'\bsale\b|refi|refinanc|capital event|recapitali', b['description'] or '', re.I) for b in bs)
        rows = []
        note = '; '.join(f"AppFolio batch {b['batch_date']}: {b['description']}" + (f" ({b['dist_types']})" if b['dist_types'] else '') for b in bs)
        if amf_part:
            rows.append(('amf_paid', amf_part, None))
        rows.append(('capital_event' if is_cap else 'distribution', round(total - amf_part, 2), inv_id))
        vals = ','.join('(' + ','.join(lit(x) for x in (vid, iid, period, paid, et, amt, 'USD', amt, 'actual', 'appfolio', note, 'appfolio-batches-sync')) + ')'
                        for et, amt, iid in rows)
        if not test:
            sql('insert into iw_ledger(vehicle_id,investor_id,period,paid_date,entry_type,amount,currency,usd_amount,status,source,note,created_by) values ' + vals)
        desc = ' + '.join(f"{et.replace('_', ' ')} {amt:,.2f}" for et, amt, _ in rows)
        actions.append((v['name'], period, total, 'added to ledger: ' + desc, False))

    if test:
        print(json.dumps({'TEST': True, 'parsed': len(batches), 'new': len(new), 'actions': actions, 'unlinked': list(unlinked)}, indent=1, default=str)); return
    s = state(); s['last_success_month'] = today.strftime('%Y-%m'); s['last_success_at'] = dt.datetime.now().isoformat(timespec='seconds')
    s['last_file'] = dest; save_state(s)

    # 4. underwriting files + snapshot inputs, then the summary email
    uw_html, uw_status = update_underwriting()
    flags = [a for a in actions if a[4]]
    tr = lambda cells: '<tr>' + ''.join(f'<td style="padding:4px 10px;border-bottom:1px solid #eee">{c}</td>' for c in cells) + '</tr>'
    body = [f'<p>Monthly AppFolio sync ran on {today:%b %d, %Y}. The Distribution Batches report is saved in Dropbox '
            f'(<i>0.2 FMC Executive / 4. Accounting / Distribution reports Appfolio / {html.escape(os.path.basename(dest))}</i>).</p>',
            f'<p><b>{len(new)}</b> new batch{"es" if len(new) != 1 else ""} (of {len(batches)} in the report). '
            + (f'<b style="color:#b91c1c">{len(flags)} need a look.</b>' if flags else 'Everything ties out.') + '</p>']
    if actions:
        body.append('<table style="border-collapse:collapse;font-size:13px"><tr><th align=left>Vehicle</th><th align=left>Month</th><th align=right>AppFolio</th><th align=left>Ledger</th></tr>'
                    + ''.join(tr([html.escape(a[0]), a[1][:7], f'${a[2]:,.2f}', ('<b style="color:#b91c1c">' if a[4] else '') + html.escape(a[3]) + ('</b>' if a[4] else '')]) for a in actions) + '</table>')
    if unlinked:
        body.append('<p><b>AppFolio investments not linked to a vehicle</b> (link or hide them on the AppFolio check tab):</p><ul>'
                    + ''.join(f'<li>{html.escape(k)} — {len(v)} batch{"es" if len(v) != 1 else ""}, ${sum(b["amount"] for b in v):,.2f}</li>' for k, v in unlinked.items()) + '</ul>')
    if not new:
        body.append('<p>No new batches since the last sync — if a distribution went out last month, check that it was posted in AppFolio.</p>')
    body.append(uw_html)
    body.append(f'<p><a href="{PORTAL}">Open Investor Waterfalls → AppFolio check</a></p>')
    send_email(f'[AppFolio] Distribution batches synced — {len(new)} new' + (f', {len(flags)} to review' if flags else ''), ''.join(body))
    print(json.dumps({'parsed': len(batches), 'new': len(new), 'actions': len(actions), 'flags': len(flags), 'unlinked': list(unlinked), 'underwriting': uw_status, 'saved': dest}))


def login_needed(reason='sign-in'):
    s = state(); today = dt.date.today().isoformat()
    if s.get('login_email_sent') == today:
        print('login email already sent today'); return
    body = (f'<p>Morris — the monthly AppFolio sync couldn\'t get into AppFolio ({html.escape(reason)}). '
            'AppFolio only remembers this computer for 30 days, so it needs you to sign in again with the one-time code.</p>'
            '<p><b>On your Mac (takes ~1 minute):</b></p><ol>'
            '<li>Open the <b>Claude</b> desktop app → <b>Code</b> → sidebar <b>Scheduled</b> → <b>AppFolio distribution batches</b>, and open its latest run.</li>'
            '<li>In that session\'s <b>Browser</b> pane (right side), go to '
            f'<a href="{APPFOLIO_URL}">{APPFOLIO_URL}</a>.</li>'
            '<li>Sign in with your AppFolio email and password, enter the code AppFolio texts/emails you, and tick <b>Remember this device</b>.</li>'
            '<li>Back on the scheduled task, click <b>Run now</b>. (Or just leave it — it retries automatically every morning until the 6th.)</li></ol>'
            '<p>Only you can type the password and code — the assistant never stores or enters them.</p>')
    send_email('[AppFolio] Sign-in needed for the monthly distribution sync', body)
    s['login_email_sent'] = today; save_state(s)
    print('login email sent')


def failed(msg):
    send_email('[AppFolio] Monthly distribution sync failed',
               f'<p>The monthly AppFolio sync hit an error:</p><pre style="white-space:pre-wrap">{html.escape(msg)}</pre>'
               '<p>It retries automatically every morning through the 6th. You can also upload the CSV yourself on '
               f'<a href="{PORTAL}">Investor Waterfalls → AppFolio check</a>.</p>')
    print('failure email sent')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'should-run':
        ok = should_run(); print('run' if ok else 'skip'); sys.exit(0 if ok else 3)
    elif cmd == 'import' and len(sys.argv) > 2:
        do_import(sys.argv[2], test='--test' in sys.argv)
    elif cmd == 'failed':
        failed(' '.join(sys.argv[2:]) or 'unknown error')
    elif cmd == 'login-needed':
        login_needed(' '.join(sys.argv[2:]) or 'sign-in')
    elif cmd == 'parse' and len(sys.argv) > 2:
        print(json.dumps(parse_csv(sys.argv[2]), indent=1))
    else:
        print(__doc__); sys.exit(2)

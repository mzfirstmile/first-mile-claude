/* ============================================================
   Investor Waterfalls Module — investor-waterfalls.js
   External IIFE module (same pattern as violation-tracker.js)
   Loaded via <script src="investor-waterfalls.js"> in index.html
   Called via window.investorWaterfallsInit() from switchView()

   Tracks every vehicle First Mile pays investors from — equity JVs
   with pref/promote waterfalls, preferred-equity funds (USD + JPY)
   and investor loans — plus the investors in each and every
   distribution, AMF, Ring split, interest and principal payment.

   Data (Supabase): iw_vehicles · iw_investors · iw_positions · iw_ledger
   Seed: scripts/seed_investor_waterfalls.py (Monthly Distro Checklist,
   FMC Loan Tracking, Pref Fund II / IV statements, Red Bank statement).
   Access: Executive + Accounting teams (app_users.access_investor_waterfalls) + admins.
   ============================================================ */
(function () {
  'use strict';

  const VIEW = 'investorwaterfalls';
  let _inited = false;
  let _tab = 'overview';           // overview | vehicles | investors | due | appfolio
  let _V = [], _I = [], _P = [], _L = [], _A = [];   // _A = AppFolio distribution batches
  let _cur = null;                 // vehicle open in detail
  let _sub = 'summary';            // summary | waterfall | investors | ledger | agreement
  let _exit = {};                  // vehicle id -> {proceeds, date}
  let _ledgerFilter = 'all';
  let _openInvestor = null;
  const _openProps = new Set();    // expanded property rows in the monthly checklist

  const KIND = {
    equity_jv: { label: 'Equity JV', color: '#0ea5e9' },
    pref_equity: { label: 'Pref fund', color: '#8b5cf6' },
    loan: { label: 'Investor loan', color: '#f59e0b' },
    fund_model: { label: 'Fund model', color: '#64748b' },
  };
  const STATUS = {
    active: { label: 'Active', color: '#059669' },
    suspended: { label: 'Suspended', color: '#dc2626' },
    realized: { label: 'Realized', color: '#64748b' },
    prospective: { label: 'Prospective', color: '#94a3b8' },
  };
  const TYPES = {
    contribution: { label: 'Capital contribution', short: 'Contribution', inv: false, sign: -1 },
    distribution: { label: 'Investor distribution', short: 'Distribution', inv: true, sign: 1 },
    return_of_capital: { label: 'Return of capital', short: 'Return of capital', inv: true, sign: 1 },
    interest_paid: { label: 'Interest / pref paid', short: 'Interest', inv: true, sign: 1 },
    principal_paydown: { label: 'Principal repaid', short: 'Principal', inv: true, sign: 1 },
    capital_event: { label: 'Capital event (sale / refi)', short: 'Capital event', inv: true, sign: 1 },
    amf_paid: { label: 'Asset management fee paid to FM', short: 'AMF', inv: false, sign: 0 },
    third_party_paid: { label: 'Third-party fee split (Ring)', short: 'Ring split', inv: false, sign: 0 },
  };
  const INV_TYPES = ['distribution', 'return_of_capital', 'interest_paid', 'principal_paydown', 'capital_event'];

  // ── helpers ──────────────────────────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => new Date().toISOString().slice(0, 10);
  const ym = (d) => String(d || '').slice(0, 7);
  const toDate = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00Z');
  const days = (a, b) => (toDate(b) - toDate(a)) / 86400000;
  const addDay = (d) => new Date(toDate(d).getTime() + 86400000).toISOString().slice(0, 10);
  const addMonths = (ymStr, n) => { const [y, m] = ymStr.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const monthLabel = (ymStr) => { const [y, m] = ymStr.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) + " '" + String(y).slice(2); };
  function money(n, cur = 'USD', compact = true) {
    if (n == null || isNaN(n)) return '—';
    const sym = cur === 'JPY' ? '¥' : '$';
    const a = Math.abs(n), neg = n < 0 ? '−' : '';
    if (compact && a >= 1e9) return `${neg}${sym}${(a / 1e9).toFixed(2)}B`;
    if (compact && a >= 1e6) return `${neg}${sym}${(a / 1e6).toFixed(2)}M`;
    if (compact && a >= 1e4) return `${neg}${sym}${(a / 1e3).toFixed(1)}K`;
    return `${neg}${sym}${a.toLocaleString('en-US', { maximumFractionDigits: cur === 'JPY' ? 0 : (a < 100 ? 2 : 0) })}`;
  }
  const full = (n, cur) => money(n, cur, false);
  const pct = (x, dp = 1) => (x == null || isNaN(x) ? '—' : `${(x * 100).toFixed(dp)}%`);
  const fmtDate = (s) => (s ? new Date(String(s).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
  const pill = (txt, color, title) => `<span class="iw-pill" style="background:${color}" ${title ? `title="${esc(title)}"` : ''}>${esc(txt)}</span>`;
  const vById = (id) => _V.find((v) => v.id === id);
  // Active (and prospective) first, then suspended, then realized — keeps the stored sort within each band.
  const STATUS_RANK = { active: 0, prospective: 1, suspended: 2, realized: 3 };
  const _ordered = (vs) => vs.map((v, i) => [v, i]).sort((a, b) => (STATUS_RANK[a[0].status] ?? 1) - (STATUS_RANK[b[0].status] ?? 1) || a[1] - b[1]).map((x) => x[0]);
  const iById = (id) => _I.find((i) => i.id === id);

  // Latest JPY/USD rate seen in the ledger (for converting accruals / JPY totals)
  function fxFor(cur) {
    if (cur === 'USD') return 1;
    const rows = _L.filter((r) => r.currency === cur && r.fx_rate).sort((a, b) => (a.period < b.period ? 1 : -1));
    if (rows.length) return Number(rows[0].fx_rate);
    const pos = _P.filter((p) => p.currency === cur && p.fx_rate);
    return pos.length ? Number(pos[pos.length - 1].fx_rate) : (cur === 'JPY' ? 155 : 1);
  }
  const usdOf = (r) => (r.usd_amount != null ? Number(r.usd_amount) : (r.currency === 'USD' ? Number(r.amount) : Number(r.amount) / fxFor(r.currency)));

  function xirr(flows) { // flows: [{d:'YYYY-MM-DD', a:number}]
    if (flows.length < 2 || !flows.some((f) => f.a < 0) || !flows.some((f) => f.a > 0)) return null;
    const t0 = toDate(flows[0].d);
    const yrs = flows.map((f) => (toDate(f.d) - t0) / (365 * 86400000));
    const npv = (r) => flows.reduce((s, f, i) => s + f.a / Math.pow(1 + r, yrs[i]), 0);
    let lo = -0.99, hi = 10;
    if (npv(lo) * npv(hi) > 0) return null;
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }

  // ── per-vehicle math ─────────────────────────────────────
  function rowsFor(v, { actualOnly = true } = {}) {
    return _L.filter((r) => r.vehicle_id === v.id && (!actualOnly || r.status === 'actual'));
  }
  function feeMonths(v) { // months of AMF accrual: month after closing through current month (or end date)
    if (!v.closing_date) return 0;
    const start = addMonths(ym(v.closing_date), 1);
    const stop = [ym(today()), v.end_date ? ym(v.end_date) : '9999-12'].sort()[0];
    if (stop < start) return 0;
    const [y1, m1] = start.split('-').map(Number), [y2, m2] = stop.split('-').map(Number);
    return (y2 - y1) * 12 + (m2 - m1) + 1;
  }
  function stats(v) {
    if (v._s) return v._s;
    const rows = rowsFor(v);
    const sum = (types, f = (r) => Number(r.amount)) => rows.filter((r) => types.includes(r.entry_type)).reduce((s, r) => s + f(r), 0);
    const s = {};
    s.contributed = sum(['contribution']);
    s.paidInvestors = sum(INV_TYPES);
    s.paidInvestorsUsd = sum(INV_TYPES, usdOf);
    s.roc = sum(['return_of_capital', 'principal_paydown']);
    s.amfPaid = sum(['amf_paid']);
    s.ringPaid = sum(['third_party_paid']);
    const fm = feeMonths(v);
    s.amfAccrued = v.amf_pct ? (Number(v.equity) * Number(v.amf_pct) / 12) * fm : 0;
    s.amfBalance = s.amfAccrued - s.amfPaid;
    s.ringAccrued = v.third_party_monthly ? Number(v.third_party_monthly) * fm : 0;
    s.ringBalance = s.ringAccrued - s.ringPaid;
    s.capital = Number(v.equity) || s.contributed || 0;
    s.unreturned = s.capital - s.roc;
    s.equityUsd = v.currency === 'USD' ? s.capital : (_P.filter((p) => p.vehicle_id === v.id && p.status !== 'replaced').reduce((a, p) => a + (Number(p.usd_amount) || Number(p.commitment) / fxFor(v.currency)), 0) || s.capital / fxFor(v.currency));
    const t12 = addMonths(ym(today()), -11);
    s.last12 = rows.filter((r) => INV_TYPES.includes(r.entry_type) && ym(r.period) >= t12 && r.entry_type !== 'principal_paydown' && r.entry_type !== 'return_of_capital').reduce((a, r) => a + Number(r.amount), 0);
    s.yield12 = s.capital ? s.last12 / s.capital : null;
    const invRows = rows.filter((r) => INV_TYPES.includes(r.entry_type)).sort((a, b) => (a.period < b.period ? 1 : -1));
    s.lastPaid = invRows[0] || null;
    s.accrual = interestAccrual(v);
    v._s = s;
    return s;
  }

  // Interest accrual for loans + pref funds: per position, principal × rate × days / basis, less interest paid.
  // Contractual interest for a loan / pref fund between two dates (from exclusive, to inclusive),
  // per position at its own rate, split at principal paydowns, stopping at the position's exit date.
  function interestBetween(v, fromD, toD) {
    const basis = (v.day_count || '').includes('360') ? 360 : 365;
    let amt = 0; const parts = [];
    for (const p of _P.filter((x) => x.vehicle_id === v.id && x.wire_date)) {
      const rate = Number(p.rate || v.interest_rate || 0);
      const start = p.wire_date > fromD ? p.wire_date : fromD;
      const end = p.exit_date && p.exit_date < toD ? p.exit_date : toD;
      if (!(end > start)) continue;
      let bal = Number(p.commitment), from = start;
      const pays = _L.filter((r) => r.vehicle_id === v.id && r.investor_id === p.investor_id && r.entry_type === 'principal_paydown' && r.status === 'actual').sort((a, b) => (a.period < b.period ? -1 : 1));
      for (const pd of pays) { if (pd.period <= from) { bal -= Number(pd.amount); continue; } if (pd.period < end) { amt += bal * rate * days(from, pd.period) / basis; from = pd.period; bal -= Number(pd.amount); } }
      if (bal > 0) amt += bal * rate * days(from, end) / basis;
      parts.push({ bal: Number(p.commitment), rate, d: days(start, end), basis });
    }
    return { amt, parts };
  }
  const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };

  function interestAccrual(v) {
    if (!['loan', 'pref_equity'].includes(v.kind) || !v.interest_rate) return null;
    const basis = (v.day_count || '').includes('360') ? 360 : 365;
    const t = today();
    let accrued = 0, paid = 0;
    const pos = _P.filter((p) => p.vehicle_id === v.id);
    if (!pos.length) return null;
    for (const p of pos) {
      if (!p.wire_date) continue;
      const end = p.exit_date && p.exit_date < t ? p.exit_date : t;
      const rate = Number(p.rate || v.interest_rate);
      // principal paydowns for this investor split the accrual into segments
      const pays = _L.filter((r) => r.vehicle_id === v.id && r.investor_id === p.investor_id && r.entry_type === 'principal_paydown' && r.status === 'actual').sort((a, b) => (a.period < b.period ? -1 : 1));
      let bal = Number(p.commitment), from = p.wire_date;
      for (const pd of pays) { if (pd.period > from && pd.period < end) { accrued += bal * rate * days(from, pd.period) / basis; from = pd.period; } bal -= Number(pd.amount); }
      accrued += Math.max(0, bal) * rate * Math.max(0, days(from, end)) / basis;
    }
    const invIds = new Set(pos.map((p) => p.investor_id));
    paid = _L.filter((r) => r.vehicle_id === v.id && r.entry_type === 'interest_paid' && r.status === 'actual' && (!r.investor_id || invIds.has(r.investor_id))).reduce((a, r) => a + Number(r.amount), 0);
    return { accrued, paid, owed: accrued - paid };
  }

  // Equity waterfall: IRR-hurdle tiers (annual compounding, actual/365), run over the actual cash flows.
  // tiers: [{hurdle, gp}] — cash goes LP/GP at (1-gp)/gp until the LP reaches that tier's hurdle; then promote_thereafter.
  function runWaterfall(v, extra) {
    const tiers = (v.pref_tiers || []).map((t) => ({ h: Number(t.hurdle) || 0, gp: Number(t.gp) || 0 }));
    const after = Number(v.promote_thereafter) || 0;
    const ev = rowsFor(v).filter((r) => r.entry_type === 'contribution' || INV_TYPES.includes(r.entry_type))
      .map((r) => ({ d: String(r.paid_date || r.period).slice(0, 10), a: r.entry_type === 'contribution' ? -Number(r.amount) : Number(r.amount), t: r.entry_type }))
      .sort((a, b) => (a.d < b.d ? -1 : 1));
    if (!ev.some((e) => e.a < 0) && v.equity && v.closing_date) ev.unshift({ d: v.closing_date, a: -Number(v.equity), t: 'contribution' });
    if (extra && extra.proceeds > 0) ev.push({ d: extra.date, a: extra.proceeds, t: 'exit' });
    const bal = tiers.map(() => 0);
    let lastD = ev.length ? ev[0].d : today();
    const lpFlows = [], gpFlows = [];
    const tierPaid = tiers.map(() => ({ lp: 0, gp: 0 })); const afterPaid = { lp: 0, gp: 0 };
    const accrue = (to) => { const dt = Math.max(0, days(lastD, to)); tiers.forEach((t, i) => { bal[i] *= Math.pow(1 + t.h, dt / 365); }); lastD = to; };
    for (const e of ev) {
      accrue(e.d);
      if (e.a < 0) { tiers.forEach((_, i) => { bal[i] += -e.a; }); lpFlows.push({ d: e.d, a: e.a }); continue; }
      let cash = e.a, lp = 0, gp = 0;
      for (let i = 0; i < tiers.length && cash > 1e-6; i++) {
        if (bal[i] <= 1e-6) continue;
        const lpShare = 1 - tiers[i].gp;
        const need = lpShare > 0 ? bal[i] / lpShare : Infinity;
        const take = Math.min(cash, need);
        const toLp = take * lpShare, toGp = take - toLp;
        lp += toLp; gp += toGp; cash -= take;
        tierPaid[i].lp += toLp; tierPaid[i].gp += toGp;
        for (let j = 0; j < tiers.length; j++) bal[j] = Math.max(0, bal[j] - toLp);
      }
      if (cash > 1e-6) { const toGp = cash * after; lp += cash - toGp; gp += toGp; afterPaid.lp += cash - toGp; afterPaid.gp += toGp; for (let j = 0; j < tiers.length; j++) bal[j] = Math.max(0, bal[j] - (cash - toGp)); }
      lpFlows.push({ d: e.d, a: lp }); if (gp) gpFlows.push({ d: e.d, a: gp });
    }
    accrue(extra ? extra.date : today());
    const lpIn = -lpFlows.filter((f) => f.a < 0).reduce((a, f) => a + f.a, 0);
    const lpOut = lpFlows.filter((f) => f.a > 0).reduce((a, f) => a + f.a, 0);
    return { tiers, after, bal, tierPaid, afterPaid, lpIn, lpOut, gp: gpFlows.reduce((a, f) => a + f.a, 0), lpIrr: xirr(lpFlows), em: lpIn ? lpOut / lpIn : null, asOf: lastD };
  }

  // ── data ─────────────────────────────────────────────────
  async function fetchAll(table, query) {
    const out = []; let off = 0;
    for (;;) { const rows = await window.supaFetch(table, `${query}&limit=1000&offset=${off}`); out.push(...rows); if (rows.length < 1000) break; off += 1000; }
    return out;
  }
  async function _load() {
    const _loaded = await Promise.all([
      fetchAll('iw_vehicles', '?select=*&order=sort.asc,name.asc'),
      fetchAll('iw_investors', '?select=*&order=name.asc'),
      fetchAll('iw_positions', '?select=*&order=wire_date.asc'),
      fetchAll('iw_ledger', '?select=*&order=period.asc'),
      fetchAll('iw_appfolio_batches', '?select=*&order=batch_date.desc').catch(() => []),
    ]);
    [_V, _I, _P, _L, _A] = _loaded;
  }
  async function _reload() { await _load(); _render(); }

  // ── CSS ──────────────────────────────────────────────────
  function _injectCSS() {
    if (document.getElementById('iw-css')) return;
    const s = document.createElement('style');
    s.id = 'iw-css';
    s.textContent = `
      #iwRoot { color:#1e293b; }
      #iwRoot .iw-head { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap; }
      #iwRoot .iw-head h2 { margin:0; font-size:22px; font-weight:700; }
      #iwRoot .iw-head p { margin:4px 0 0; color:#64748b; font-size:14px; max-width:780px; }
      #iwRoot .iw-btn { border:1px solid #e2e8f0; background:#fff; color:#1e293b; border-radius:8px; padding:8px 14px; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap; font-family:inherit; }
      #iwRoot .iw-btn:hover { border-color:#10b981; color:#047857; }
      #iwRoot .iw-btn.primary { background:linear-gradient(135deg,#10b981,#047857); color:#fff; border:none; }
      #iwRoot .iw-btn.small { padding:4px 9px; font-size:12px; }
      #iwRoot .iw-btn.danger:hover { border-color:#dc2626; color:#dc2626; }
      #iwRoot .iw-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
      #iwRoot .iw-tabs { display:flex; gap:4px; margin-top:18px; border-bottom:1px solid #e2e8f0; flex-wrap:wrap; }
      #iwRoot .iw-tab { border:none; background:none; padding:10px 14px; font-size:14px; font-weight:600; color:#64748b; cursor:pointer; border-bottom:2px solid transparent; margin-bottom:-1px; font-family:inherit; }
      #iwRoot .iw-tab:hover { color:#1e293b; }
      #iwRoot .iw-tab.active { color:#047857; border-bottom-color:#047857; }
      #iwRoot .iw-tab .n { display:inline-block; margin-left:6px; background:#fee2e2; color:#b91c1c; border-radius:9px; padding:0 7px; font-size:11px; }
      #iwRoot .iw-kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin:18px 0; }
      #iwRoot .iw-kpi { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:14px 16px; }
      #iwRoot .iw-kpi .v { font-size:22px; font-weight:700; font-variant-numeric:tabular-nums; }
      #iwRoot .iw-kpi .l { font-size:11.5px; color:#64748b; text-transform:uppercase; letter-spacing:.04em; margin-top:2px; }
      #iwRoot .iw-kpi .s { font-size:12px; color:#64748b; margin-top:4px; }
      #iwRoot .iw-kpi.warn .v { color:#b45309; }
      #iwRoot .iw-scroll { overflow-x:auto; border:1px solid #e2e8f0; border-radius:12px; background:#fff; }
      #iwRoot table.iw-t { width:100%; border-collapse:collapse; }
      #iwRoot table.iw-t th { text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#64748b; padding:9px 11px; background:#f8fafc; border-bottom:1px solid #e2e8f0; white-space:nowrap; position:sticky; top:0; }
      #iwRoot table.iw-t td { padding:9px 11px; border-bottom:1px solid #f1f5f9; font-size:13px; vertical-align:top; }
      #iwRoot table.iw-t .num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
      #iwRoot table.iw-t .ctr { text-align:center; }
      #iwRoot table.iw-t tr.row { cursor:pointer; }
      #iwRoot table.iw-t tr.row:hover td { background:#f0fdf4; }
      #iwRoot table.iw-t tr.iw-prop td { background:#fafafa; }
      #iwRoot table.iw-t tr.iw-child td { background:#fcfdfd; border-bottom-color:#f8fafc; }
      #iwRoot table.iw-t tr.tot td { font-weight:700; background:#f8fafc; }
      #iwRoot table.iw-t tr.muted td { color:#94a3b8; }
      #iwRoot table.iw-t tr.sched td { color:#64748b; font-style:italic; }
      #iwRoot .iw-name { font-weight:600; color:#0f172a; }
      #iwRoot .iw-sub { color:#64748b; font-size:12px; margin-top:2px; }
      #iwRoot .iw-pill { display:inline-block; padding:2px 8px; border-radius:10px; font-size:11px; font-weight:700; color:#fff; white-space:nowrap; }
      #iwRoot .iw-section { margin:24px 0 8px; font-size:13px; font-weight:700; color:#475569; text-transform:uppercase; letter-spacing:.05em; display:flex; justify-content:space-between; align-items:center; gap:8px; }
      #iwRoot .iw-empty { text-align:center; color:#64748b; padding:32px 16px; background:#fff; border:1px dashed #e2e8f0; border-radius:12px; }
      #iwRoot .iw-tc { background:#fff; border:1px solid #e2e8f0; border-radius:12px; }
      #iwRoot .iw-card .iw-tc { border:none; }
      #iwRoot .iw-tc-row { display:grid; grid-template-columns:70px 1fr; gap:10px; padding:9px 14px; border-top:1px solid #f1f5f9; font-size:13px; line-height:1.45; }
      #iwRoot .iw-tc-row:first-child { border-top:none; }
      #iwRoot .iw-note { background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px 14px; font-size:13px; color:#475569; margin-top:12px; }
      #iwRoot .iw-warn { background:#fffbeb; border:1px solid #fde68a; color:#92400e; border-radius:10px; padding:10px 14px; font-size:13px; margin-top:12px; }
      #iwRoot .cell { min-width:74px; }
      #iwRoot .cell .p { font-weight:600; font-variant-numeric:tabular-nums; }
      #iwRoot .cell .f { font-size:11px; color:#64748b; }
      #iwRoot td.paid { background:#f0fdf4; }
      #iwRoot td.due { background:#fffbeb; }
      #iwRoot td.due .p { color:#b45309; }
      #iwRoot td.gap { background:#fef2f2; }
      #iwRoot td.gap .p { color:#b91c1c; }
      #iwRoot .iw-grid2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(340px,1fr)); gap:16px; }
      #iwRoot .iw-card { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:16px; }
      #iwRoot .iw-card h4 { margin:0 0 10px; font-size:14px; }
      #iwRoot dl.iw-dl { display:grid; grid-template-columns:auto 1fr; gap:6px 14px; margin:0; font-size:13px; }
      #iwRoot dl.iw-dl dt { color:#64748b; }
      #iwRoot dl.iw-dl dd { margin:0; font-weight:500; }
      #iwRoot .iw-back { background:none; border:none; color:#047857; font-weight:600; cursor:pointer; padding:0; font-size:13px; font-family:inherit; }
      #iwRoot .iw-chip { display:inline-block; border:1px solid #e2e8f0; border-radius:16px; padding:4px 11px; font-size:12px; font-weight:600; background:#fff; cursor:pointer; margin:0 4px 6px 0; color:#475569; font-family:inherit; }
      #iwRoot .iw-chip.on { background:#047857; border-color:#047857; color:#fff; }
      #iwRoot .iw-input { border:1px solid #cbd5e1; border-radius:8px; padding:7px 10px; font-size:13px; font-family:inherit; }
      #iwRoot .bar { fill:#10b981; } #iwRoot .bar2 { fill:#94a3b8; }
      .iw-modal-bg { position:fixed; inset:0; background:rgba(15,23,42,.45); z-index:9000; display:flex; align-items:flex-start; justify-content:center; overflow-y:auto; padding:40px 16px; }
      .iw-modal { background:#fff; border-radius:14px; width:100%; max-width:620px; padding:22px 24px; box-shadow:0 20px 50px rgba(0,0,0,.25); color:#1e293b; }
      .iw-modal h3 { margin:0 0 14px; font-size:18px; }
      .iw-modal .fg { display:grid; grid-template-columns:1fr 1fr; gap:10px 14px; }
      .iw-modal label { display:flex; flex-direction:column; gap:4px; font-size:12px; color:#475569; font-weight:600; }
      .iw-modal label.wide { grid-column:1 / -1; }
      .iw-modal input, .iw-modal select, .iw-modal textarea { border:1px solid #cbd5e1; border-radius:8px; padding:8px 10px; font-size:13.5px; font-family:inherit; font-weight:400; color:#1e293b; }
      .iw-modal .row-end { display:flex; justify-content:flex-end; gap:8px; margin-top:18px; }
      .iw-modal .iw-btn { border:1px solid #e2e8f0; background:#fff; border-radius:8px; padding:8px 14px; font-size:13px; font-weight:600; cursor:pointer; font-family:inherit; }
      .iw-modal .iw-btn.primary { background:linear-gradient(135deg,#10b981,#047857); color:#fff; border:none; }
      .iw-modal .hint { font-size:12px; color:#64748b; margin-top:8px; }
      @media (max-width:640px){ .iw-modal .fg { grid-template-columns:1fr; } }
    `;
    document.head.appendChild(s);
  }

  // ── render root ──────────────────────────────────────────
  function _root() { return document.getElementById('iwRoot'); }
  function _render() {
    const root = _root(); if (!root) return;
    _V.forEach((v) => { delete v._s; });
    if (_cur) { _cur = vById(_cur.id) || null; if (_cur) return _renderDetail(); }
    const due = _dueList();
    const afOpen = _afRecon().open;
    root.innerHTML = `
      <div class="iw-head">
        <div><h2>Investor Waterfalls</h2>
          <p>Every vehicle we pay investors from — equity JVs (pref + promote waterfalls), preferred funds and investor loans — with each month's distributions, AMF, Ring split, interest and principal.</p></div>
        <div class="iw-actions">
          <button class="iw-btn primary" onclick="iwRecordPayment()">+ Record payment</button>
          <button class="iw-btn" onclick="iwEditVehicle()">+ Add vehicle</button>
          <button class="iw-btn" onclick="iwAfPick()">⬆ AppFolio batches CSV</button>
          <button class="iw-btn" onclick="iwExport()">⬇ Export Excel</button>
        </div>
      </div>
      <div class="iw-tabs" role="tablist">
        ${[['overview', 'Monthly checklist'], ['vehicles', 'Vehicles'], ['investors', 'Investors'], ['due', 'Payments due'], ['appfolio', 'AppFolio check'], ['terms', 'Terms check']].map(([k, l]) => {
          const cnt = k === 'due' ? due.filter((d) => d.state !== 'upcoming').length : k === 'appfolio' ? afOpen : k === 'terms' ? _termsFlags() : 0;
          return `<button class="iw-tab ${_tab === k ? 'active' : ''}" onclick="iwTab('${k}')">${l}${cnt ? `<span class="n">${cnt}</span>` : ''}</button>`; }).join('')}
      </div>
      <div id="iwBody"></div>`;
    const body = document.getElementById('iwBody');
    if (_tab === 'vehicles') body.innerHTML = _vehiclesHTML();
    else if (_tab === 'investors') body.innerHTML = _investorsHTML();
    else if (_tab === 'due') body.innerHTML = _dueHTML(due);
    else if (_tab === 'appfolio') body.innerHTML = _afHTML();
    else if (_tab === 'terms') body.innerHTML = _termsHTML();
    else body.innerHTML = _overviewHTML(due);
  }

  // ── overview: KPIs + checklist grid (replaces "Master All Properties") ──
  function _overviewHTML(due) {
    const live = _V.filter((v) => v.kind !== 'fund_model');
    const active = live.filter((v) => v.status === 'active');
    const capUsd = live.filter((v) => v.status !== 'realized').reduce((a, v) => a + stats(v).equityUsd, 0);
    const t12 = addMonths(ym(today()), -11);
    const paid12 = _L.filter((r) => r.status === 'actual' && INV_TYPES.includes(r.entry_type) && ym(r.period) >= t12 && r.entry_type !== 'principal_paydown').reduce((a, r) => a + usdOf(r), 0);
    const amf12 = _L.filter((r) => r.status === 'actual' && r.entry_type === 'amf_paid' && ym(r.period) >= t12).reduce((a, r) => a + usdOf(r), 0);
    const amfBal = live.reduce((a, v) => a + Math.max(0, stats(v).amfBalance), 0);
    const owedUsd = live.reduce((a, v) => { const ac = stats(v).accrual; return a + (ac && ac.owed > 0 ? ac.owed / fxFor(v.currency) : 0); }, 0);
    const dueNow = due.filter((d) => d.state !== 'upcoming');
    const months = []; for (let i = 11; i >= -3; i--) months.push(addMonths(ym(today()), -i));
    // One row per property; vehicles that share a property collapse under an expandable row.
    const cellData = (v, m) => {
      const rs = _L.filter((r) => r.vehicle_id === v.id && ym(r.period) === m);
      const sum = (f) => rs.filter(f).reduce((a, r) => a + Number(r.amount), 0);
      return { inv: sum((r) => INV_TYPES.includes(r.entry_type) && r.status === 'actual'), sch: sum((r) => INV_TYPES.includes(r.entry_type) && r.status === 'scheduled'),
        amf: sum((r) => r.entry_type === 'amf_paid'), d: due.find((x) => x.v.id === v.id && x.month === m) };
    };
    const cellHTML = (c, cur) => {
      let cls = '', main = '';
      if (c.inv) { cls = 'paid'; main = money(c.inv, cur); }
      else if (c.d && c.d.state === 'due') { cls = 'due'; main = c.d.amount ? `due ${money(c.d.amount, cur)}` : 'due'; }
      else if (c.d && c.d.state === 'missed') { cls = 'gap'; main = c.d.amount ? `missed ${money(c.d.amount, cur)}` : 'missed'; }
      else if (c.d && c.d.state === 'upcoming' && c.d.amount) { main = `<span style="color:#64748b" title="Upcoming — amount per the terms">${money(c.d.amount, cur)}</span>`; }
      else if (c.sch) { main = `<span style="color:#94a3b8">${money(c.sch, cur)}</span>`; }
      const flag = c.inv && c.flag ? ` <span title="${esc(c.flag)}" style="color:${c.flag.includes('missed') ? '#dc2626' : '#d97706'}">●</span>` : '';
      return `<td class="cell num ${cls}"><div class="p">${main || '<span style="color:#cbd5e1">·</span>'}${flag}</div>${c.amf ? `<div class="f">AMF ${money(c.amf, cur)}</div>` : ''}</td>`;
    };
    const vehRow = (v, child) => `<tr class="row ${v.status !== 'active' ? 'muted' : ''} ${child ? 'iw-child' : ''}" onclick="iwOpen('${v.id}')"><td${child ? ' style="padding-left:30px"' : ''}><div class="iw-name">${esc(v.name)}</div><div class="iw-sub">${KIND[v.kind].label}${v.payment_frequency ? ' · ' + esc(v.payment_frequency) : ''}${v.status !== 'active' ? ' · ' + STATUS[v.status].label : ''}</div></td>${months.map((m) => cellHTML(cellData(v, m), v.currency)).join('')}</tr>`;
    const rowsFor = (vs) => {
      const groups = [];
      for (const v of _ordered(vs)) {
        const k = (v.property_name || '').trim() || v.id;
        let g = groups.find((x) => x.k === k); if (!g) groups.push(g = { k, vs: [] }); g.vs.push(v);
      }
      return groups.map((g) => {
        if (g.vs.length === 1) return vehRow(g.vs[0], false);
        const curs = [...new Set(g.vs.map((v) => v.currency))]; const cur = curs.length === 1 ? curs[0] : 'USD';
        const conv = (x, v) => (curs.length === 1 ? x : x / fxFor(v.currency));
        const allInactive = g.vs.every((v) => v.status !== 'active');
        const open = _openProps.has(g.k);
        const cells = months.map((m) => {
          const cs = g.vs.map((v) => [v, cellData(v, m)]);
          const c = { inv: 0, sch: 0, amf: 0, d: null, flag: '' };
          for (const [v, x] of cs) { c.inv += conv(x.inv, v); c.sch += conv(x.sch, v); c.amf += conv(x.amf, v); }
          const gaps = cs.filter(([, x]) => !x.inv && x.d && x.d.state !== 'upcoming');
          const ups = cs.filter(([, x]) => !x.inv && x.d && x.d.state === 'upcoming');
          if (!gaps.length && ups.length) c.d = { state: 'upcoming', amount: ups.reduce((a, [v, x]) => a + conv(x.d.amount || 0, v), 0) };
          if (gaps.length) { c.d = { state: gaps.find(([, x]) => x.d.state === 'missed') ? 'missed' : 'due', amount: gaps.reduce((a, [v, x]) => a + conv(x.d.amount || 0, v), 0) }; c.flag = gaps.map(([v, x]) => `${v.name}: ${x.d.state}`).join(', '); }
          return cellHTML(c, cur);
        }).join('');
        const kinds = [...new Set(g.vs.map((v) => KIND[v.kind].label))].join(' + ');
        return `<tr class="row iw-prop ${allInactive ? 'muted' : ''}" onclick="iwToggleProp(${esc(JSON.stringify(g.k))})"><td><div class="iw-name"><span style="display:inline-block;width:14px;color:#64748b">${open ? '▾' : '▸'}</span>${esc(g.k)}</div><div class="iw-sub" style="padding-left:14px">${g.vs.length} vehicles · ${kinds}${curs.length > 1 ? ' · totals in USD' : ''}</div></td>${cells}</tr>`
          + (open ? g.vs.map((v) => vehRow(v, true)).join('') : '');
      }).join('');
    };
    return `
      <div class="iw-kpis">
        <div class="iw-kpi"><div class="v">${active.length}</div><div class="l">Active vehicles</div><div class="s">${live.length - active.length} suspended / other</div></div>
        <div class="iw-kpi"><div class="v">${money(capUsd)}</div><div class="l">Investor capital (USD)</div><div class="s">JPY funds at funded USD</div></div>
        <div class="iw-kpi"><div class="v">${money(paid12)}</div><div class="l">Paid to investors · 12 mo</div><div class="s">distributions + interest, USD</div></div>
        <div class="iw-kpi"><div class="v">${money(amf12)}</div><div class="l">AMF collected · 12 mo</div></div>
        <div class="iw-kpi ${amfBal > 1 ? 'warn' : ''}"><div class="v">${money(amfBal)}</div><div class="l">AMF accrued, unpaid</div></div>
        <div class="iw-kpi ${owedUsd > 1 ? 'warn' : ''}"><div class="v">${money(owedUsd)}</div><div class="l">Interest accrued, unpaid</div><div class="s">loans + pref funds, to today</div></div>
        <div class="iw-kpi ${dueNow.length ? 'warn' : ''}"><div class="v">${dueNow.length}</div><div class="l">Payments due / missed</div></div>
      </div>
      <div class="iw-section"><span>Distribution &amp; AMF checklist — last 12 months</span><span style="font-weight:500;text-transform:none;letter-spacing:0;color:#64748b;font-size:12px">green = paid · amber = due this period · red = expected but not recorded · grey = scheduled</span></div>
      ${[['Equity JVs &amp; preferred funds', live.filter((v) => v.kind !== 'loan')], ['Investor loans', live.filter((v) => v.kind === 'loan')]].filter(([, vs]) => vs.length).map(([title, vs], i) => `
      ${i ? `<div class="iw-section"><span>${title}</span></div>` : `<div style="margin:0 0 6px;font-size:13px;font-weight:600;color:#475569">${title}</div>`}
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Vehicle</th>${months.map((m) => `<th class="num"${m > ym(today()) ? ' style="color:#94a3b8;font-style:italic" title="Upcoming"' : ''}>${monthLabel(m)}</th>`).join('')}</tr></thead><tbody>${rowsFor(vs)}</tbody></table></div>`).join('')}
      <div class="iw-note">Amounts are in each vehicle's currency (¥ for the JPY pref funds). Each row reads from <code>iw_ledger</code>; the Excel checklist is no longer the source of truth once payments are recorded here.</div>`;
  }

  // Expected-payment logic: a vehicle that paid investors in the prior cadence period but has nothing for the current one.
  function _dueList() {
    const out = []; const cur = ym(today()); const dom = Number(today().slice(8, 10));
    for (const v of _V) {
      if (v.kind === 'fund_model') continue;
      if (v.status !== 'active' && !_L.some((r) => r.vehicle_id === v.id && r.status === 'scheduled' && INV_TYPES.includes(r.entry_type) && ym(r.period) >= addMonths(ym(today()), -3))) continue;
      const step = v.payment_frequency === 'quarterly' ? 3 : 1;
      const paidMonths = new Set(_L.filter((r) => r.vehicle_id === v.id && r.status === 'actual' && INV_TYPES.includes(r.entry_type) && r.entry_type !== 'principal_paydown').map((r) => ym(r.period)));
      const sched = _L.filter((r) => r.vehicle_id === v.id && r.status === 'scheduled' && INV_TYPES.includes(r.entry_type));
      if (!paidMonths.size && !sched.length) continue;
      const lastPaid = [...paidMonths].sort().pop();
      const lastAmt = lastPaid ? _L.filter((r) => r.vehicle_id === v.id && ym(r.period) === lastPaid && INV_TYPES.includes(r.entry_type) && r.status === 'actual' && r.entry_type !== 'principal_paydown').reduce((a, r) => a + Number(r.amount), 0) : 0;
      // walk forward from the last paid period to the current one
      if (lastPaid && step === 1 && v.kind !== 'loan') {
        for (let m = addMonths(lastPaid, 1); m <= cur; m = addMonths(m, 1)) {
          const isCur = m === cur;
          out.push({ v, month: m, state: isCur ? 'due' : 'missed', amount: lastAmt, note: isCur ? (v.payment_day ? `usually paid on the ${v.payment_day}${v.payment_day > dom ? '' : ' — check'}` : 'not yet recorded') : 'no payment recorded' });
        }
        // next 3 months, expected at the last payment's amount
        for (let m = addMonths(lastPaid < cur ? cur : lastPaid, 1); m <= addMonths(cur, 3); m = addMonths(m, 1)) {
          if (!sched.some((r) => ym(r.period) === m)) out.push({ v, month: m, state: 'upcoming', amount: lastAmt, note: 'expected — same as the last payment' });
        }
      }
      if (v.kind === 'loan' && v.interest_rate) {
        // Each quarter's interest per the loan terms: principal × rate × days / basis, from the end of the
        // last paid quarter (or funding) through each quarter end up to the current quarter.
        const paidRows = _L.filter((r) => r.vehicle_id === v.id && r.entry_type === 'interest_paid' && r.status === 'actual');
        let from = paidRows.length ? monthEnd(paidRows.map((r) => ym(r.period)).sort().pop()) : _P.filter((p) => p.vehicle_id === v.id && p.wire_date).map((p) => p.wire_date).sort()[0];
        const qOf = (m) => { const q = Math.ceil(Number(m.slice(5)) / 3) * 3; return `${m.slice(0, 4)}-${String(q).padStart(2, '0')}`; };
        const lastQ = qOf(addMonths(cur, 3));
        for (let q = qOf(addMonths(ym(from), from === monthEnd(ym(from)) ? 1 : 0)); from && q <= lastQ; q = addMonths(q, 3)) {
          const to = monthEnd(q);
          if (sched.some((r) => ym(r.period) === q)) { from = to; continue; }
          const it = interestBetween(v, from, to);
          if (it.amt > 0.5) out.push({ v, month: q, state: q < cur ? 'missed' : (q === cur ? 'due' : 'upcoming'), amount: it.amt,
            note: `interest per terms ${fmtDate(addDay(from))} – ${fmtDate(to)}: ` + it.parts.map((x) => `${money(x.bal, v.currency)} × ${pct(x.rate, 2)} × ${Math.round(x.d)}/${x.basis}`).join(' + ') });
          from = to;
        }
      } else if (lastPaid && step === 3) {
        const next = addMonths(lastPaid, 3);
        if (next < cur) out.push({ v, month: next, state: 'missed', amount: lastAmt, note: 'quarter-end payment not recorded' });
        else if (next === cur) out.push({ v, month: next, state: 'due', amount: lastAmt, note: 'quarter-end payment due' });
      }
      // scheduled rows in the next 90 days (Pref Fund IV etc.)
      const horizon = addMonths(cur, 3);
      const byMonth = {};
      sched.filter((r) => ym(r.period) <= horizon).forEach((r) => { (byMonth[ym(r.period)] = byMonth[ym(r.period)] || []).push(r); });
      for (const [m, rs] of Object.entries(byMonth)) {
        if (out.some((o) => o.v.id === v.id && o.month === m)) continue;
        out.push({ v, month: m, state: m < cur ? 'missed' : (m === cur ? 'due' : 'upcoming'), amount: rs.reduce((a, r) => a + Number(r.amount), 0), note: rs.length === 1 && rs[0].note ? rs[0].note : 'scheduled per payment schedule', scheduled: rs });
      }
      // loans / pref funds: quarter-end interest coming up
      if (false && (v.kind === 'loan') && v.payment_frequency === 'quarterly' && !out.some((o) => o.v.id === v.id)) {
        const ac = stats(v).accrual;
        const q = Math.floor((Number(cur.slice(5)) - 1) / 3) * 3 + 3;
        const qEnd = `${cur.slice(0, 4)}-${String(q).padStart(2, '0')}`;
        if (ac && ac.owed > 1) out.push({ v, month: qEnd, state: qEnd === cur ? 'due' : 'upcoming', amount: ac.owed, note: 'interest accrued since last payment (to today)' });
      }
    }
    return out.sort((a, b) => (a.month < b.month ? -1 : 1));
  }

  function _dueHTML(due) {
    if (!due.length) return '<div class="iw-empty" style="margin-top:18px">Nothing due — every active vehicle is current.</div>';
    const st = { due: ['Due', '#d97706'], missed: ['Not recorded', '#dc2626'], upcoming: ['Upcoming', '#64748b'] };
    return `<div class="iw-section"><span>Payments due, missed and upcoming (next 90 days)</span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Vehicle</th><th>Period</th><th>Status</th><th class="num">Expected</th><th>Basis</th><th></th></tr></thead><tbody>
      ${due.map((d) => `<tr><td><a href="javascript:void 0" onclick="iwOpen('${d.v.id}')" class="iw-name">${esc(d.v.name)}</a><div class="iw-sub">${KIND[d.v.kind].label}</div></td>
        <td>${monthLabel(d.month)}</td><td>${pill(st[d.state][0], st[d.state][1])}</td><td class="num">${money(d.amount, d.v.currency)}</td><td class="iw-sub">${esc(d.note)}</td>
        <td class="num"><button class="iw-btn small" onclick="iwRecordPayment('${d.v.id}','${d.month}',${Math.round(d.amount * 100) / 100})">Record</button></td></tr>`).join('')}
      </tbody></table></div>
      <div class="iw-note">“Not recorded” means the vehicle paid in an earlier period but nothing is in the ledger for this one — either the payment hasn't gone out or it hasn't been logged yet. Suspended vehicles are excluded.</div>`;
  }

  // ── vehicles list ────────────────────────────────────────
  function _vehiclesHTML() {
    const groups = [['equity_jv', 'Equity JVs'], ['pref_equity', 'Preferred funds'], ['loan', 'Investor loans'], ['fund_model', 'Fund models']];
    return groups.map(([k, title]) => {
      const vs = _ordered(_V.filter((v) => v.kind === k)); if (!vs.length) return '';
      return `<div class="iw-section"><span>${title}</span></div><div class="iw-scroll"><table class="iw-t"><thead><tr>
        <th>Vehicle</th><th>Status</th><th>Closed</th><th class="num">Capital</th><th>Terms</th><th class="num">Paid to investors</th><th class="num">12-mo yield</th><th class="num">${k === 'equity_jv' ? 'AMF unpaid' : 'Accrued unpaid'}</th><th>Last payment</th></tr></thead><tbody>
        ${vs.map((v) => { const s = stats(v); const lp = s.lastPaid;
          const owed = k === 'equity_jv' ? (v.amf_pct ? money(s.amfBalance, v.currency) : '—') : (s.accrual ? money(s.accrual.owed, v.currency) : '—');
          return `<tr class="row ${v.status !== 'active' ? 'muted' : ''}" onclick="iwOpen('${v.id}')"><td><div class="iw-name">${esc(v.name)}</div><div class="iw-sub">${esc(v.entity_name || '')}${v.property_name ? ' · ' + esc(v.property_name) : ''}</div></td>
          <td>${pill(STATUS[v.status].label, STATUS[v.status].color)}</td><td>${fmtDate(v.closing_date)}</td><td class="num">${money(s.capital, v.currency)}</td>
          <td class="iw-sub">${_termsShort(v)}</td><td class="num">${money(s.paidInvestors, v.currency)}</td><td class="num">${pct(s.yield12)}</td><td class="num">${owed}</td>
          <td>${lp ? `${monthLabel(ym(lp.period))} · ${money(Number(lp.amount), lp.currency)}` : '—'}</td></tr>`; }).join('')}
        </tbody></table></div>`;
    }).join('');
  }
  function _termsShort(v) {
    if (v.kind === 'loan' || v.kind === 'pref_equity') return `${pct(v.interest_rate, 1)} ${esc(v.day_count || '')} · ${esc(v.payment_frequency || '')}${v.end_date ? ' · due ' + fmtDate(v.end_date) : ''}`;
    if (v.kind === 'fund_model') return 'Projection';
    const t = (v.pref_tiers || []).map((x) => `${pct(x.hurdle, 0)}${x.gp ? ' → ' + Math.round((1 - x.gp) * 100) + '/' + Math.round(x.gp * 100) : ''}`).join(', ');
    return `${t || 'pro rata'}${v.promote_thereafter ? ` · then ${Math.round((1 - v.promote_thereafter) * 100)}/${Math.round(v.promote_thereafter * 100)}` : ''}${v.amf_pct ? ` · AMF ${pct(v.amf_pct, 2)}` : ''}`;
  }

  // ── investors list ───────────────────────────────────────
  function _investorsHTML() {
    const rows = _I.map((i) => {
      const pos = _P.filter((p) => p.investor_id === i.id);
      const usdIn = pos.filter((p) => p.status !== 'replaced').reduce((a, p) => a + (Number(p.usd_amount) || Number(p.commitment) / fxFor(p.currency)), 0);
      const recv = _received(i.id);
      return { i, pos, usdIn, recv };
    }).sort((a, b) => b.usdIn - a.usdIn);
    return `<div class="iw-section"><span>Investors (${_I.length})</span><span><button class="iw-btn small" onclick="iwEditInvestor()">+ Add investor</button></span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Investor</th><th>Contact</th><th>Vehicles</th><th class="num">Capital in (USD)</th><th class="num">Received (USD)</th><th>Last payment</th></tr></thead><tbody>
      ${rows.map(({ i, pos, usdIn, recv }) => `<tr class="row" onclick="iwToggleInvestor('${i.id}')"><td><div class="iw-name">${esc(i.name)}</div>${i.country ? `<div class="iw-sub">${esc(i.country)}</div>` : ''}</td><td>${esc(i.contact_name || '—')}</td>
        <td>${pos.map((p) => esc(vById(p.vehicle_id)?.name || '?')).join('<br>') || '—'}</td><td class="num">${money(usdIn)}</td><td class="num">${money(recv.usd)}${recv.allocated ? '<div class="iw-sub">incl. pro-rata share</div>' : ''}</td><td>${recv.last ? fmtDate(recv.last) : '—'}</td></tr>
        ${_openInvestor === i.id ? `<tr><td colspan="6" style="background:#f8fafc">${_investorDetail(i, pos)}</td></tr>` : ''}`).join('')}
      </tbody></table></div>
      <div class="iw-note">Rosters loaded so far: Red Bank (8 investors), FM Kemble Crown (Balfin), Pref Fund II and IV, and the four USD loans. For JVs without investor-level rows, payments are allocated pro rata by ownership % (or commitment). Add the rest from each vehicle's Investors tab.</div>`;
  }
  // investor-level received: explicit rows + pro-rata share of vehicle-level rows
  function _received(invId) {
    let usd = 0, last = null, allocated = false;
    for (const p of _P.filter((x) => x.investor_id === invId)) {
      const v = vById(p.vehicle_id); if (!v) continue;
      const own = _share(v, p);
      for (const r of _L.filter((x) => x.vehicle_id === v.id && x.status === 'actual' && INV_TYPES.includes(x.entry_type))) {
        if (r.investor_id === invId) { usd += usdOf(r); if (!last || r.period > last) last = r.period; }
        else if (!r.investor_id && own != null) { usd += usdOf(r) * own; allocated = true; if (!last || r.period > last) last = r.period; }
      }
    }
    return { usd, last, allocated };
  }
  function _share(v, p) {
    if (p.ownership_pct != null) return Number(p.ownership_pct) / 100;
    const pos = _P.filter((x) => x.vehicle_id === v.id && x.status !== 'replaced');
    const tot = pos.reduce((a, x) => a + Number(x.commitment), 0);
    return tot ? Number(p.commitment) / tot : null;
  }
  function _investorDetail(i, pos) {
    return `<div style="padding:4px 2px">${pos.map((p) => { const v = vById(p.vehicle_id); const rs = _L.filter((r) => r.vehicle_id === p.vehicle_id && r.investor_id === i.id && r.status === 'actual');
      return `<div style="margin-bottom:8px"><b>${esc(v?.name)}</b> — ${full(Number(p.commitment), p.currency)}${p.usd_amount && p.currency !== 'USD' ? ` (${money(Number(p.usd_amount))})` : ''}${p.rate ? ` · ${pct(Number(p.rate), 1)}` : ''}${p.ownership_pct != null ? ` · ${Number(p.ownership_pct).toFixed(2)}%` : ''} · wired ${fmtDate(p.wire_date)}${p.status !== 'active' ? ` · ${esc(p.status)}` : ''}${p.notes ? `<div class="iw-sub">${esc(p.notes)}</div>` : ''}
        ${rs.length ? `<div class="iw-sub">${rs.length} payments recorded · ${full(rs.reduce((a, r) => a + Number(r.amount), 0), p.currency)} total · last ${fmtDate(rs[rs.length - 1].period)}</div>` : ''}</div>`; }).join('')}
      <div class="iw-actions"><button class="iw-btn small" onclick="event.stopPropagation();iwEditInvestor('${i.id}')">Edit investor</button></div></div>`;
  }

  // ── vehicle detail ───────────────────────────────────────
  function _renderDetail() {
    const v = _cur, s = stats(v), root = _root();
    const subs = [['summary', 'Summary'], ...(v.kind === 'equity_jv' ? [['waterfall', 'Waterfall']] : []), ['investors', 'Investors'], ['ledger', 'Ledger'], ['agreement', 'Agreement & terms']];
    if (!subs.some((x) => x[0] === _sub)) _sub = 'summary';
    root.innerHTML = `
      <button class="iw-back" onclick="iwBack()">← All vehicles</button>
      <div class="iw-head" style="margin-top:8px">
        <div><h2>${esc(v.name)} ${pill(STATUS[v.status].label, STATUS[v.status].color)} ${pill(KIND[v.kind].label, KIND[v.kind].color)}</h2>
          <p>${esc(v.entity_name || '')}${v.property_name ? ' · ' + esc(v.property_name) : ''}${v.closing_date ? ' · closed ' + fmtDate(v.closing_date) : ''}${v.end_date ? ` · ${v.kind === 'equity_jv' ? 'projected sale' : 'matures'} ${fmtDate(v.end_date)}` : ''}</p></div>
        <div class="iw-actions">
          ${v.kind !== 'fund_model' ? `<button class="iw-btn primary" onclick="iwRecordPayment('${v.id}')">+ Record payment</button>` : ''}
          <button class="iw-btn" onclick="iwEditVehicle('${v.id}')">Edit terms</button>
        </div>
      </div>
      <div class="iw-tabs">${subs.map(([k, l]) => `<button class="iw-tab ${_sub === k ? 'active' : ''}" onclick="iwSub('${k}')">${l}</button>`).join('')}</div>
      <div id="iwBody"></div>`;
    const body = document.getElementById('iwBody');
    if (v.kind === 'fund_model' && _sub === 'summary') { body.innerHTML = _fundModelHTML(v); return; }
    body.innerHTML = { summary: _summaryHTML, waterfall: _waterfallHTML, investors: _posHTML, ledger: _ledgerHTML, agreement: _agreementHTML }[_sub](v, s);
  }

  function _summaryHTML(v, s) {
    const c = v.currency;
    const k = [];
    k.push(`<div class="iw-kpi"><div class="v">${money(s.capital, c)}</div><div class="l">${v.kind === 'loan' ? 'Principal' : 'Investor capital'}</div>${c !== 'USD' ? `<div class="s">≈ ${money(s.equityUsd)} funded</div>` : ''}</div>`);
    k.push(`<div class="iw-kpi"><div class="v">${money(s.paidInvestors, c)}</div><div class="l">Paid to investors</div>${c !== 'USD' ? `<div class="s">≈ ${money(s.paidInvestorsUsd)} at payment FX</div>` : ''}</div>`);
    k.push(`<div class="iw-kpi"><div class="v">${pct(s.yield12)}</div><div class="l">Cash yield · last 12 mo</div></div>`);
    if (s.roc) k.push(`<div class="iw-kpi"><div class="v">${money(s.unreturned, c)}</div><div class="l">Unreturned capital</div></div>`);
    if (v.amf_pct) k.push(`<div class="iw-kpi ${s.amfBalance > 1 ? 'warn' : ''}"><div class="v">${money(s.amfBalance, c)}</div><div class="l">AMF accrued, unpaid</div><div class="s">${money(s.amfPaid, c)} paid of ${money(s.amfAccrued, c)} accrued</div></div>`);
    if (v.third_party_monthly) k.push(`<div class="iw-kpi ${s.ringBalance > 1 ? 'warn' : ''}"><div class="v">${money(s.ringBalance, c)}</div><div class="l">${esc(v.third_party_name || 'Third party')} split unpaid</div><div class="s">${money(v.third_party_monthly, c)}/mo · ${money(s.ringPaid, c)} paid</div></div>`);
    if (s.accrual) k.push(`<div class="iw-kpi ${s.accrual.owed > 1 ? 'warn' : ''}"><div class="v">${money(s.accrual.owed, c)}</div><div class="l">Interest accrued, unpaid</div><div class="s">to today · ${money(s.accrual.paid, c)} paid of ${money(s.accrual.accrued, c)}</div></div>`);
    if (v.kind === 'equity_jv' && (v.pref_tiers || [])[0] && Number(v.pref_tiers[0].hurdle) > 0) { const w = runWaterfall(v); k.push(`<div class="iw-kpi"><div class="v">${money(Math.max(0, (w.bal[0] || 0) - s.unreturned), c)}</div><div class="l">Pref accrued, unpaid</div><div class="s">tier 1 @ ${pct(w.tiers[0]?.h, 0)} IRR, to today</div></div>`); }
    return `<div class="iw-kpis">${k.join('')}</div>
      ${v.kind === 'equity_jv' ? `<div class="iw-card" style="margin-top:16px"><h4>Terms check — payments vs the agreement</h4>${_termsCardHTML(_termsCheck(v))}</div>` : ''}
      ${_chartHTML(v)}
      <div class="iw-grid2" style="margin-top:16px">
        <div class="iw-card"><h4>Terms</h4><dl class="iw-dl">${_termRows(v).map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl></div>
        <div class="iw-card"><h4>Payment routine</h4><dl class="iw-dl">
          <dt>Frequency</dt><dd>${esc(v.payment_frequency || '—')}${v.payment_day ? ` · day ${v.payment_day}` : ''}</dd>
          <dt>Paying account</dt><dd>${esc(v.source_account || '—')}</dd>
          <dt>Investor group</dt><dd>${esc(v.investor_group || '—')}</dd>
          <dt>Last payment</dt><dd>${s.lastPaid ? `${fmtDate(s.lastPaid.period)} · ${full(Number(s.lastPaid.amount), s.lastPaid.currency)}` : '—'}</dd>
          <dt>Source</dt><dd>${esc(v.source_file || 'manual')}</dd></dl>
          ${v.notes ? `<div class="iw-note">${esc(v.notes)}</div>` : ''}</div>
      </div>`;
  }
  function _termRows(v) {
    const r = [];
    if (v.kind === 'equity_jv') {
      (v.pref_tiers || []).forEach((t, i) => r.push([`Tier ${i + 1}`, `${Number(t.hurdle) ? pct(t.hurdle, 1) + ' IRR hurdle' : 'Return of capital'} · split ${Math.round((1 - t.gp) * 100)}/${Math.round(t.gp * 100)} LP/GP`]));
      r.push(['Thereafter', v.promote_thereafter != null ? `${Math.round((1 - v.promote_thereafter) * 100)}/${Math.round(v.promote_thereafter * 100)} LP/GP` : '—']);
    } else if (v.interest_rate) {
      r.push(['Coupon', `${pct(v.interest_rate, 2)} · ${esc(v.day_count || '')}`]);
    }
    if (v.amf_pct) r.push(['Asset mgmt fee', `${pct(v.amf_pct, 2)} of ${money(v.equity, v.currency)} = ${full(v.equity * v.amf_pct / 12, v.currency)}/mo${v.amf_basis ? ' · ' + esc(v.amf_basis) : ''}`]);
    if (v.third_party_monthly) r.push(['Fee split', `${esc(v.third_party_name)} — ${pct(v.third_party_pct, 0)} of AMF on ${money(v.third_party_raise, v.currency)} raised = ${full(v.third_party_monthly, v.currency)}/mo`]);
    r.push(['GP / manager', esc(v.gp_entity || '—')]);
    if (v.agreement_ref) r.push(['Agreement', esc(v.agreement_ref)]);
    return r;
  }

  // ── Terms check: do the payments tie to the JV agreement? ──
  // Per equity JV: AMF vs the OA each month, pref coverage, promote guard, distribution cadence.
  // Each check: { key, label, state: ok|warn|flag|info, text }.
  const TC_ST = { ok: ['OK', '#059669'], info: ['Note', '#64748b'], warn: ['Watch', '#d97706'], flag: ['Check', '#dc2626'] };
  function _termsCheck(v) {
    const c = v.currency, out = [], oa = (v.agreement_terms || {}).oa;
    const add = (key, label, state, text) => out.push({ key, label, state, text });
    const noOa = !oa || /not in dropbox|missing/i.test(String(oa.Status || ''));
    if (!v.equity || !(v.pref_tiers || []).length) {
      add('terms', 'Agreement', 'info', (v.agreement_terms || {}).structure === 'tenant_in_common'
        ? 'Tenant-in-common owners paid directly at the property — no JV waterfall or AMF to test.'
        : 'No agreement terms on file — nothing to test payments against.');
      return out;
    }
    if (noOa) add('terms', 'Agreement', 'warn', 'Operating agreement not on file — checks below use the checklist\'s terms (2% AMF, standard waterfall). Chase the executed copy.');
    if (v.agreement_terms && v.agreement_terms.discrepancy) add('disc', 'Checklist vs OA', 'flag', esc(v.agreement_terms.discrepancy));
    const rows = rowsFor(v);
    const lastAct = rows.filter((r) => r.entry_type !== 'contribution').map((r) => ym(r.period)).sort().pop();
    // a. AMF — monthly payment of the OA amount (quarterly-calculated fees paid monthly at ¼ ÷ 3 are fine)
    const amfFixed = v.slug === 'fm-kemble-crown' ? 110000 / 12 : null;
    const exp = amfFixed || (v.amf_pct ? Number(v.equity) * Number(v.amf_pct) / 12 : 0);
    if (!exp) add('amf', 'Asset mgmt fee', 'ok', 'No AMF under the agreement — none recorded' + (rows.some((r) => r.entry_type === 'amf_paid') ? ' (but AMF rows exist — check)' : '') + '.');
    else if (v.closing_date) {
      const start = addMonths(ym(v.closing_date), 1), cur = ym(today());
      const paidBy = {}; rows.filter((r) => r.entry_type === 'amf_paid').forEach((r) => { const m = ym(r.period); paidBy[m] = (paidBy[m] || 0) + Number(r.amount); });
      let stop = paidBy[cur] ? cur : addMonths(cur, -1);
      const suspended = v.status === 'suspended' && lastAct && lastAct < stop;
      const susStop = stop;
      if (suspended) stop = lastAct;
      const months = []; for (let m = start; m <= stop; m = addMonths(m, 1)) months.push(m);
      let exact = 0, short = 0, over = 0, none = 0, expT = 0, paidT = 0;
      for (const m of months) { const p = paidBy[m] || 0; expT += exp; paidT += p; if (!p) none++; else if (Math.abs(p - exp) <= 1) exact++; else if (p < exp) short++; else over++; }
      const varT = paidT - expT;
      const basis = amfFixed ? 'fixed $110K/yr (§3.4(a))' : `${pct(v.amf_pct, 2)} × ${money(v.equity, c)}`;
      if (!months.length) add('amf', 'Asset mgmt fee', 'info', `${full(exp, c)}/mo (${basis}) — first month not due yet (closed ${fmtDate(v.closing_date)}, paid in arrears).`);
      else {
        const tied = Math.abs(varT) <= Math.max(1, months.length);
        const st = tied ? 'ok' : Math.abs(varT) <= exp * 0.05 ? 'warn' : 'flag';
        const parts = [`${exact} exact`]; if (short) parts.push(`${short} short`); if (over) parts.push(`${over} over`); if (none) parts.push(`${none} not paid`);
        add('amf', 'Asset mgmt fee', st, `Expected ${full(exp, c)}/mo (${basis}) for ${months.length} months ${monthLabel(start)}–${monthLabel(stop)}: ${parts.join(' · ')}. Paid ${money(paidT, c)} vs ${money(expT, c)} — ${Math.abs(varT) < 1 ? 'ties' : (varT < 0 ? 'under' : 'over') + ' by ' + money(Math.abs(varT), c)}${tied && (short || over || none) ? ' (timing differs month to month — catch-up payments — but the total ties)' : ''}.`);
      }
      if (suspended) {
        let n = 0; for (let m = addMonths(stop, 1); m <= susStop; m = addMonths(m, 1)) n++;
        if (n) add('amf_s', 'AMF while suspended', 'warn', `No payments since ${monthLabel(stop)}. Under the OA the AMF keeps accruing at ${full(exp, c)}/mo — ${n} months = ${money(n * exp, c)} — unless it was waived or deferred. Confirm which.`);
      }
    }
    // b/c. Waterfall position
    const w = runWaterfall(v), s = stats(v);
    const t1 = w.tiers[0] || { h: 0, gp: 0 };
    const lpPaid = rows.filter((r) => INV_TYPES.includes(r.entry_type)).reduce((a, r) => a + Number(r.amount), 0);
    if (t1.h > 0) {
      const unpaid = Math.max(0, (w.bal[0] || 0) - s.unreturned);
      // recurring distributions over the last 12 completed months (capital events and return of capital excluded)
      const lastM = addMonths(ym(today()), -1), fromM = addMonths(lastM, -11);
      const rec = rows.filter((r) => r.entry_type === 'distribution' && ym(r.period) >= fromM && ym(r.period) <= lastM).reduce((a, r) => a + Number(r.amount), 0);
      const capEv = rows.filter((r) => r.entry_type === 'capital_event' && ym(r.period) >= fromM).reduce((a, r) => a + Number(r.amount), 0);
      const yld = s.unreturned > 0 ? rec / s.unreturned : 0;
      const need = t1.h * s.unreturned / 12, have = rec / 12;
      const st = !lpPaid ? 'info' : yld >= t1.h - 0.0005 ? 'ok' : unpaid > 1 ? 'warn' : 'info';
      const tail = have >= need - 1 ? `Hurdle covered${unpaid > 1 ? `; ${money(unpaid, c)} of pref from earlier periods still unpaid` : ''}.`
        : unpaid > 1 ? `Short ${full(need - have, c)}/mo of the hurdle; unpaid pref accrued ${money(unpaid, c)} — it rolls forward and is paid before any promote.`
        : `Short ${full(need - have, c)}/mo this year, but earlier distributions above the hurdle cover it — no unpaid pref to date.`;
      add('pref', 'Pref coverage', st, !lpPaid
        ? `No distributions yet. ${pct(t1.h, 0)} pref accruing — ${money(unpaid, c)} to date.`
        : `Recurring distributions ${monthLabel(fromM)}–${monthLabel(lastM)} paid ${pct(yld)} on ${money(s.unreturned, c)} unreturned capital vs the ${pct(t1.h, 0)} tier-1 hurdle${capEv ? ` (plus ${money(capEv, c)} capital event)` : ''}. ${tail}`);
    } else {
      const back = Math.min(s.capital, s.capital - (w.bal[0] || 0));
      add('pref', 'Capital return', 'info', `No pref hurdle — ${money(back, c)} of ${money(s.capital, c)} capital back (${pct(s.capital ? back / s.capital : 0, 0)}); ${money(w.bal[0] || 0, c)} to go before the ${Math.round((1 - w.after) * 100)}/${Math.round(w.after * 100)} split.`);
    }
    // Promote guard
    const firstGp = w.tiers.findIndex((t) => t.gp > 0);
    const gpCleared = firstGp < 0 ? w.tiers.every((t, i) => (w.bal[i] || 0) < 1) : w.tiers.slice(0, firstGp).every((t, i) => (w.bal[i] || 0) < 1);
    const upside = _A.filter((a) => !a.ignored && /upside/i.test(a.dist_types || '') && (v.appfolio_names || []).some((x) => x.toLowerCase() === String(a.investment).toLowerCase()));
    const gpPct = firstGp < 0 ? w.after : w.tiers[firstGp].gp;
    if (!gpCleared) {
      const gate = w.tiers[firstGp < 0 ? w.tiers.length - 1 : Math.max(0, firstGp - 1)] || { h: 0 };
      const msg = `LP hasn't cleared ${gate.h > 0 ? `the ${pct(gate.h, 0)} tier` : 'its capital'} — no ${Math.round(gpPct * 100)}% promote is due to First Mile yet.`;
      if (upside.length) add('promote', 'Promote guard', 'flag', `${msg} AppFolio labels ${upside.length} batch${upside.length > 1 ? 'es' : ''} (${money(upside.reduce((a, x) => a + Number(x.amount), 0), c)}) “Upside” — confirm those are investor distributions, not GP promote.`);
      else add('promote', 'Promote guard', 'ok', `${msg} None recorded.`);
    } else add('promote', 'Promote guard', 'warn', `LP has cleared the hurdle — GP promote of ${money(w.gp, c)} is due on the cash to date under the OA. Confirm it's being paid and recorded.`);
    // Crown: payments before capital is back are return of capital (§5.2)
    if (v.slug === 'fm-kemble-crown') {
      const dist = rows.filter((r) => r.entry_type === 'distribution').reduce((a, r) => a + Number(r.amount), 0);
      if (dist && s.unreturned > 1) add('roc', 'Distribution type', 'flag', `§5.2 sends 100% to Balfin until its ${money(s.capital, c)} is returned, so the ${money(dist, c)} recorded as “distribution” is return of capital under the OA. Re-type those ledger rows (unreturned capital then reads ${money(s.capital - dist, c)}), and FMC's 10% starts only after.`);
    }
    // d. Distribution cadence vs the OA
    const ft = String((oa && oa.Distributions) || '');
    const every = /monthly/i.test(ft) ? 1 : /quarterly/i.test(ft) ? 3 : null;
    if (every && v.status === 'active') {
      const dm = [...new Set(rows.filter((r) => INV_TYPES.includes(r.entry_type)).map((r) => ym(r.period)))].sort();
      if (!dm.length) { if (addMonths(ym(v.closing_date || today()), every) < ym(today())) add('cad', 'Distribution cadence', 'warn', `OA: “${esc(ft)}” — none recorded yet.`); }
      else {
        const from = addMonths(ym(today()), -12); let gap = 0, prev = dm.find((m) => m >= from) || dm[dm.length - 1];
        for (const m of dm.filter((x) => x >= from)) { let g = 0; for (let x = prev; x < m; x = addMonths(x, 1)) g++; gap = Math.max(gap, g - 1); prev = m; }
        let since = 0; for (let x = dm[dm.length - 1]; x < addMonths(ym(today()), -1); x = addMonths(x, 1)) since++;
        const st = Math.max(gap, since) >= every ? 'warn' : 'ok';
        add('cad', 'Distribution cadence', st, `OA: “${esc(ft)}”. Last 12 months: ${st === 'ok' ? 'no gaps' : `longest gap ${Math.max(gap, since)} month${Math.max(gap, since) > 1 ? 's' : ''}`} · last paid ${monthLabel(dm[dm.length - 1])}.`);
      }
    }
    return out;
  }
  function _termsList() { return _ordered(_V.filter((v) => v.kind === 'equity_jv')).map((v) => ({ v, checks: _termsCheck(v) })); }
  function _termsCardHTML(checks) {
    return `<div class="iw-tc">${checks.map((k) => `<div class="iw-tc-row"><div>${pill(TC_ST[k.state][0], TC_ST[k.state][1])}</div><div><b>${k.label}</b> — ${k.text}</div></div>`).join('')}</div>`;
  }
  function _termsHTML() {
    const L = _termsList();
    const n = (st) => L.reduce((a, x) => a + x.checks.filter((k) => k.state === st).length, 0);
    return `<div class="iw-kpis" style="margin-top:16px">
        <div class="iw-kpi"><div class="v">${L.length}</div><div class="l">Equity JVs checked</div></div>
        <div class="iw-kpi ${n('flag') ? 'warn' : ''}"><div class="v">${n('flag')}</div><div class="l">To check</div><div class="s">payments that don't match the OA</div></div>
        <div class="iw-kpi"><div class="v">${n('warn')}</div><div class="l">To watch</div><div class="s">pref shortfalls, suspended AMF, missing OA</div></div>
        <div class="iw-kpi"><div class="v">${n('ok')}</div><div class="l">Tie to the OA</div></div>
      </div>
      <div class="iw-note">Each JV's ledger is tested against its operating agreement: AMF each month vs the OA rate on committed capital, distributions vs the tier-1 pref, whether any promote can be due yet (and AppFolio rows labelled “Upside”), and distribution frequency. Pref shortfalls aren't defaults — unpaid pref accrues and is paid before any promote.</div>
      ${L.map(({ v, checks }) => `<div class="iw-section"><span><a href="javascript:void 0" onclick="iwOpen('${v.id}')" style="color:inherit">${esc(v.name)}</a>${v.status !== 'active' ? ' · ' + esc(v.status) : ''}</span></div>${_termsCardHTML(checks)}`).join('')}`;
  }
  const _termsFlags = () => _termsList().reduce((a, x) => a + x.checks.filter((k) => k.state === 'flag').length, 0);

  function _chartHTML(v) {
    const months = []; for (let i = 23; i >= 0; i--) months.push(addMonths(ym(today()), -i));
    const vals = months.map((m) => {
      const rs = _L.filter((r) => r.vehicle_id === v.id && ym(r.period) === m);
      return { m, inv: rs.filter((r) => INV_TYPES.includes(r.entry_type) && r.entry_type !== 'principal_paydown' && r.entry_type !== 'return_of_capital').reduce((a, r) => a + Number(r.amount), 0), fee: rs.filter((r) => r.entry_type === 'amf_paid' || r.entry_type === 'third_party_paid').reduce((a, r) => a + Number(r.amount), 0), sch: rs.some((r) => r.status === 'scheduled') };
    });
    const max = Math.max(1, ...vals.map((x) => x.inv + x.fee));
    if (max <= 1) return '';
    const W = 920, H = 170, pad = 28, bw = (W - pad) / months.length;
    const bars = vals.map((x, i) => {
      const h1 = (x.inv / max) * (H - 34), h2 = (x.fee / max) * (H - 34), xx = pad + i * bw + 3;
      return `<g><title>${monthLabel(x.m)}: investors ${full(x.inv, v.currency)}${x.fee ? ' · fees ' + full(x.fee, v.currency) : ''}${x.sch ? ' (scheduled)' : ''}</title>
        <rect class="bar" x="${xx}" y="${H - 20 - h1}" width="${bw - 6}" height="${h1}" rx="2" ${x.sch ? 'opacity=".35"' : ''}/>
        <rect class="bar2" x="${xx}" y="${H - 20 - h1 - h2}" width="${bw - 6}" height="${h2}" rx="2"/>
        ${i % 3 === 0 ? `<text x="${xx + (bw - 6) / 2}" y="${H - 5}" font-size="10" text-anchor="middle" fill="#64748b">${monthLabel(x.m)}</text>` : ''}</g>`;
    }).join('');
    return `<div class="iw-card"><h4>Monthly payments — last 24 months <span class="iw-sub" style="font-weight:400">· green = to investors · grey = AMF / Ring split</span></h4>
      <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Monthly payments chart"><text x="0" y="12" font-size="10" fill="#94a3b8">${money(max, v.currency)}</text><line x1="${pad}" x2="${W}" y1="${H - 20}" y2="${H - 20}" stroke="#e2e8f0"/>${bars}</svg></div>`;
  }

  function _waterfallHTML(v, s) {
    const c = v.currency;
    const w = runWaterfall(v);
    const ex = _exit[v.id] || { proceeds: '', date: v.end_date || today() };
    const hyp = ex.proceeds ? runWaterfall(v, { proceeds: Number(ex.proceeds), date: ex.date }) : null;
    const tierRow = (label, t, i, res) => `<tr><td>${label}</td><td>${t ? (t.h ? pct(t.h, 1) + ' IRR' : 'Capital back') : '—'}</td><td>${t ? Math.round((1 - t.gp) * 100) + ' / ' + Math.round(t.gp * 100) : Math.round((1 - res.after) * 100) + ' / ' + Math.round(res.after * 100)}</td>
      <td class="num">${t ? full(res.bal[i], c) : '—'}</td><td class="num">${full(t ? res.tierPaid[i].lp : res.afterPaid.lp, c)}</td><td class="num">${full(t ? res.tierPaid[i].gp : res.afterPaid.gp, c)}</td></tr>`;
    const table = (res) => `<div class="iw-scroll"><table class="iw-t"><thead><tr><th>Tier</th><th>Hurdle</th><th>LP / GP split</th><th class="num">LP balance to clear (as of ${fmtDate(res.asOf)})</th><th class="num">Paid to LP</th><th class="num">GP promote</th></tr></thead><tbody>
      ${res.tiers.map((t, i) => tierRow('Tier ' + (i + 1), t, i, res)).join('')}${tierRow('Thereafter', null, -1, res)}
      <tr class="tot"><td colspan="4">Total</td><td class="num">${full(res.lpOut, c)}</td><td class="num">${full(res.gp, c)}</td></tr></tbody></table></div>`;
    return `<div class="iw-kpis">
        <div class="iw-kpi"><div class="v">${full(w.lpIn, c)}</div><div class="l">LP capital in</div></div>
        <div class="iw-kpi"><div class="v">${full(w.lpOut, c)}</div><div class="l">LP cash out to date</div></div>
        <div class="iw-kpi"><div class="v">${w.em != null ? w.em.toFixed(2) + 'x' : '—'}</div><div class="l">LP multiple to date</div></div>
        <div class="iw-kpi"><div class="v">${full(w.bal[0] || 0, c)}</div><div class="l">Tier 1 balance (capital + pref)</div><div class="s">what an exit must pay LPs before promote</div></div>
      </div>
      <div class="iw-section"><span>Waterfall to date (actual cash flows)</span></div>${table(w)}
      <div class="iw-section"><span>Hypothetical exit</span></div>
      <div class="iw-card"><div class="iw-actions">
        <label class="iw-sub">Net proceeds to equity <input class="iw-input" id="iwExitAmt" type="number" step="1000" value="${esc(ex.proceeds)}" placeholder="e.g. 40000000"></label>
        <label class="iw-sub">Exit date <input class="iw-input" id="iwExitDate" type="date" value="${esc(ex.date)}"></label>
        <button class="iw-btn primary" onclick="iwRunExit('${v.id}')">Run waterfall</button>
        ${v.end_date ? `<span class="iw-sub">Projected sale date in tracker: ${fmtDate(v.end_date)}</span>` : ''}</div>
        ${hyp ? `<div class="iw-kpis"><div class="iw-kpi"><div class="v">${full(hyp.lpOut - w.lpOut, c)}</div><div class="l">To LPs at exit</div></div>
          <div class="iw-kpi"><div class="v">${full(hyp.gp - w.gp, c)}</div><div class="l">GP promote at exit</div></div>
          <div class="iw-kpi"><div class="v">${pct(hyp.lpIrr)}</div><div class="l">LP IRR (life of deal)</div></div>
          <div class="iw-kpi"><div class="v">${hyp.em != null ? hyp.em.toFixed(2) + 'x' : '—'}</div><div class="l">LP multiple</div></div></div>${table(hyp)}` : '<div class="iw-sub" style="margin-top:10px">Enter net sale / refi proceeds available to equity to see the split between LPs and the GP promote.</div>'}
      </div>
      <div class="iw-note">Method: each tier's LP balance compounds annually at its hurdle (actual/365) from each contribution date, is reduced by every LP distribution, and cash is split at the tier's LP/GP ratio until the balance is cleared — the same IRR-hurdle logic as the Distro Checklist tabs. Contributions default to the closing-date equity when none are recorded. Check each deal's operating agreement (Agreement tab) for catch-ups or investor classes this engine doesn't model.</div>`;
  }

  function _posHTML(v) {
    const pos = _P.filter((p) => p.vehicle_id === v.id);
    const invRows = _L.filter((r) => r.vehicle_id === v.id && r.status === 'actual' && INV_TYPES.includes(r.entry_type));
    const vehicleLevel = invRows.filter((r) => !r.investor_id).reduce((a, r) => a + Number(r.amount), 0);
    if (!pos.length) return `<div class="iw-empty" style="margin-top:18px">No investor roster loaded for this vehicle yet.<br><span class="iw-sub">Payments are tracked at the vehicle level. Add investors to allocate them pro rata.</span><div style="margin-top:12px"><button class="iw-btn primary" onclick="iwEditPosition('${v.id}')">+ Add investor</button></div></div>`;
    const tot = pos.filter((p) => p.status !== 'replaced').reduce((a, p) => a + Number(p.commitment), 0);
    return `<div class="iw-section"><span>Investors (${pos.length})</span><span><button class="iw-btn small" onclick="iwEditPosition('${v.id}')">+ Add investor</button></span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Investor</th><th class="num">Commitment</th>${v.currency !== 'USD' ? '<th class="num">USD funded</th>' : ''}<th class="num">Share</th><th class="num">Rate</th><th>Wired</th><th class="num">Received</th><th class="num">Last</th><th></th></tr></thead><tbody>
      ${pos.map((p) => { const i = iById(p.investor_id); const sh = _share(v, p);
        const own = invRows.filter((r) => r.investor_id === p.investor_id).reduce((a, r) => a + Number(r.amount), 0);
        const alloc = sh != null ? vehicleLevel * sh : 0;
        const last = invRows.filter((r) => r.investor_id === p.investor_id || !r.investor_id).map((r) => r.period).sort().pop();
        return `<tr class="${p.status !== 'active' ? 'muted' : ''}"><td><div class="iw-name">${esc(i?.name)}</div><div class="iw-sub">${esc(i?.contact_name || '')}${p.notes ? (i?.contact_name ? ' · ' : '') + esc(p.notes) : ''}${p.status !== 'active' ? ' · ' + esc(p.status) : ''}</div></td>
          <td class="num">${full(Number(p.commitment), p.currency)}</td>${v.currency !== 'USD' ? `<td class="num">${money(Number(p.usd_amount))}</td>` : ''}<td class="num">${sh != null ? (sh * 100).toFixed(2) + '%' : '—'}</td><td class="num">${p.rate ? pct(Number(p.rate), 1) : '—'}</td><td>${fmtDate(p.wire_date)}</td>
          <td class="num">${full(own + alloc, v.currency)}${alloc ? '<div class="iw-sub">pro rata</div>' : ''}</td><td class="num">${last ? monthLabel(ym(last)) : '—'}</td>
          <td class="num"><button class="iw-btn small" onclick="iwEditPosition('${v.id}','${p.id}')">Edit</button></td></tr>`; }).join('')}
      <tr class="tot"><td>Total</td><td class="num">${full(tot, v.currency)}</td>${v.currency !== 'USD' ? `<td class="num">${money(pos.filter((p) => p.status !== 'replaced').reduce((a, p) => a + Number(p.usd_amount || 0), 0))}</td>` : ''}<td colspan="6"></td></tr></tbody></table></div>
      ${v.equity && Math.abs(tot - Number(v.equity)) > 1 ? `<div class="iw-warn">Roster totals ${full(tot, v.currency)} but the vehicle's capital is ${full(Number(v.equity), v.currency)} — the roster may be partial.</div>` : ''}`;
  }

  function _ledgerHTML(v) {
    const rows = _L.filter((r) => r.vehicle_id === v.id && (_ledgerFilter === 'all' || (_ledgerFilter === 'investors' ? INV_TYPES.includes(r.entry_type) : _ledgerFilter === 'fees' ? ['amf_paid', 'third_party_paid'].includes(r.entry_type) : _ledgerFilter === 'scheduled' ? r.status === 'scheduled' : r.entry_type === 'contribution')))
      .sort((a, b) => (a.period < b.period ? 1 : a.period > b.period ? -1 : 0));
    const chips = [['all', 'All'], ['investors', 'To investors'], ['fees', 'AMF & splits'], ['capital', 'Contributions'], ['scheduled', 'Scheduled']];
    return `<div style="margin-top:14px">${chips.map(([k, l]) => `<button class="iw-chip ${_ledgerFilter === k ? 'on' : ''}" onclick="iwLedgerFilter('${k}')">${l}</button>`).join('')}</div>
      ${rows.length ? `<div class="iw-scroll"><table class="iw-t"><thead><tr><th>Period</th><th>Paid</th><th>Type</th><th>Investor</th><th class="num">Amount</th>${v.currency !== 'USD' ? '<th class="num">FX</th><th class="num">USD</th>' : ''}<th>Note</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.status === 'scheduled' ? 'sched' : ''}"><td>${fmtDate(r.period)}</td><td>${r.paid_date ? fmtDate(r.paid_date) : ''}</td><td>${esc(TYPES[r.entry_type]?.short || r.entry_type)}${r.status === 'scheduled' ? ' <span class="iw-sub">(scheduled)</span>' : ''}</td>
        <td>${r.investor_id ? esc(iById(r.investor_id)?.name || '') : '<span class="iw-sub">vehicle</span>'}</td><td class="num">${full(Number(r.amount), r.currency)}</td>
        ${v.currency !== 'USD' ? `<td class="num">${r.fx_rate ? Number(r.fx_rate).toFixed(2) : ''}</td><td class="num">${r.usd_amount ? money(Number(r.usd_amount)) : ''}</td>` : ''}
        <td class="iw-sub">${esc(r.note || '')}${r.source && !r.source.startsWith('import') ? ' · ' + esc(r.created_by || r.source) : ''}</td>
        <td class="num" style="white-space:nowrap">${r.status === 'scheduled' ? `<button class="iw-btn small" onclick="iwMarkPaid('${r.id}')">Mark paid</button> ` : ''}<button class="iw-btn small danger" onclick="iwDeleteRow('${r.id}')" title="Delete">✕</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="iw-empty">No rows for this filter.</div>'}`;
  }

  function _agreementHTML(v) {
    const oa = (v.agreement_terms || {}).oa;
    return `<div class="iw-grid2" style="margin-top:16px">
      <div class="iw-card"><h4>Terms used by this module</h4><dl class="iw-dl">${_termRows(v).map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl></div>
      <div class="iw-card"><h4>From the operating / loan agreement</h4>${oa ? `<dl class="iw-dl">${Object.entries(oa).map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(typeof b === 'string' ? b : JSON.stringify(b))}</dd>`).join('')}</dl>` : `<div class="iw-sub">${v.agreement_ref ? esc(v.agreement_ref) : 'No agreement summary on file yet.'}</div>`}
        ${(v.agreement_terms || {}).discrepancy ? `<div class="iw-warn">${esc(v.agreement_terms.discrepancy)}</div>` : ''}</div></div>`;
  }

  function _fundModelHTML(v) {
    const p = (v.agreement_terms || {}).projection;
    if (!p) return '<div class="iw-empty">No projection loaded.</div>';
    const names = Object.keys(p.operating);
    const tot = p.years.map((_, i) => names.reduce((a, n) => a + (p.operating[n][i] || 0) + (p.capital_events[n][i] || 0), 0));
    const eq = Object.values(p.equity).reduce((a, b) => a + b, 0);
    const flows = [{ d: '2027-01-01', a: -eq }, ...tot.map((a, i) => ({ d: `${2027 + i + 1}-01-01`, a }))];
    const irr = xirr(flows);
    return `<div class="iw-kpis"><div class="iw-kpi"><div class="v">${money(eq)}</div><div class="l">Blended equity</div></div>
      <div class="iw-kpi"><div class="v">${pct(irr)}</div><div class="l">Projected IRR</div><div class="s">model: ${pct(p.model_irr)}</div></div>
      <div class="iw-kpi"><div class="v">${(tot.reduce((a, b) => a + b, 0) / eq).toFixed(2)}x</div><div class="l">Equity multiple</div><div class="s">model: ${p.model_em ? p.model_em.toFixed(2) + 'x' : '—'}</div></div>
      <div class="iw-kpi"><div class="v">${pct(p.model_avg_coc)}</div><div class="l">Avg cash-on-cash</div></div></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th></th><th class="num">Equity</th>${p.years.map((y) => `<th class="num">Year ${y}</th>`).join('')}</tr></thead><tbody>
      ${names.map((n) => `<tr><td>${esc(n)} — operating</td><td class="num">${money(p.equity[n])}</td>${p.operating[n].map((x) => `<td class="num">${x ? money(x) : '—'}</td>`).join('')}</tr>
        <tr><td>${esc(n)} — capital event</td><td></td>${p.capital_events[n].map((x) => `<td class="num">${x ? money(x) : '—'}</td>`).join('')}</tr>`).join('')}
      <tr class="tot"><td>Total cash flow</td><td class="num">${money(-eq)}</td>${tot.map((x) => `<td class="num">${money(x)}</td>`).join('')}</tr></tbody></table></div>
      <div class="iw-note">${esc(v.notes || '')} Projected IRR here assumes annual year-end flows; the workbook's figure may use different timing.</div>`;
  }

  // ── AppFolio IM distribution batches: import + reconcile ──
  // Export: app.appfolioim.com/1mprop → Distributions → Distribution Batches → CSV
  // (Date, Effective Date, Investment, Period, Description, Source, Type, Amount).
  // A batch total = investor distributions + FM's fee for that investment/month, so it is
  // compared to the ledger's investor-facing rows (distribution / ROC / capital event) plus AMF.
  const AF_DIST = ['distribution', 'return_of_capital', 'capital_event'];
  const AF_MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function _csvParse(text) {   // RFC-4180: quoted fields may hold commas, quotes and newlines
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
      else f += c;
    }
    row.push(f); if (row.some((x) => x.trim() !== '')) rows.push(row);
    return rows;
  }
  function _afDate(s) {   // 11/24/26 or 11/24/2026 → 2026-11-24
    const m = String(s || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); if (!m) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  function _afPeriod(s, fallback) {   // "Nov 2026" → 2026-11-01
    const m = String(s || '').trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
    if (m && AF_MON[m[1].toLowerCase()]) return `${m[2]}-${String(AF_MON[m[1].toLowerCase()]).padStart(2, '0')}-01`;
    return fallback ? fallback.slice(0, 7) + '-01' : null;
  }
  function _afParse(text) {
    const rows = _csvParse(text.replace(/^﻿/, ''));
    if (!rows.length) throw new Error('The file is empty');
    const h = rows[0].map((x) => x.trim().toLowerCase());
    const col = (name) => h.indexOf(name);
    const need = ['date', 'investment', 'amount'];
    for (const k of need) if (col(k) < 0) throw new Error(`Not an AppFolio Distribution Batches export — no "${k}" column`);
    return rows.slice(1).map((r) => {
      const get = (k) => (col(k) >= 0 ? (r[col(k)] || '').trim() : '');
      const batch_date = _afDate(get('date'));
      const amount = Number(get('amount').replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
      if (!batch_date || !get('investment') || isNaN(amount)) return null;
      return { batch_date, effective_date: _afDate(get('effective date')), investment: get('investment'), period: _afPeriod(get('period'), batch_date),
        description: get('description'), source_type: get('source') || null, dist_types: get('type').split(/\s*\n\s*/).filter(Boolean).join(', ') || null, amount };
    }).filter(Boolean);
  }
  const _afVehicle = (inv) => _V.find((v) => (v.appfolio_names || []).some((x) => x.toLowerCase() === String(inv).toLowerCase()));
  const _afIgnored = (inv) => _A.some((a) => a.investment === inv && a.ignored);

  // Group batches by vehicle + month and compare with the ledger.
  function _afRecon() {
    const groups = {}, unmapped = {};
    for (const a of _A) {
      if (a.ignored) continue;
      const v = _afVehicle(a.investment);
      if (!v) { (unmapped[a.investment] = unmapped[a.investment] || []).push(a); continue; }
      const k = v.id + '|' + ym(a.period);
      (groups[k] = groups[k] || { v, month: ym(a.period), batches: [] }).batches.push(a);
    }
    const rows = Object.values(groups).map((g) => {
      const led = _L.filter((r) => r.vehicle_id === g.v.id && ym(r.period) === g.month && r.status === 'actual');
      const dist = led.filter((r) => AF_DIST.includes(r.entry_type)).reduce((s, r) => s + Number(r.amount), 0);
      const amf = led.filter((r) => r.entry_type === 'amf_paid').reduce((s, r) => s + Number(r.amount), 0);
      const af = g.batches.reduce((s, a) => s + Number(a.amount), 0);
      const tol = Math.max(1, af * 0.0005);
      let state, diff;
      if (!led.length || dist + amf === 0) { state = 'missing'; diff = af; }
      else if (Math.abs(af - (dist + amf)) <= tol) { state = Math.abs(af - (dist + amf)) < 0.01 ? 'match' : 'close'; diff = af - (dist + amf); }
      else if (amf && Math.abs(af - dist) <= tol) { state = 'match_dist'; diff = af - dist; }
      else { state = 'diff'; diff = af - (dist + amf); }
      const paidDate = g.batches.map((a) => a.batch_date).sort()[0];
      const unpaidDates = led.filter((r) => !r.paid_date && (AF_DIST.includes(r.entry_type) || (r.entry_type === 'amf_paid' && state !== 'match_dist'))).length;
      return { ...g, af, dist, amf, diff, state, paidDate, unpaidDates };
    }).sort((a, b) => (a.month === b.month ? a.v.name.localeCompare(b.v.name) : a.month < b.month ? 1 : -1));
    // Ledger months inside the imported date range with no AppFolio batch (mapped vehicles only)
    const months = _A.map((a) => ym(a.period)).sort();
    const notInAf = [];
    if (months.length) {
      const lo = months[0], hi = months[months.length - 1];
      for (const v of _V.filter((x) => (x.appfolio_names || []).length)) {
        const seen = new Set(rows.filter((r) => r.v.id === v.id).map((r) => r.month));
        const mm = new Set(_L.filter((r) => r.vehicle_id === v.id && r.status === 'actual' && (AF_DIST.includes(r.entry_type) || r.entry_type === 'amf_paid') && ym(r.period) >= lo && ym(r.period) <= hi).map((r) => ym(r.period)));
        for (const m of mm) if (!seen.has(m)) notInAf.push({ v, month: m, amount: _L.filter((r) => r.vehicle_id === v.id && ym(r.period) === m && r.status === 'actual' && (AF_DIST.includes(r.entry_type) || r.entry_type === 'amf_paid')).reduce((s, r) => s + Number(r.amount), 0) });
      }
    }
    const open = rows.filter((r) => r.state === 'missing' || r.state === 'diff').length + Object.keys(unmapped).length;
    return { rows, unmapped, notInAf, open };
  }

  // Property-level roll-ups: AppFolio pays a property's top-line distribution, part of it to an
  // intermediate FM entity that pays the internal JVs, the rest to tenant-in-common owners (+ FMC's AMF on them).
  // Those top-line / intermediate investments are marked "not tracked" so they aren't counted twice; this ties them out.
  const AF_ROLLUPS = [{ property: '340 Mt Kemble', top: '340 Mt Kemble', mid: 'FM 340 Kemble LLC', tic: '340-mk-tic' }];
  function _afRollups() {
    const sumOf = (pred) => _A.filter(pred).reduce((s, a) => s + Number(a.amount), 0);
    const eqi = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    return AF_ROLLUPS.map((cfg) => {
      const tic = _V.find((v) => v.slug === cfg.tic);
      const jvs = _V.filter((v) => v.property_name === cfg.property && v.kind === 'equity_jv' && v.slug !== cfg.tic && (v.appfolio_names || []).length);
      const inVeh = (a, vs) => vs.some((v) => (v.appfolio_names || []).some((x) => eqi(x, a.investment)));
      const months = [...new Set(_A.filter((a) => eqi(a.investment, cfg.top) || eqi(a.investment, cfg.mid) || inVeh(a, jvs) || (tic && inVeh(a, [tic]))).map((a) => ym(a.period)))].sort().reverse();
      const rows = months.map((m) => {
        const inM = (a) => ym(a.period) === m;
        const top = sumOf((a) => inM(a) && eqi(a.investment, cfg.top));
        const mid = sumOf((a) => inM(a) && eqi(a.investment, cfg.mid));
        const jv = sumOf((a) => inM(a) && !a.ignored && inVeh(a, jvs));
        const ticAf = tic ? sumOf((a) => inM(a) && !a.ignored && inVeh(a, [tic])) : 0;
        return { m, top, mid, ticSide: top - mid, ticAf, ticOther: top - mid - ticAf, jv, midGap: mid - jv };
      });
      return { cfg, jvs, tic, rows };
    }).filter((r) => r.rows.length);
  }

  function _afHTML() {
    if (!_A.length) return `<div class="iw-empty" style="margin-top:18px">No AppFolio batches imported yet.<br><br>
      In AppFolio Investment Manager open <b>Distributions → Distribution Batches</b>, export the list as CSV, then
      <button class="iw-btn small" onclick="iwAfPick()">⬆ Upload the CSV</button></div>`;
    const R = _afRecon();
    const ST = { match: ['Matches', '#059669'], close: ['Matches (rounding)', '#10b981'], match_dist: ['Matches distributions', '#0ea5e9'], diff: ['Different', '#dc2626'], missing: ['Not in ledger', '#d97706'] };
    const lastImp = _A.map((a) => a.imported_at).sort().pop();
    const range = _A.map((a) => a.batch_date).sort();
    const tot = R.rows.reduce((s, r) => s + r.af, 0) + Object.values(R.unmapped).flat().reduce((s, a) => s + Number(a.amount), 0);
    const unpaid = R.rows.filter((r) => ['match', 'close', 'match_dist'].includes(r.state) && r.unpaidDates).length;
    return `
      <div class="iw-kpis">
        <div class="iw-kpi"><div class="v">${_A.length}</div><div class="l">Batches imported</div><div class="s">${fmtDate(range[0])} – ${fmtDate(range[range.length - 1])}</div></div>
        <div class="iw-kpi"><div class="v">${money(tot)}</div><div class="l">Paid through AppFolio</div><div class="s">excl. investments marked not tracked</div></div>
        <div class="iw-kpi"><div class="v">${R.rows.filter((r) => ['match', 'close', 'match_dist'].includes(r.state)).length} / ${R.rows.length}</div><div class="l">Months that tie out</div></div>
        <div class="iw-kpi ${R.open ? 'warn' : ''}"><div class="v">${R.open}</div><div class="l">Need a look</div><div class="s">differences, missing rows, unmapped investments</div></div>
      </div>
      <div class="iw-actions" style="margin-bottom:8px">
        <button class="iw-btn primary" onclick="iwAfPick()">⬆ Upload newer CSV</button>
        ${unpaid ? `<button class="iw-btn" onclick="iwAfApplyDates()">Set paid dates on ${unpaid} matched month${unpaid > 1 ? 's' : ''}</button>` : ''}
        <span class="iw-sub">Last import ${fmtDate(lastImp)}. Re-uploading the same file skips batches already loaded.</span>
      </div>
      ${Object.keys(R.unmapped).length ? `<div class="iw-section"><span>AppFolio investments not linked to a vehicle</span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>AppFolio investment</th><th class="num">Batches</th><th class="num">Total</th><th>Months</th><th>Type</th><th></th></tr></thead><tbody>
      ${Object.entries(R.unmapped).map(([inv, bs]) => `<tr><td class="iw-name">${esc(inv)}</td><td class="num">${bs.length}</td><td class="num">${full(bs.reduce((s, a) => s + Number(a.amount), 0))}</td>
        <td class="iw-sub">${[...new Set(bs.map((a) => monthLabel(ym(a.period))))].join(', ')}</td><td class="iw-sub">${esc([...new Set(bs.map((a) => a.dist_types).filter(Boolean))].join(' · '))}</td>
        <td class="num"><button class="iw-btn small" onclick="iwAfMap(${esc(JSON.stringify(inv))})">Link to vehicle…</button></td></tr>`).join('')}
      </tbody></table></div>` : ''}
      ${_afRollups().map((g) => `<div class="iw-section"><span>${esc(g.cfg.property)} — top-line distribution tie-out</span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Month</th><th class="num">${esc(g.cfg.top)} (top line)</th><th class="num">→ ${esc(g.cfg.mid)}</th><th class="num">→ TIC side</th><th class="num">TIC paid in AppFolio</th><th class="num">Other TICs + FMC AMF</th><th class="num">${g.jvs.length} internal JVs paid</th><th class="num">→ First Mile Capital LLC<div class="iw-sub">sponsor share = ${esc(g.cfg.mid)} − JVs</div></th></tr></thead><tbody>
      ${g.rows.map((r) => `<tr><td>${monthLabel(r.m)}</td><td class="num">${r.top ? full(r.top) : '—'}</td><td class="num">${r.mid ? full(r.mid) : (r.top ? '<span class="iw-sub" title="No batch for this entity in the period — check AppFolio">not in AppFolio</span>' : '—')}</td>
        <td class="num">${r.top && r.mid ? full(r.ticSide) : '—'}</td><td class="num">${r.ticAf ? full(r.ticAf) : '—'}</td><td class="num">${r.top && r.mid ? full(r.ticOther) : '—'}</td>
        <td class="num">${r.jv ? full(r.jv) : '—'}</td><td class="num">${r.mid ? full(r.midGap) + `<div class="iw-sub">${pct(r.midGap / r.mid, 2)} of ${esc(g.cfg.mid)}</div>` : '—'}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="iw-note">${esc(g.cfg.top)} is the property's whole monthly distribution in AppFolio. ${esc(g.cfg.mid)} receives its share and pays it out across the ${g.jvs.length} internal JVs (${g.jvs.map((v) => esc(v.name)).join(', ')}) plus First Mile Capital LLC's own share as Managing Sponsor (the last column — FMC's ownership interest in that entity, paid pro rata like the JVs; not a fee, and separate from the AMF inside each JV's own batch); the rest goes to the tenant-in-common owners plus First Mile's asset management fee on the TIC entities (ICS Junction is exempt from the fee). Both top-line rows are marked “not tracked” in the reconciliation below so nothing is counted twice. A month with a top-line batch but no ${esc(g.cfg.mid)} batch (or vice versa) usually means the payment was booked in the next or previous period.</div>`).join('')}
      <div class="iw-section"><span>Batches vs. ledger, by vehicle and month</span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Vehicle</th><th>Month</th><th>AppFolio batches</th><th class="num">AppFolio</th><th class="num">Ledger distr.</th><th class="num">Ledger AMF</th><th class="num">Difference</th><th>Status</th><th></th></tr></thead><tbody>
      ${R.rows.map((r) => `<tr><td><a href="javascript:void 0" onclick="iwOpen('${r.v.id}')" class="iw-name">${esc(r.v.name)}</a></td><td>${monthLabel(r.month)}</td>
        <td class="iw-sub">${r.batches.map((a) => `${fmtDate(a.batch_date)} · ${esc(a.description || '—')}${r.batches.length > 1 ? ' · ' + full(Number(a.amount)) : ''}`).join('<br>')}<div>${esc([...new Set(r.batches.map((a) => a.dist_types).filter(Boolean))].join(' · '))}</div></td>
        <td class="num">${full(r.af)}</td><td class="num">${r.dist ? full(r.dist) : '—'}</td><td class="num">${r.amf ? full(r.amf) : '—'}</td>
        <td class="num" style="${r.state === 'diff' ? 'color:#b91c1c;font-weight:700' : ''}">${r.state === 'missing' ? '—' : (Math.abs(r.diff) < 0.005 ? '0' : full(r.diff))}</td>
        <td>${pill(ST[r.state][0], ST[r.state][1], r.state === 'match_dist' ? 'AppFolio total equals investor distributions only — the AMF in the ledger was paid outside AppFolio, or is wrong.' : '')}</td>
        <td class="num">${r.state === 'missing' ? `<button class="iw-btn small" onclick="iwAfAddLedger('${r.v.id}','${r.month}')">Add to ledger</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>
      ${R.notInAf.length ? `<div class="iw-section"><span>In the ledger but no AppFolio batch (same date range)</span></div>
      <div class="iw-scroll"><table class="iw-t"><thead><tr><th>Vehicle</th><th>Month</th><th class="num">Ledger distr. + AMF</th></tr></thead><tbody>
      ${R.notInAf.sort((a, b) => (a.month < b.month ? 1 : -1)).map((x) => `<tr><td><a href="javascript:void 0" onclick="iwOpen('${x.v.id}')" class="iw-name">${esc(x.v.name)}</a></td><td>${monthLabel(x.month)}</td><td class="num">${full(x.amount)}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
      <div class="iw-note">An AppFolio batch is the total that left the investment that month — investor distributions plus First Mile's fee. “Matches” compares it with the ledger's distributions + AMF for that vehicle and month. “Matches distributions” means it equals the investor distributions alone, so the AMF went out some other way. Ring's split is paid by First Mile, not AppFolio, so it is never part of the comparison. Use <b>Add to ledger</b> when AppFolio shows a payment the ledger doesn't have (it is recorded as an investor distribution, source AppFolio — edit the type afterwards if part of it was a fee).</div>`;
  }

  window.iwAfPick = function () {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.csv,text/csv';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      try {
        const parsed = _afParse(await f.text());
        if (!parsed.length) throw new Error('No batch rows found in the file');
        const key = (a) => [a.batch_date, a.investment, a.description || '', Number(a.amount).toFixed(2)].join('|');
        const have = new Set(_A.map(key));
        const fresh = []; const seen = new Set();
        for (const a of parsed) { const k = key(a); if (have.has(k) || seen.has(k)) continue; seen.add(k); fresh.push(a); }
        const u = window.currentUser || {};
        const ign = new Set(_A.filter((a) => a.ignored).map((a) => a.investment));
        if (fresh.length) await window.supaWrite('iw_appfolio_batches', 'POST', fresh.map((a) => ({ ...a, ignored: ign.has(a.investment), import_file: f.name, imported_by: u.email || null })));
        _tab = 'appfolio'; await _reload();
        alert(fresh.length ? `Imported ${fresh.length} new batch${fresh.length > 1 ? 'es' : ''} (${parsed.length - fresh.length} already loaded).` : `All ${parsed.length} batches in this file were already loaded.`);
      } catch (e) { alert('Import failed: ' + e.message); }
    };
    inp.click();
  };

  // Link an AppFolio investment name to a vehicle (or mark it as not tracked here).
  window.iwAfMap = function (inv) {
    const opts = _V.filter((v) => v.kind !== 'fund_model').map((v) => `<option value="${v.id}">${esc(v.name)}${(v.appfolio_names || []).length ? ' — already: ' + esc(v.appfolio_names.join(', ')) : ''}</option>`).join('');
    _modal(`<h3>Link “${esc(inv)}”</h3>
      <div class="fg"><label class="wide">Vehicle<select name="vid"><option value="">— pick a vehicle —</option>${opts}<option value="__ignore">Not tracked in this module (hide)</option></select></label></div>
      <div class="hint">AppFolio batches under this investment name will be compared with that vehicle's ledger from now on, including future uploads.</div>
      <div class="row-end"><button type="button" class="iw-btn" data-cancel>Cancel</button><button type="submit" class="iw-btn primary">Save</button></div>`, async (fd) => {
      const vid = fd.get('vid'); if (!vid) throw new Error('Pick a vehicle');
      if (vid === '__ignore') { await window.supaWrite('iw_appfolio_batches', 'PATCH', { ignored: true }, `?investment=eq.${encodeURIComponent(inv)}`); return; }
      const v = vById(vid);
      await window.supaWrite('iw_vehicles', 'PATCH', { appfolio_names: [...new Set([...(v.appfolio_names || []), inv])] }, `?id=eq.${vid}`);
    });
  };

  // AppFolio shows a payment the ledger lacks → record it as an investor distribution.
  window.iwAfAddLedger = async function (vid, month) {
    const v = vById(vid); const bs = _A.filter((a) => !a.ignored && ym(a.period) === month && _afVehicle(a.investment)?.id === vid);
    if (!bs.length) return;
    const tot = bs.reduce((s, a) => s + Number(a.amount), 0);
    if (!confirm(`Add ${full(tot)} to ${v.name} for ${monthLabel(month)} as an investor distribution (source: AppFolio)?\n\nAppFolio types: ${[...new Set(bs.map((a) => a.dist_types).filter(Boolean))].join(' · ') || '—'}`)) return;
    const u = window.currentUser || {};
    await window.supaWrite('iw_ledger', 'POST', bs.map((a) => ({ vehicle_id: vid, period: month + '-01', paid_date: a.batch_date, entry_type: 'distribution', amount: Number(a.amount), currency: 'USD', usd_amount: Number(a.amount), status: 'actual', source: 'appfolio', note: `AppFolio batch ${a.batch_date}: ${a.description || ''}${a.dist_types ? ' (' + a.dist_types + ')' : ''}`, created_by: u.email || null })));
    await _reload();
  };

  // For months that tie out, stamp the ledger rows with the AppFolio batch date.
  window.iwAfApplyDates = async function () {
    const rows = _afRecon().rows.filter((r) => ['match', 'close', 'match_dist'].includes(r.state) && r.unpaidDates);
    if (!rows.length) return;
    if (!confirm(`Set the paid date on ${rows.length} vehicle-month${rows.length > 1 ? 's' : ''} from the AppFolio batch date? Only rows without a paid date are changed.`)) return;
    for (const r of rows) {
      const types = r.state === 'match_dist' ? AF_DIST : [...AF_DIST, 'amf_paid'];
      await window.supaWrite('iw_ledger', 'PATCH', { paid_date: r.paidDate }, `?vehicle_id=eq.${r.v.id}&period=gte.${r.month}-01&period=lt.${addMonths(r.month, 1)}-01&status=eq.actual&paid_date=is.null&entry_type=in.(${types.join(',')})`);
    }
    await _reload();
  };

  // ── modals ───────────────────────────────────────────────
  function _modal(html, onSubmit) {
    const bg = document.createElement('div');
    bg.className = 'iw-modal-bg';
    bg.innerHTML = `<form class="iw-modal">${html}</form>`;
    const close = () => bg.remove();
    bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
    bg.querySelector('[data-cancel]')?.addEventListener('click', close);
    bg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = bg.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Saving…';
      try { await onSubmit(new FormData(e.target), bg); close(); await _reload(); }
      catch (err) { alert('Save failed: ' + err.message); btn.disabled = false; btn.textContent = 'Save'; }
    });
    document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', k); } });
    document.body.appendChild(bg);
    bg.querySelector('input,select')?.focus();
    return bg;
  }
  const n = (x) => (x === '' || x == null ? null : Number(x));
  const s0 = (x) => (x === '' || x == null ? null : String(x).trim());

  window.iwRecordPayment = function (vid, month, amount) {
    const v0 = vid ? vById(vid) : null;
    const opts = _V.filter((v) => v.kind !== 'fund_model').map((v) => `<option value="${v.id}" ${v0 && v0.id === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
    const defType = v0 ? (v0.kind === 'equity_jv' ? 'distribution' : 'interest_paid') : 'distribution';
    const per = month ? month + '-01' : today().slice(0, 7) + '-01';
    const bg = _modal(`<h3>Record payment</h3><div class="fg">
      <label class="wide">Vehicle<select name="vehicle_id" required>${opts}</select></label>
      <label>Type<select name="entry_type">${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === defType ? 'selected' : ''}>${t.label}</option>`).join('')}</select></label>
      <label>Investor (optional)<select name="investor_id"></select></label>
      <label>Period (month it's for)<input type="date" name="period" value="${per}" required></label>
      <label>Date paid<input type="date" name="paid_date" value="${today()}"></label>
      <label>Amount<input type="number" step="0.01" name="amount" value="${amount ?? ''}" required></label>
      <label>Currency<select name="currency"><option>USD</option><option ${v0 && v0.currency === 'JPY' ? 'selected' : ''}>JPY</option></select></label>
      <label>FX (JPY per USD)<input type="number" step="0.0001" name="fx_rate" placeholder="JPY only"></label>
      <label>Status<select name="status"><option value="actual">Paid</option><option value="scheduled">Scheduled</option></select></label>
      <label class="wide">Note<input name="note" placeholder="wire ref, split detail…"></label></div>
      <div class="hint">Leave Investor blank for a vehicle-level payment — it is allocated pro rata on the Investors tab.</div>
      <div class="row-end"><button type="button" class="iw-btn" data-cancel>Cancel</button><button type="submit" class="iw-btn primary">Save</button></div>`,
    async (fd) => {
      const cur = fd.get('currency'), amt = n(fd.get('amount')), fx = n(fd.get('fx_rate'));
      const u = window.currentUser || {};
      await window.supaWrite('iw_ledger', 'POST', { vehicle_id: fd.get('vehicle_id'), investor_id: s0(fd.get('investor_id')), entry_type: fd.get('entry_type'), period: fd.get('period'), paid_date: s0(fd.get('paid_date')), amount: amt, currency: cur, fx_rate: fx, usd_amount: cur === 'USD' ? amt : (fx ? amt / fx : null), status: fd.get('status'), note: s0(fd.get('note')), source: 'manual', created_by: u.email || null });
    });
    const sel = bg.querySelector('[name=vehicle_id]'), isel = bg.querySelector('[name=investor_id]'), csel = bg.querySelector('[name=currency]');
    const fill = () => { const v = vById(sel.value); isel.innerHTML = '<option value="">— vehicle level —</option>' + _P.filter((p) => p.vehicle_id === sel.value).map((p) => `<option value="${p.investor_id}">${esc(iById(p.investor_id)?.name)}</option>`).join(''); if (v) csel.value = v.currency; };
    sel.addEventListener('change', fill); fill();
  };

  window.iwEditVehicle = function (id) {
    const v = id ? vById(id) : { kind: 'equity_jv', status: 'active', currency: 'USD', pref_tiers: [{ hurdle: 0.06, gp: 0 }, { hurdle: 0.08, gp: 0.25 }], promote_thereafter: 0.4 };
    const t = v.pref_tiers || [];
    const tierIn = (i) => `<label>Tier ${i + 1} hurdle %<input type="number" step="0.01" name="h${i}" value="${t[i] ? +(t[i].hurdle * 100).toFixed(3) : ''}"></label><label>Tier ${i + 1} GP split %<input type="number" step="0.01" name="g${i}" value="${t[i] ? +(t[i].gp * 100).toFixed(3) : ''}"></label>`;
    _modal(`<h3>${id ? 'Edit' : 'Add'} vehicle</h3><div class="fg">
      <label class="wide">Name<input name="name" value="${esc(v.name || '')}" required></label>
      <label>Type<select name="kind">${Object.entries(KIND).map(([k, x]) => `<option value="${k}" ${v.kind === k ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label>
      <label>Status<select name="status">${Object.entries(STATUS).map(([k, x]) => `<option value="${k}" ${v.status === k ? 'selected' : ''}>${x.label}</option>`).join('')}</select></label>
      <label>Entity<input name="entity_name" value="${esc(v.entity_name || '')}"></label>
      <label>GP / FM entity<input name="gp_entity" value="${esc(v.gp_entity || '')}"></label>
      <label>Property<input name="property_name" value="${esc(v.property_name || '')}"></label>
      <label>Currency<select name="currency"><option ${v.currency === 'USD' ? 'selected' : ''}>USD</option><option ${v.currency === 'JPY' ? 'selected' : ''}>JPY</option></select></label>
      <label>Closing date<input type="date" name="closing_date" value="${esc(v.closing_date || '')}"></label>
      <label>Projected sale / maturity<input type="date" name="end_date" value="${esc(v.end_date || '')}"></label>
      <label>Equity / principal<input type="number" step="0.01" name="equity" value="${v.equity ?? ''}"></label>
      <label>AMF % (annual)<input type="number" step="0.001" name="amf_pct" value="${v.amf_pct != null ? +(v.amf_pct * 100).toFixed(4) : ''}"></label>
      ${tierIn(0)}${tierIn(1)}${tierIn(2)}
      <label>GP split thereafter %<input type="number" step="0.01" name="promote_thereafter" value="${v.promote_thereafter != null ? +(v.promote_thereafter * 100).toFixed(3) : ''}"></label>
      <label>Coupon % (loans / pref)<input type="number" step="0.001" name="interest_rate" value="${v.interest_rate != null ? +(v.interest_rate * 100).toFixed(4) : ''}"></label>
      <label>Day count<select name="day_count">${['', 'act/365', 'act/360', '30/360'].map((x) => `<option ${v.day_count === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>Payment frequency<select name="payment_frequency">${['', 'monthly', 'quarterly'].map((x) => `<option ${v.payment_frequency === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>Payment day of month<input type="number" name="payment_day" min="1" max="31" value="${v.payment_day ?? ''}"></label>
      <label>Fee-split partner<input name="third_party_name" value="${esc(v.third_party_name || '')}"></label>
      <label>Fee split $/mo<input type="number" step="0.01" name="third_party_monthly" value="${v.third_party_monthly ?? ''}"></label>
      <label class="wide">Paying account (name + last 4 only)<input name="source_account" value="${esc(v.source_account || '')}"></label>
      <label class="wide">Agreement reference<input name="agreement_ref" value="${esc(v.agreement_ref || '')}"></label>
      <label class="wide">Notes<textarea name="notes" rows="3">${esc(v.notes || '')}</textarea></label></div>
      <div class="hint">Tiers: cash is split LP/GP at (100 − GP%)/GP% until LPs reach that tier's IRR hurdle. Use a 0% hurdle with 0% GP for a plain return-of-capital tier.</div>
      <div class="row-end"><button type="button" class="iw-btn" data-cancel>Cancel</button><button type="submit" class="iw-btn primary">Save</button></div>`,
    async (fd) => {
      const tiers = [0, 1, 2].map((i) => ({ h: fd.get('h' + i), g: fd.get('g' + i) })).filter((x) => x.h !== '' || x.g !== '').map((x) => ({ hurdle: (Number(x.h) || 0) / 100, gp: (Number(x.g) || 0) / 100 }));
      const pctv = (k) => (fd.get(k) === '' ? null : Number(fd.get(k)) / 100);
      const body = { name: s0(fd.get('name')), kind: fd.get('kind'), status: fd.get('status'), entity_name: s0(fd.get('entity_name')), gp_entity: s0(fd.get('gp_entity')), property_name: s0(fd.get('property_name')), currency: fd.get('currency'), closing_date: s0(fd.get('closing_date')), end_date: s0(fd.get('end_date')), equity: n(fd.get('equity')), amf_pct: pctv('amf_pct'), pref_tiers: tiers, promote_thereafter: pctv('promote_thereafter'), interest_rate: pctv('interest_rate'), day_count: s0(fd.get('day_count')), payment_frequency: s0(fd.get('payment_frequency')), payment_day: n(fd.get('payment_day')), third_party_name: s0(fd.get('third_party_name')), third_party_monthly: n(fd.get('third_party_monthly')), source_account: s0(fd.get('source_account')), agreement_ref: s0(fd.get('agreement_ref')), notes: s0(fd.get('notes')), updated_at: new Date().toISOString() };
      if (id) await window.supaWrite('iw_vehicles', 'PATCH', body, `?id=eq.${id}`);
      else { body.slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36); const r = await window.supaWrite('iw_vehicles', 'POST', body); _cur = r[0]; }
    });
  };

  window.iwEditPosition = function (vid, pid) {
    const v = vById(vid), p = pid ? _P.find((x) => x.id === pid) : { currency: v.currency, status: 'active' };
    _modal(`<h3>${pid ? 'Edit' : 'Add'} investor — ${esc(v.name)}</h3><div class="fg">
      <label class="wide">Investor<select name="investor_id"><option value="">+ New investor…</option>${_I.map((i) => `<option value="${i.id}" ${p.investor_id === i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></label>
      <label>New investor name<input name="new_name" placeholder="legal entity"></label><label>Contact<input name="new_contact"></label>
      <label>Commitment<input type="number" step="0.01" name="commitment" value="${p.commitment ?? ''}" required></label>
      <label>Currency<select name="currency"><option ${p.currency === 'USD' ? 'selected' : ''}>USD</option><option ${p.currency === 'JPY' ? 'selected' : ''}>JPY</option></select></label>
      <label>USD funded (JPY only)<input type="number" step="0.01" name="usd_amount" value="${p.usd_amount ?? ''}"></label>
      <label>Ownership %<input type="number" step="0.0001" name="ownership_pct" value="${p.ownership_pct ?? ''}"></label>
      <label>Investor rate %<input type="number" step="0.001" name="rate" value="${p.rate != null ? +(p.rate * 100).toFixed(4) : ''}"></label>
      <label>Wire date<input type="date" name="wire_date" value="${esc(p.wire_date || '')}"></label>
      <label>Exit date<input type="date" name="exit_date" value="${esc(p.exit_date || '')}"></label>
      <label>Status<select name="status">${['active', 'exited', 'replaced'].map((x) => `<option ${p.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="wide">Notes<input name="notes" value="${esc(p.notes || '')}"></label></div>
      <div class="row-end">${pid ? `<button type="button" class="iw-btn" style="margin-right:auto;color:#dc2626" onclick="iwDeletePosition('${pid}')">Remove</button>` : ''}<button type="button" class="iw-btn" data-cancel>Cancel</button><button type="submit" class="iw-btn primary">Save</button></div>`,
    async (fd) => {
      let invId = s0(fd.get('investor_id'));
      if (!invId) { const nm = s0(fd.get('new_name')); if (!nm) throw new Error('Pick an investor or enter a new name'); const r = await window.supaWrite('iw_investors', 'POST', { name: nm, contact_name: s0(fd.get('new_contact')) }); invId = r[0].id; }
      const body = { vehicle_id: vid, investor_id: invId, commitment: n(fd.get('commitment')), currency: fd.get('currency'), usd_amount: n(fd.get('usd_amount')) ?? (fd.get('currency') === 'USD' ? n(fd.get('commitment')) : null), ownership_pct: n(fd.get('ownership_pct')), rate: fd.get('rate') === '' ? null : Number(fd.get('rate')) / 100, wire_date: s0(fd.get('wire_date')), exit_date: s0(fd.get('exit_date')), status: fd.get('status'), notes: s0(fd.get('notes')) };
      if (body.usd_amount && body.currency !== 'USD') body.fx_rate = body.commitment / body.usd_amount;
      if (pid) await window.supaWrite('iw_positions', 'PATCH', body, `?id=eq.${pid}`); else await window.supaWrite('iw_positions', 'POST', body);
    });
  };
  window.iwDeletePosition = async function (pid) {
    if (!confirm('Remove this investor from the vehicle? Their recorded payments stay in the ledger.')) return;
    await window.supaWrite('iw_positions', 'DELETE', null, `?id=eq.${pid}`);
    document.querySelector('.iw-modal-bg')?.remove(); await _reload();
  };

  window.iwEditInvestor = function (id) {
    const i = id ? iById(id) : {};
    _modal(`<h3>${id ? 'Edit' : 'Add'} investor</h3><div class="fg">
      <label class="wide">Legal entity name<input name="name" value="${esc(i.name || '')}" required></label>
      <label>Contact<input name="contact_name" value="${esc(i.contact_name || '')}"></label>
      <label>Email<input type="email" name="email" value="${esc(i.email || '')}"></label>
      <label>Country<input name="country" value="${esc(i.country || '')}"></label>
      <label class="wide">Notes<textarea name="notes" rows="2">${esc(i.notes || '')}</textarea></label></div>
      <div class="row-end"><button type="button" class="iw-btn" data-cancel>Cancel</button><button type="submit" class="iw-btn primary">Save</button></div>`,
    async (fd) => {
      const body = { name: s0(fd.get('name')), contact_name: s0(fd.get('contact_name')), email: s0(fd.get('email')), country: s0(fd.get('country')), notes: s0(fd.get('notes')) };
      if (id) await window.supaWrite('iw_investors', 'PATCH', body, `?id=eq.${id}`); else await window.supaWrite('iw_investors', 'POST', body);
    });
  };

  window.iwDeleteRow = async function (id) {
    const r = _L.find((x) => x.id === id); if (!r) return;
    if (!confirm(`Delete this ${TYPES[r.entry_type]?.short || ''} row (${full(Number(r.amount), r.currency)}, ${fmtDate(r.period)})? This can't be undone.`)) return;
    await window.supaWrite('iw_ledger', 'DELETE', null, `?id=eq.${id}`); await _reload();
  };
  window.iwMarkPaid = async function (id) {
    const r = _L.find((x) => x.id === id); if (!r) return;
    const fx = r.currency !== 'USD' ? prompt('FX rate used (JPY per USD)?', String(fxFor(r.currency).toFixed(2))) : null;
    const body = { status: 'actual', paid_date: today(), source: 'manual', created_by: (window.currentUser || {}).email || null };
    if (fx) { body.fx_rate = Number(fx); body.usd_amount = Number(r.amount) / Number(fx); }
    await window.supaWrite('iw_ledger', 'PATCH', body, `?id=eq.${id}`); await _reload();
  };

  // ── Excel export (SheetJS, lazy) ─────────────────────────
  window.iwExport = async function () {
    if (!window.XLSX) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_V.map((v) => { const s = stats(v); return { Vehicle: v.name, Type: KIND[v.kind].label, Status: v.status, Entity: v.entity_name, Currency: v.currency, Closed: v.closing_date, 'End / maturity': v.end_date, Capital: s.capital, 'Paid to investors': s.paidInvestors, '12-mo yield': s.yield12, 'AMF paid': s.amfPaid, 'AMF unpaid': v.amf_pct ? s.amfBalance : null, 'Interest unpaid': s.accrual ? s.accrual.owed : null, Terms: _termsShort(v).replace(/<[^>]+>/g, '') }; })), 'Vehicles');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_L.map((r) => ({ Vehicle: vById(r.vehicle_id)?.name, Period: r.period, Paid: r.paid_date, Type: TYPES[r.entry_type]?.short, Investor: r.investor_id ? iById(r.investor_id)?.name : '', Amount: Number(r.amount), Currency: r.currency, FX: r.fx_rate, USD: r.usd_amount, Status: r.status, Note: r.note }))), 'Ledger');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_P.map((p) => ({ Vehicle: vById(p.vehicle_id)?.name, Investor: iById(p.investor_id)?.name, Commitment: Number(p.commitment), Currency: p.currency, USD: p.usd_amount, 'Ownership %': p.ownership_pct, Rate: p.rate, Wired: p.wire_date, Status: p.status }))), 'Investors');
    XLSX.writeFile(wb, `First_Mile_Investor_Waterfalls_${today()}.xlsx`);
  };

  // ── navigation ───────────────────────────────────────────
  window.iwTab = function (k) { _tab = k; _render(); };
  window.iwSub = function (k) { _sub = k; _renderDetail(); };
  window.iwLedgerFilter = function (k) { _ledgerFilter = k; _renderDetail(); };
  window.iwToggleProp = function (k) { if (_openProps.has(k)) _openProps.delete(k); else _openProps.add(k); _render(); };
  window.iwToggleInvestor = function (id) { _openInvestor = _openInvestor === id ? null : id; _render(); };
  window.iwRunExit = function (id) { _exit[id] = { proceeds: document.getElementById('iwExitAmt').value, date: document.getElementById('iwExitDate').value || today() }; _renderDetail(); };
  window.iwOpen = function (id, fromHistory) {
    const v = vById(id); if (!v) return;
    _cur = v; _sub = 'summary'; _ledgerFilter = 'all';
    if (!fromHistory && window.pushSubNav) window.pushSubNav(VIEW, id, 'vehicle=' + id);
    _renderDetail(); _root()?.parentElement?.scrollTo?.(0, 0);
  };
  window.iwBack = function (fromHistory) {
    if (!fromHistory && window.subNavBack && window.subNavBack(VIEW)) return;
    _cur = null; if (!fromHistory && window.replaceSubNav) window.replaceSubNav(VIEW);
    _render();
  };

  window.investorWaterfallsInit = async function () {
    _injectCSS();
    const root = _root(); if (!root) return;
    const u = window.currentUser;
    if (u && u.access && u.access.investorwaterfalls === false) { root.innerHTML = '<div class="iw-empty">You don\'t have access to Investor Waterfalls.</div>'; return; }
    if (!_inited) {
      _inited = true;
      if (window.registerSubNav) window.registerSubNav(VIEW, (sub) => { if (sub) window.iwOpen(sub, true); else window.iwBack(true); });
    }
    root.innerHTML = '<div class="iw-empty">Loading investor waterfalls…</div>';
    try { await _load(); }
    catch (e) { root.innerHTML = `<div class="iw-empty">Couldn't load: ${esc(e.message)}</div>`; return; }
    const deep = window.getHashParam && window.getHashParam('vehicle');
    if (deep && vById(deep)) { _cur = vById(deep); _sub = 'summary'; }
    _render();
  };

  // Hard refresh straight onto #investorwaterfalls: the router ran before this script loaded.
  if (document.getElementById('view-' + VIEW)?.classList.contains('show') && window.supaFetch) window.investorWaterfallsInit();
})();

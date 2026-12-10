/* ============================================================
   Deal Tracking Module — deal-tracking.js
   External IIFE module (same pattern as initiatives.js)
   Loaded via <script src="deal-tracking.js"> in index.html
   Called via window.dealTrackingInit() from switchView()

   Data: Supabase `deal_tracking` (written by the `deal-intake`
   edge function when a colleague emails a prospective deal to
   aiassistant@firstmilecap.com, or from the "+ Log Deal" modal).
   ============================================================ */
(function () {
  'use strict';

  let _inited = false;
  let _deals = [];
  let _filter = 'all';
  let _q = '';
  let _current = null;
  let _sort = { key: 'created_at', dir: 'desc' };

  const STATUSES = ['new', 'reviewing', 'pursuing', 'passed', 'stale'];
  const STATUS_LABEL = { new: 'New', reviewing: 'Reviewing', pursuing: 'Pursuing', passed: 'Passed', stale: 'Stale' };
  const STATUS_COLOR = { new: '#0ea5e9', reviewing: '#8b5cf6', pursuing: '#059669', passed: '#94a3b8', stale: '#f59e0b' };
  const REC_COLOR = { Pursue: '#059669', Review: '#f59e0b', Pass: '#ef4444' };
  const TIER_COLOR = { 1: '#059669', 2: '#0ea5e9', 3: '#f59e0b', 4: '#ef4444' };

  // ── CSS ──────────────────────────────────────────────────
  function _injectCSS() {
    if (document.getElementById('dt-css')) return;
    const s = document.createElement('style');
    s.id = 'dt-css';
    s.textContent = `
      #dtRoot { color:#1e293b; }
      #dtRoot .dt-head { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap; }
      #dtRoot .dt-head h2 { margin:0; font-size:22px; font-weight:700; }
      #dtRoot .dt-head p { margin:4px 0 0; color:#64748b; font-size:14px; max-width:720px; }
      #dtRoot .dt-btn { border:1px solid #e2e8f0; background:#fff; color:#1e293b; border-radius:8px; padding:8px 14px; font-size:13px; font-weight:600; cursor:pointer; }
      #dtRoot .dt-btn:hover { border-color:#0ea5e9; color:#0ea5e9; }
      #dtRoot .dt-btn.primary { background:linear-gradient(135deg,#0ea5e9,#0369a1); color:#fff; border:none; }
      #dtRoot .dt-btn.primary:hover { filter:brightness(1.05); color:#fff; }
      #dtRoot .dt-btn:disabled { opacity:.6; cursor:default; }
      #dtRoot .dt-kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin:18px 0; }
      #dtRoot .dt-kpi { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:14px 16px; }
      #dtRoot .dt-kpi .v { font-size:24px; font-weight:700; }
      #dtRoot .dt-kpi .l { font-size:12px; color:#64748b; text-transform:uppercase; letter-spacing:.04em; margin-top:2px; }
      #dtRoot .dt-chips { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
      #dtRoot .dt-chip { border:1px solid #e2e8f0; background:#fff; border-radius:20px; padding:5px 12px; font-size:13px; cursor:pointer; color:#475569; }
      #dtRoot .dt-chip.active { background:#1e293b; color:#fff; border-color:#1e293b; }
      #dtRoot .dt-chip b { margin-left:4px; opacity:.7; }
      #dtRoot .dt-search { margin-left:auto; display:flex; align-items:center; gap:8px; }
      #dtRoot .dt-search input { width:300px; max-width:60vw; padding:6px 12px; border:1px solid #e2e8f0; border-radius:20px; font-size:13px; outline:none; font-family:inherit; }
      #dtRoot .dt-search input:focus { border-color:#0ea5e9; }
      #dtRoot .dt-search span { font-size:12px; color:#64748b; white-space:nowrap; }
      @media (max-width:767px) { #dtRoot .dt-search { margin-left:0; width:100%; } #dtRoot .dt-search input { flex:1; width:auto; max-width:none; } }
      #dtRoot table.dt-table { width:100%; border-collapse:collapse; background:#fff; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden; }
      #dtRoot table.dt-table th { text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#64748b; padding:10px 12px; background:#f8fafc; border-bottom:1px solid #e2e8f0; cursor:pointer; white-space:nowrap; user-select:none; }
      #dtRoot table.dt-table th.num, #dtRoot table.dt-table td.num { text-align:right; }
      #dtRoot table.dt-table td { padding:10px 12px; border-bottom:1px solid #f1f5f9; font-size:13.5px; vertical-align:middle; }
      #dtRoot table.dt-table tr.row { cursor:pointer; }
      #dtRoot table.dt-table tr.row:hover td { background:#f0f9ff; }
      #dtRoot .dt-name { font-weight:600; color:#0f172a; }
      #dtRoot .dt-sub { color:#64748b; font-size:12px; margin-top:2px; }
      #dtRoot .pill { display:inline-block; padding:2px 9px; border-radius:10px; font-size:11.5px; font-weight:700; color:#fff; white-space:nowrap; }
      #dtRoot .tierpill { display:inline-block; min-width:22px; text-align:center; padding:1px 6px; border-radius:8px; font-size:11px; font-weight:700; color:#fff; }
      #dtRoot select.dt-status { border:1px solid #e2e8f0; border-radius:8px; padding:4px 8px; font-size:12.5px; background:#fff; cursor:pointer; }
      #dtRoot .dt-empty { text-align:center; color:#64748b; padding:48px 16px; background:#fff; border:1px dashed #e2e8f0; border-radius:12px; }
      /* detail */
      #dtRoot .dt-back { background:none; border:none; color:#0ea5e9; font-size:14px; cursor:pointer; padding:0; margin-bottom:12px; }
      #dtRoot .dt-detail-head { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:18px 22px; display:flex; justify-content:space-between; gap:16px; flex-wrap:wrap; }
      #dtRoot .dt-detail-head h2 { margin:0 0 6px; font-size:22px; }
      #dtRoot .dt-meta { color:#64748b; font-size:13px; }
      #dtRoot .dt-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
      #dtRoot .dt-report { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:22px 26px; margin-top:16px; }
      #dtRoot .dt-report h3 { margin-top:18px; }
      #dtRoot .dt-report table td, #dtRoot .dt-report table th { font-size:13.5px !important; }
      #dtRoot .dt-src { display:flex; gap:24px; flex-wrap:wrap; background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:14px 18px; margin-top:16px; font-size:13.5px; }
      #dtRoot .dt-src-col { flex:1 1 320px; min-width:0; overflow-wrap:anywhere; }
      #dtRoot .dt-src-h { font-size:11.5px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:#64748b; margin-bottom:6px; }
      #dtRoot a.dt-btn { text-decoration:none; display:inline-block; }
      #dtRoot details.dt-raw { margin-top:16px; background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:12px 18px; }
      #dtRoot details.dt-raw pre { white-space:pre-wrap; font-size:12.5px; color:#334155; max-height:360px; overflow:auto; }
      #dtRoot textarea.dt-notes { width:100%; min-height:80px; border:1px solid #e2e8f0; border-radius:8px; padding:10px; font:inherit; font-size:13.5px; margin-top:8px; }
      /* modal */
      .dt-overlay { position:fixed; inset:0; background:rgba(15,23,42,.45); z-index:9000; display:flex; align-items:center; justify-content:center; }
      .dt-modal { background:#fff; border-radius:14px; width:min(720px,94vw); padding:22px 26px; box-shadow:0 20px 60px rgba(0,0,0,.25); }
      .dt-modal h3 { margin:0 0 6px; }
      .dt-modal p { margin:0 0 12px; color:#64748b; font-size:13.5px; }
      .dt-modal textarea, .dt-modal input { width:100%; border:1px solid #e2e8f0; border-radius:8px; padding:10px; font:inherit; font-size:13.5px; box-sizing:border-box; }
      .dt-modal textarea { min-height:220px; }
      .dt-modal .row { display:flex; gap:10px; margin-bottom:10px; }
      .dt-modal .foot { display:flex; justify-content:flex-end; gap:8px; margin-top:14px; }
      .dt-spin { display:inline-block; width:12px; height:12px; border:2px solid rgba(255,255,255,.5); border-top-color:#fff; border-radius:50%; animation:dtspin .8s linear infinite; vertical-align:-2px; margin-right:6px; }
      @keyframes dtspin { to { transform:rotate(360deg); } }
    `;
    document.head.appendChild(s);
  }

  // ── Helpers ──────────────────────────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt$ = (n) => (n == null || isNaN(Number(n)) ? '—' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }));
  const fmt$k = (n) => { if (n == null || isNaN(Number(n))) return '—'; const v = Number(n); return v >= 1e6 ? '$' + (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M' : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + v; };
  const fmtN = (n, d = 0) => (n == null || isNaN(Number(n)) ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d }));
  const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
  const tierPill = (t) => (t ? `<span class="tierpill" style="background:${TIER_COLOR[t] || '#94a3b8'}">T${t}</span>` : '<span class="tierpill" style="background:#cbd5e1">—</span>');
  const recPill = (r) => (r ? `<span class="pill" style="background:${REC_COLOR[r] || '#94a3b8'}">${esc(r)}</span>` : '<span class="pill" style="background:#cbd5e1">—</span>');
  // Broker acknowledgement status (see deal-intake/broker-ack.ts): none | pending_request | pending | sent | skipped
  const BRK = { pending_request: ['Broker reply: draft', '#94a3b8', 'Draft written, approval not yet requested'], pending: ['Broker reply: awaiting Ricky', '#f59e0b', 'Approval request emailed to Ricky — nothing sent to the broker yet'], sent: ['Broker reply: sent', '#059669', 'Approved by Ricky and sent to the broker'], skipped: ['Broker reply: no broker email', '#cbd5e1', 'No external sender found in the forwarded headers'] };
  const brokerPill = (d, short) => { const b = BRK[d.broker_reply_status]; if (!b) return ''; return `<span class="pill" title="${esc(b[2])}${d.broker_email ? ' · ' + esc(d.broker_email) : ''}" style="background:${b[1]}">${short ? b[0].replace('Broker reply: ', '✉ ') : b[0]}</span>`; };
  const statusSel = (d) => `<select class="dt-status" onclick="event.stopPropagation()" onchange="dtSetStatus('${d.id}', this.value)" style="border-color:${STATUS_COLOR[d.status] || '#e2e8f0'}">${STATUSES.map((s) => `<option value="${s}" ${d.status === s ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>`;
  function _toast(msg, isErr) {
    if (typeof window.showToast === 'function' && !isErr) { window.showToast(msg); return; }
    const t = document.createElement('div');
    t.style.cssText = `position:fixed;bottom:24px;right:24px;background:${isErr ? '#b91c1c' : '#1e293b'};color:#fff;padding:12px 20px;border-radius:10px;font-size:14px;z-index:99999;box-shadow:0 4px 12px rgba(0,0,0,.15);max-width:420px`;
    t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), isErr ? 5000 : 2500);
  }
  function _root() { return document.getElementById('dtRoot'); }

  // ── Data ─────────────────────────────────────────────────
  async function _load() {
    _deals = await window.supaFetch('deal_tracking', '?select=id,created_at,updated_at,source,submitted_by,submitted_by_name,email_subject,deal_name,address,city,state,asset_type,deal_type,sf,units,asking_price,price_psf,noi,cap_rate,occupancy_pct,market_id,market_name,market_distance_mi,market_score_res,market_tier_res,market_score_office,market_tier_office,market_rank_office,market_rank_res,scoring_view,opportunity_score,opportunity_tier,town_score:extracted->>town_score,area_n:extracted->area->>n,recommendation,status,notes,replied_at,broker_email,broker_name,broker,seller,key_tenants,broker_reply_status,broker_reply_sent_at&order=created_at.desc&limit=1000');
  }
  async function _loadOne(id) {
    const rows = await window.supaFetch('deal_tracking', `?select=*&id=eq.${id}`);
    return rows[0] || null;
  }
  async function _callIntake(body) {
    const r = await fetch(`${window.SUPABASE_URL}/functions/v1/deal-intake`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + window.SUPABASE_KEY, apikey: window.SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `deal-intake ${r.status}`);
    return j;
  }

  // ── List view ────────────────────────────────────────────
  function _filtered() {
    let rows = _filter === 'all' ? _deals.slice() : _deals.filter((d) => d.status === _filter);
    // Search box: every word must appear somewhere in the deal's text fields.
    const words = _q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) rows = rows.filter((d) => {
      const hay = [d.deal_name, d.address, d.city, d.state, d.asset_type, d.deal_type, d.email_subject, d.market_name,
        d.broker, d.broker_name, d.broker_email, d.seller, d.submitted_by, d.submitted_by_name, d.notes, d.recommendation,
        typeof d.key_tenants === 'string' ? d.key_tenants : JSON.stringify(d.key_tenants || '')].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    const k = _sort.key, dir = _sort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      let x = a[k], y = b[k];
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      if (typeof x === 'string' && typeof y === 'string' && !/_at$/.test(k)) return x.localeCompare(y) * dir;
      return (x > y ? 1 : x < y ? -1 : 0) * dir;
    });
    return rows;
  }

  function _renderList() {
    const root = _root(); if (!root) return;
    const counts = { all: _deals.length }; STATUSES.forEach((s) => (counts[s] = _deals.filter((d) => d.status === s).length));
    const scored = _deals.filter((d) => d.opportunity_score != null);
    const avg = scored.length ? (scored.reduce((a, d) => a + Number(d.opportunity_score), 0) / scored.length).toFixed(1) : '—';
    const pursue = _deals.filter((d) => d.recommendation === 'Pursue').length;
    const thirty = _deals.filter((d) => Date.now() - new Date(d.created_at) < 30 * 864e5).length;

    root.innerHTML = `
      <div class="dt-head">
        <div>
          <h2>Deal Tracking</h2>
          <p>Prospective deals emailed to <b>aiassistant@firstmilecap.com</b> are logged here automatically, matched to the nearest town in Market Research, scored, and the sender gets an opportunity report back. You can also paste a deal below.</p>
        </div>
        <div class="dt-actions">
          <button class="dt-btn" onclick="dtRefresh()">↻ Refresh</button>
          <button class="dt-btn primary" onclick="dtOpenLogModal()">+ Log Deal</button>
        </div>
      </div>
      <div class="dt-kpis">
        <div class="dt-kpi"><div class="v">${_deals.length}</div><div class="l">Deals logged</div></div>
        <div class="dt-kpi"><div class="v">${thirty}</div><div class="l">Last 30 days</div></div>
        <div class="dt-kpi"><div class="v" style="color:#059669">${pursue}</div><div class="l">Recommended pursue</div></div>
        <div class="dt-kpi"><div class="v">${counts.pursuing}</div><div class="l">Actively pursuing</div></div>
        <div class="dt-kpi"><div class="v">${avg}</div><div class="l">Avg. opportunity score</div></div>
      </div>
      <div class="dt-chips">
        <span class="dt-chip ${_filter === 'all' ? 'active' : ''}" onclick="dtFilter('all')">All<b>${counts.all}</b></span>
        ${STATUSES.map((s) => `<span class="dt-chip ${_filter === s ? 'active' : ''}" onclick="dtFilter('${s}')">${STATUS_LABEL[s]}<b>${counts[s]}</b></span>`).join('')}
        <div class="dt-search">
          <input id="dtSearch" type="search" placeholder="Search deal, address, town, broker, tenant…" value="${esc(_q)}" oninput="dtSearch(this.value)" autocomplete="off">
          <span id="dtSearchCount"></span>
        </div>
      </div>
      <div id="dtTableWrap"></div>
    `;
    _renderTable();
  }

  function _renderTable() {
    const wrap = document.getElementById('dtTableWrap'); if (!wrap) return;
    const rows = _filtered();
    const th = (label, key, cls = '') => `<th class="${cls}" onclick="dtSort('${key}')">${label}${_sort.key === key ? (_sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`;
    wrap.innerHTML = `
      ${rows.length ? `<table class="dt-table">
        <thead><tr>
          ${th('Deal', 'deal_name')}${th('Asset', 'asset_type')}${th('Price', 'asking_price', 'num')}${th('Cap', 'cap_rate', 'num')}${th('Market match', 'market_name')}${th('Opp. score', 'opportunity_score', 'num')}${th('Rec.', 'recommendation')}${th('Submitted', 'created_at')}${th('Status', 'status')}
        </tr></thead>
        <tbody>${rows.map((d) => `
          <tr class="row" onclick="dtOpen('${d.id}')">
            <td><div class="dt-name">${esc(d.deal_name || d.email_subject || 'Untitled deal')}</div><div class="dt-sub">${esc([d.address, d.city, d.state].filter(Boolean).join(', '))}</div></td>
            <td>${esc(d.asset_type || '—')}${d.sf ? `<div class="dt-sub">${fmtN(d.sf)} SF</div>` : d.units ? `<div class="dt-sub">${fmtN(d.units)} units</div>` : ''}</td>
            <td class="num">${fmt$k(d.asking_price)}${d.price_psf ? `<div class="dt-sub">${fmt$(d.price_psf)}/SF</div>` : ''}</td>
            <td class="num">${d.cap_rate != null ? Number(d.cap_rate).toFixed(2) + '%' : '—'}</td>
            <td>${d.market_name ? `${esc(d.market_name)} <span class="dt-sub" style="display:inline">${d.market_distance_mi != null ? Number(d.market_distance_mi).toFixed(1) + ' mi' : ''}</span><div class="dt-sub">Office ${tierPill(d.market_tier_office)} ${d.market_score_office ?? '—'} &nbsp; Res ${tierPill(d.market_tier_res)} ${d.market_score_res ?? '—'}</div>` : '<span style="color:#94a3b8">no match</span>'}</td>
            <td class="num"><b style="font-size:15px">${d.opportunity_score != null ? Number(d.opportunity_score).toFixed(1) : '—'}</b> ${tierPill(d.opportunity_tier)}<div class="dt-sub">${d.scoring_view || ''} view${d.area_n ? ` · area of ${d.area_n} · town ${d.town_score ?? '—'}` : ''}</div></td>
            <td>${recPill(d.recommendation)}${d.broker_reply_status === 'pending' || d.broker_reply_status === 'sent' ? '<div style="margin-top:3px">' + brokerPill(d, true) + '</div>' : ''}</td>
            <td>${fmtDate(d.created_at)}<div class="dt-sub">${esc(d.submitted_by_name || d.submitted_by || d.source || '')}</div></td>
            <td>${statusSel(d)}</td>
          </tr>`).join('')}</tbody>
      </table>` : `<div class="dt-empty">${_q.trim() ? 'No deals match “' + esc(_q.trim()) + '”' + (_filter === 'all' ? '' : ' with status "' + STATUS_LABEL[_filter] + '"') + '.' : 'No deals ' + (_filter === 'all' ? 'logged yet' : 'with status "' + STATUS_LABEL[_filter] + '"') + '.<br><br>Forward a deal email to <b>aiassistant@firstmilecap.com</b> or click <b>+ Log Deal</b>.'}</div>`}
    `;
    const cnt = document.getElementById('dtSearchCount');
    if (cnt) cnt.textContent = _q.trim() ? rows.length + ' match' + (rows.length === 1 ? '' : 'es') : '';
  }

  // ── Detail view ──────────────────────────────────────────
  async function _openDeal(id, fromHistory) {
    const root = _root(); if (!root) return;
    root.innerHTML = '<div style="padding:40px;color:#64748b">Loading deal…</div>';
    const d = await _loadOne(id);
    if (!d) { _toast('Deal not found', true); _backToList(); return; }
    _current = d;
    if (!fromHistory && window.pushSubNav) window.pushSubNav('dealtracking', id, 'deal=' + id);
    _renderDetail();
  }

  // ── Original broker email + links to the deal ───────────
  // The email that created the deal is in `emails` (source_email_id). Pull the deal links out of the
  // blast (deal room / OM / CA / listing page) and the broker team's addresses; drop unsubscribe,
  // social, vCard, tracking and our own links.
  const OWN_DOMAINS = /(^|\.)(firstmilecap\.com|1mprop\.com|cacq\.com|crtl\.com)$/i;
  const LINK_SKIP_TEXT = /unsubscribe|not interested|privacy|terms|term of use|preferences|update criteria|criteria|log ?in|sign ?in|vcard|forward|view (this )?(email )?(online|in (your )?browser)|online version|view online|^online$|^here$|ethic|facebook|linkedin|twitter|instagram|youtube|^x$/i;
  const LINK_SKIP_URL = /unsubscribe|privacy|terms-of-use|log-view|campaign-engagement|\/login\/|facebook\.com|linkedin\.com|twitter\.com|x\.com\/|instagram\.com|youtube\.com|\/rv\/|exclaimer\.net|ethics|safelinks\.protection\.outlook\.com\/?$/i;
  const LINK_GOOD_TEXT = /deal ?room|offering|memorandum|\bom\b|confidential|\bca\b|executive summary|investment summary|view deal|view (the )?(property|listing|offering)|landing page|materials|due diligence|\bdd\b|data ?room|teaser|flyer|brochure|access|register|learn more|property website|click here|download/i;
  const LINK_GOOD_URL = /\/buyer\/(agreement|vdr|slp|brochure)|rcm1\.com\/buyer|altrio\.com\/exchange\/opportunities|reverecre\.com|crexi\.com|loopnet\.com|buildout\.com|docsend\.com|ten-x\.com|dealroom|virtual-?data|datasite|intralinks|sharefile|dropbox\.com\/s|box\.com\/s|\/handler\/modern|investor\.jll\.com\/e\/er|jll\.com\/.*(listing|property)|cbre\.com\/.*(listing|propert|deal)|nmrk\.com\/.*(listing|propert)|marcusmillichap\.com\/propert|collect\/click\.aspx/i;
  function _unwrap(href) {
    try {
      const u = new URL(href);
      if (/safelinks\.protection\.outlook\.com$/i.test(u.hostname) && u.searchParams.get('url')) return u.searchParams.get('url');
      if (/exclaimer\.net$/i.test(u.hostname) && u.searchParams.get('url')) return u.searchParams.get('url');
    } catch (e) { /* not a URL */ }
    return href;
  }
  function _hostOf(href) { try { return new URL(href).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function _dealLinks(html, text) {
    const out = new Map(); const emails = new Map();
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    const anchors = [...doc.querySelectorAll('a[href]')].map((a) => ({ href: _unwrap(a.getAttribute('href') || '').trim(), text: (a.textContent || '').replace(/\s+/g, ' ').trim() }));
    // plain-text bodies / manual submissions: bare URLs
    for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>"')\]]+/g)) anchors.push({ href: _unwrap(m[0].replace(/[.,;]+$/, '')), text: '' });
    for (const { href, text: t } of anchors) {
      if (/^mailto:/i.test(href)) {
        const addr = decodeURIComponent(href.slice(7).split('?')[0]).trim().toLowerCase();
        const dom = addr.split('@')[1] || '';
        if (addr.includes('@') && !OWN_DOMAINS.test(dom) && !/unsubscribe|noreply|no-reply|aiassistant/.test(addr) && !emails.has(addr)) emails.set(addr, /@/.test(t) ? '' : t);
        continue;
      }
      if (!/^https?:/i.test(href)) continue;
      const host = _hostOf(href);
      if (!host || OWN_DOMAINS.test(host) || LINK_SKIP_URL.test(href) || (t && LINK_SKIP_TEXT.test(t))) continue;
      const goodT = t && LINK_GOOD_TEXT.test(t), goodU = LINK_GOOD_URL.test(href);
      // tracking-redirect hosts (collect/click.aspx, JLL /e/er) only count when the anchor text says what it is
      if (/collect\/click\.aspx|investor\.jll\.com\/e\/er/i.test(href) && !goodT) continue;
      if (!goodT && !goodU) continue;
      const score = (goodT ? 2 : 0) + (goodU ? 1 : 0) + (/offering|memorandum|\bom\b|deal ?room|confidential|\bca\b|view deal|data ?room|\bdd\b/i.test(t) ? 2 : 0);
      const label = t && !/^(click here|here|learn more)$/i.test(t) && t.length <= 60 && !/^https?:|^www\./i.test(t) ? t : (t && /click here|learn more/i.test(t) ? `${t} (${host})` : _linkLabel(href, host));
      const prev = out.get(href);
      if (!prev || prev.score < score) out.set(href, { href, label, host, score });
    }
    // same label on several tracked URLs → keep the first
    const seen = new Set(); const links = [];
    for (const l of [...out.values()].sort((a, b) => b.score - a.score)) { const k = l.label.toLowerCase(); if (seen.has(k)) continue; seen.add(k); links.push(l); }
    return { links: links.slice(0, 6), emails: [...emails.entries()].map(([addr, name]) => ({ addr, name })) };
  }
  function _linkLabel(href, host) {
    if (/\/buyer\/agreement/i.test(href)) return 'Confidentiality agreement / OM';
    if (/\/buyer\/vdr/i.test(href)) return 'Deal room (data room)';
    if (/\/buyer\/slp/i.test(href)) return 'Property page';
    if (/\/handler\/modern/i.test(href)) return 'Property website';
    if (/\/buyer\/brochure/i.test(href)) return 'Brochure';
    if (/altrio/i.test(host)) return 'View deal (Altrio)';
    if (/reverecre/i.test(host)) return 'Deal room (Revere)';
    if (/crexi|loopnet/i.test(host)) return 'Listing (' + host + ')';
    return 'Deal link (' + host + ')';
  }
  async function _loadSource(d) {
    const box = document.getElementById('dtSource'); if (!box) return;
    let em = null;
    if (d.source_email_id) {
      try { em = (await window.supaFetch('emails', `?select=id,from_address,from_name,subject,received_at,body_html,body_text&id=eq.${encodeURIComponent(d.source_email_id)}&limit=1`))[0] || null; }
      catch (e) { /* fall through to raw text */ }
    }
    if (!_current || _current.id !== d.id) return;
    const { links, emails } = _dealLinks(em ? em.body_html : '', (em ? em.body_text : '') + '\n' + (d.raw_text || ''));
    const primary = d.broker_email && d.broker_email.includes('@') && !/unknown/i.test(d.broker_email) ? d.broker_email.toLowerCase() : null;
    const team = emails.filter((e) => e.addr !== primary);
    const subj = d.broker_subject || (d.email_subject || '').replace(/^\s*((fw|fwd|re)\s*:\s*)+/i, '');
    const mail = (addr, name) => `<a href="mailto:${esc(addr)}?subject=${encodeURIComponent('Re: ' + subj)}" style="color:#0369a1">${esc(name ? `${name} <${addr}>` : addr)}</a>`;
    box.innerHTML = `
      <div class="dt-src">
        <div class="dt-src-col">
          <div class="dt-src-h">Broker</div>
          ${primary ? `<div><b>${esc(d.broker_name || '')}</b> ${mail(primary)}</div>` : d.broker_name ? `<div><b>${esc(d.broker_name)}</b> <span class="dt-meta">— no email on file</span></div>` : '<div class="dt-meta">No broker identified</div>'}
          ${team.length ? `<div class="dt-meta" style="margin-top:6px">Also on the blast: ${team.slice(0, 10).map((e) => mail(e.addr, e.name)).join(', ')}${team.length > 10 ? ` +${team.length - 10} more` : ''}</div>` : ''}
        </div>
        <div class="dt-src-col">
          <div class="dt-src-h">Get to the deal</div>
          ${links.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${links.map((l) => `<a class="dt-btn" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer" title="${esc(l.href)}">${esc(l.label)} ↗</a>`).join('')}</div>`
            : `<div class="dt-meta">No deal-room or listing link in the email${em ? '' : ' (original email not found)'}${primary ? ' — ask the broker for the OM / CA.' : '.'}</div>`}
        </div>
      </div>
      ${em ? `<details class="dt-raw" style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">Original broker email <span class="dt-meta" style="font-weight:400">· ${esc(em.from_name || em.from_address || '')} · ${fmtDate(em.received_at)} · ${esc(em.subject || '')}</span></summary>
        <iframe id="dtSrcFrame" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" style="width:100%;height:640px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;margin-top:8px"></iframe>
      </details>` : ''}`;
    if (em) {
      const f = document.getElementById('dtSrcFrame');
      const body = em.body_html || `<pre style="white-space:pre-wrap;font:13px/1.5 -apple-system,sans-serif">${esc(em.body_text || '')}</pre>`;
      // sandbox: no scripts, links open in a new tab
      f.srcdoc = `<!doctype html><meta charset="utf-8"><base target="_blank"><style>body{margin:12px;font-family:-apple-system,Segoe UI,sans-serif;}img{max-width:100%;height:auto}</style>${body}`;
    }
  }

  function _renderDetail() {
    const d = _current, root = _root(); if (!d || !root) return;
    const a = d.assessment || {};
    root.innerHTML = `
      <button class="dt-back" onclick="dtBack()">← Back to Deal Tracking</button>
      <div class="dt-detail-head">
        <div>
          <h2>${esc(d.deal_name || d.email_subject || 'Untitled deal')}</h2>
          <div class="dt-meta">${esc([d.address, d.city, d.state, d.zip].filter(Boolean).join(', ') || 'No address')} · ${esc(d.asset_type || '—')} · ${esc(d.deal_type || '—')}</div>
          <div class="dt-meta" style="margin-top:4px">Submitted ${fmtDate(d.created_at)} by ${esc(d.submitted_by_name || d.submitted_by || d.source)}${d.email_subject ? ` · <i>${esc(d.email_subject)}</i>` : ''}${d.replied_at ? ' · report emailed' : ''}</div>
          <div style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            ${recPill(d.recommendation)}
            <span><b style="font-size:18px">${d.opportunity_score != null ? Number(d.opportunity_score).toFixed(1) : '—'}</b> <span style="color:#64748b">/ 100</span> ${tierPill(d.opportunity_tier)} <span class="dt-meta">${d.scoring_view || ''} view${d.extracted && d.extracted.area ? ` · area score over ${d.extracted.area.n} nearby towns (≤ ${d.extracted.area.max_mi} mi) · matched town ${d.extracted.town_score ?? '—'}` : ''}</span></span>
            ${d.market_id ? `<a href="#marketresearch&market=${d.market_id}" style="color:#0ea5e9;font-size:13.5px">📍 ${esc(d.market_name)} in Market Research ↗</a>` : ''}
            ${brokerPill(d)}
          </div>
        </div>
        <div class="dt-actions" style="align-items:flex-start">
          ${statusSel(d)}
          <button class="dt-btn" id="dtRescoreBtn" onclick="dtRescore('${d.id}', false)" title="Re-run market match + assessment using the stored deal facts">↻ Re-score</button>
          <button class="dt-btn" onclick="dtRescore('${d.id}', true)" title="Re-extract facts from the original text, then re-score">↻ Re-extract</button>
          <button class="dt-btn" onclick="dtEmailReport('${d.id}')">✉ Email report</button>
          ${d.broker_reply_status !== 'sent' ? `<button class="dt-btn" id="dtBrokerBtn" onclick="dtRequestApproval('${d.id}')" title="${d.broker_email ? 'Email the drafted broker reply to Ricky for approval (cc the submitter)' : 'Enter the broker\'s email, then send the draft to Ricky for approval'}">${d.broker_reply_status === 'pending' ? '↻ Re-send approval' : '✉ Broker reply → Ricky'}</button>` : ''}
          <button class="dt-btn" onclick="dtDelete('${d.id}')" style="color:#b91c1c">Delete</button>
        </div>
      </div>
      <div id="dtSource"><div class="dt-src"><div class="dt-meta">Loading broker email…</div></div></div>
      <div class="dt-report">${d.report_html || `<p style="color:#64748b">No report generated yet.${a.summary ? ' ' + esc(a.summary) : ''}</p>`}</div>
      <details class="dt-raw"><summary style="cursor:pointer;font-weight:600">Notes</summary>
        <textarea class="dt-notes" placeholder="Internal notes (saved on blur)…" onblur="dtSaveNotes('${d.id}', this.value)">${esc(d.notes || '')}</textarea>
      </details>
      ${d.broker_email || d.broker_reply_draft ? `<details class="dt-raw" ${d.broker_reply_status === 'pending' ? 'open' : ''}><summary style="cursor:pointer;font-weight:600">Broker reply ${brokerPill(d)}</summary>
        <div style="font-size:13.5px;color:#475569;margin:8px 0">To: <b>${esc(d.broker_name || '')}</b> &lt;${esc(d.broker_email || '—')}&gt;${d.broker_subject ? ` · Subject: Re: ${esc(d.broker_subject)}` : ''}${d.broker_approval_sent_at ? ` · approval requested ${fmtDate(d.broker_approval_sent_at)}` : ''}${d.broker_reply_sent_at ? ` · <b style="color:#059669">sent ${fmtDate(d.broker_reply_sent_at)}</b> (approved by ${esc(d.broker_approved_by || '')})` : ''}</div>
        <div style="border:1px solid #e2e8f0;border-left:4px solid #0ea5e9;border-radius:8px;padding:10px 14px;background:#f8fafc;font-size:14px">${d.broker_reply_draft || '<i>no draft</i>'}</div>
        ${Array.isArray(d.broker_reply_log) && d.broker_reply_log.length ? `<div style="font-size:12.5px;color:#64748b;margin-top:8px">${d.broker_reply_log.map((l) => `${fmtDate(l.at)} · ${esc(l.event)}${l.by ? ' · ' + esc(l.by) : ''}${l.note ? ' — ' + esc(String(l.note).slice(0, 160)) : ''}`).join('<br>')}</div>` : ''}
      </details>` : ''}
      <details class="dt-raw"><summary style="cursor:pointer;font-weight:600">Original submission</summary><pre>${esc(d.raw_text || '(none)')}</pre></details>
      <details class="dt-raw"><summary style="cursor:pointer;font-weight:600">Extracted facts (JSON)</summary><pre>${esc(JSON.stringify(d.extracted || {}, null, 2))}</pre></details>
    `;
    _loadSource(d);
  }

  function _backToList(fromHistory) {
    _current = null;
    if (!fromHistory && window.subNavBack) { if (window.subNavBack('dealtracking')) return; }
    if (window.replaceSubNav) window.replaceSubNav('dealtracking');
    _renderList();
  }

  // ── Log Deal modal ───────────────────────────────────────
  function _openLogModal() {
    const u = window.currentUser || {};
    const ov = document.createElement('div'); ov.className = 'dt-overlay'; ov.id = 'dtLogOverlay';
    ov.innerHTML = `<div class="dt-modal">
      <h3>Log a prospective deal</h3>
      <p>Paste the broker email, OM summary, or your own notes. Claude extracts the facts, matches the nearest researched town, scores it and writes the report — same as emailing aiassistant@.</p>
      <div class="row"><input id="dtLogSubject" placeholder="Subject / deal name (optional)"><input id="dtLogFrom" placeholder="Submitted by" value="${esc(u.email || '')}"></div>
      <textarea id="dtLogText" placeholder="e.g. JLL is marketing 1 & 25 Deforest Ave, Summit NJ — 287,400 SF two-building Class A office, 91% leased, T12 NOI $7.7M, guidance $100M…"></textarea>
      <div class="foot"><button class="dt-btn" onclick="dtCloseLogModal()">Cancel</button><button class="dt-btn primary" id="dtLogGo" onclick="dtSubmitLog()">Score it</button></div>
    </div>`;
    ov.addEventListener('click', (e) => { if (e.target === ov) _closeLogModal(); });
    document.body.appendChild(ov);
    setTimeout(() => document.getElementById('dtLogText')?.focus(), 50);
  }
  function _closeLogModal() { document.getElementById('dtLogOverlay')?.remove(); }
  async function _submitLog() {
    const text = document.getElementById('dtLogText').value.trim();
    if (text.length < 20) { _toast('Paste more detail about the deal first', true); return; }
    const btn = document.getElementById('dtLogGo'); btn.disabled = true; btn.innerHTML = '<span class="dt-spin"></span>Scoring… (~30s)';
    try {
      const u = window.currentUser || {};
      const r = await _callIntake({ text, subject: document.getElementById('dtLogSubject').value.trim() || null, from: document.getElementById('dtLogFrom').value.trim() || u.email || null, from_name: u.name || null, source: 'manual', force: true });
      _closeLogModal();
      await _load();
      if (r.deal_id) _openDeal(r.deal_id); else _renderList();
      _toast('Deal logged and scored');
    } catch (e) {
      btn.disabled = false; btn.textContent = 'Score it';
      _toast('Intake failed: ' + e.message, true);
    }
  }

  // ── Actions ──────────────────────────────────────────────
  async function _setStatus(id, status) {
    try {
      await window.supaWrite('deal_tracking', 'PATCH', { status, updated_at: new Date().toISOString() }, `?id=eq.${id}`);
      const d = _deals.find((x) => x.id === id); if (d) d.status = status;
      if (_current && _current.id === id) { _current.status = status; _renderDetail(); } else _renderList();
      _toast('Status → ' + STATUS_LABEL[status]);
    } catch (e) { _toast('Failed: ' + e.message, true); }
  }
  async function _saveNotes(id, notes) {
    try { await window.supaWrite('deal_tracking', 'PATCH', { notes, updated_at: new Date().toISOString() }, `?id=eq.${id}`); if (_current) _current.notes = notes; } catch (e) { _toast('Failed to save notes: ' + e.message, true); }
  }
  async function _rescore(id, reextract) {
    const btn = document.getElementById('dtRescoreBtn'); if (btn) { btn.disabled = true; btn.innerHTML = '<span class="dt-spin" style="border-color:rgba(0,0,0,.2);border-top-color:#0ea5e9"></span>Scoring…'; }
    try {
      await _callIntake({ dealId: id, reextract: !!reextract });
      await _load();
      _current = await _loadOne(id); _renderDetail();
      _toast(reextract ? 'Re-extracted and re-scored' : 'Re-scored');
    } catch (e) { _toast('Re-score failed: ' + e.message, true); if (btn) { btn.disabled = false; btn.textContent = '↻ Re-score'; } }
  }
  async function _emailReport(id) {
    const d = _current && _current.id === id ? _current : await _loadOne(id);
    if (!d?.report_html) { _toast('No report to send', true); return; }
    const u = window.currentUser || {};
    const to = prompt('Send the opportunity report to (comma-separated emails):', d.submitted_by || u.email || '');
    if (!to) return;
    const sig = `<p>Thank you,<br>First Mile AI Assistant</p><p>362 Fifth Avenue, 9th Floor<br>New York, NY 10001<br>(201) 549-9232 (text enabled)<br><a href="https://firstmilecap.com">FirstMileCap.com</a></p><img src="https://admin.firstmilecap.com/assets/First_Mile_Capital_Logo_RGB.png" alt="First Mile Capital" style="width:200px;margin-top:8px;">`;
    try {
      const r = await fetch(`${window.SUPABASE_URL}/functions/v1/send-email`, {
        method: 'POST', headers: { Authorization: 'Bearer ' + window.SUPABASE_KEY, apikey: window.SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: to.split(',').map((s) => s.trim()).filter(Boolean), subject: `Opportunity Report — ${d.deal_name || 'Prospective deal'}`, body: `<p>Opportunity report for <b>${esc(d.deal_name || '')}</b>, requested by ${esc(u.name || u.email || 'the team')}.</p>` + d.report_html + '<br>' + sig, bodyType: 'HTML', sentBy: u.email || 'deal-tracking' }),
      });
      if (!r.ok) throw new Error(await r.text());
      await window.supaWrite('deal_tracking', 'PATCH', { replied_at: new Date().toISOString() }, `?id=eq.${id}`);
      _toast('Report emailed to ' + to);
    } catch (e) { _toast('Send failed: ' + e.message, true); }
  }
  async function _requestApproval(id) {
    const d = _current && _current.id === id ? _current : await _loadOne(id);
    if (!d) return;
    let email = d.broker_email;
    if (!email) {
      email = prompt("Broker's email address (the person who originally sent the deal):", '');
      if (!email || !/@/.test(email)) return;
      const name = prompt("Broker's name (optional):", d.broker_name || '') || null;
      try { await window.supaWrite('deal_tracking', 'PATCH', { broker_email: email.trim(), broker_name: name, broker_reply_status: 'pending_request', broker_reply_draft: null, updated_at: new Date().toISOString() }, `?id=eq.${id}`); } catch (e) { _toast('Failed to save broker: ' + e.message, true); return; }
    } else if (d.broker_reply_status === 'pending' && !confirm('An approval request is already with Ricky. Send it again?')) return;
    const btn = document.getElementById('dtBrokerBtn'); if (btn) { btn.disabled = true; btn.innerHTML = '<span class="dt-spin" style="border-color:rgba(0,0,0,.2);border-top-color:#0ea5e9"></span>Sending…'; }
    try {
      await _callIntake({ action: 'send_approval', dealId: id, force: true });
      await _load(); _current = await _loadOne(id); _renderDetail();
      _toast('Draft sent to Ricky for approval');
    } catch (e) { _toast('Failed: ' + e.message, true); if (btn) { btn.disabled = false; btn.textContent = '✉ Broker reply → Ricky'; } }
  }
  async function _delete(id) {
    if (!confirm('Delete this deal from Deal Tracking? This cannot be undone.')) return;
    try { await window.supaWrite('deal_tracking', 'DELETE', null, `?id=eq.${id}`); await _load(); _backToList(); _toast('Deal deleted'); } catch (e) { _toast('Delete failed: ' + e.message, true); }
  }

  // ── Public API ───────────────────────────────────────────
  window.dtOpen = (id) => _openDeal(id);
  window.dtBack = () => _backToList();
  window.dtFilter = (f) => { _filter = f; _renderList(); };
  window.dtSearch = (v) => { _q = v || ''; _renderTable(); };
  window.dtSort = (k) => { if (_sort.key === k) _sort.dir = _sort.dir === 'asc' ? 'desc' : 'asc'; else _sort = { key: k, dir: k === 'deal_name' || k === 'market_name' || k === 'asset_type' ? 'asc' : 'desc' }; _renderTable(); };
  window.dtRefresh = async () => { try { await _load(); _current ? (_current = await _loadOne(_current.id), _renderDetail()) : _renderList(); _toast('Refreshed'); } catch (e) { _toast(e.message, true); } };
  window.dtSetStatus = _setStatus;
  window.dtSaveNotes = _saveNotes;
  window.dtRescore = _rescore;
  window.dtEmailReport = _emailReport;
  window.dtDelete = _delete;
  window.dtRequestApproval = _requestApproval;
  window.dtOpenLogModal = _openLogModal;
  window.dtCloseLogModal = _closeLogModal;
  window.dtSubmitLog = _submitLog;

  window.dealTrackingInit = async function () {
    _injectCSS();
    const root = _root(); if (!root) return;
    if (!_inited) {
      _inited = true;
      if (window.registerSubNav) window.registerSubNav('dealtracking', (sub) => { if (sub) _openDeal(sub, true); else _backToList(true); });
    }
    root.innerHTML = '<div style="padding:40px;color:#64748b">Loading deals…</div>';
    try {
      await _load();
      const deep = window.getHashParam && window.getHashParam('deal');
      if (deep) { _openDeal(deep, true); return; }
      if (_current) { _current = await _loadOne(_current.id); if (_current) { _renderDetail(); return; } }
      _renderList();
    } catch (e) {
      root.innerHTML = `<div class="dt-empty">Could not load Deal Tracking: ${esc(e.message)}<br><br><small>Has <code>migration/create-deal-tracking.sql</code> been run?</small></div>`;
    }
  };
})();

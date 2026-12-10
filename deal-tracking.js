/* ============================================================
   Deal Tracking & Pipeline Module — deal-tracking.js
   Two tabs: the deal list (every logged deal) and the Pipeline board
   (deals shortlisted with ☆, moved through STAGES via pipeline_stage).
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
  // List filters (Deal Tracking tab), Market Research style. Sets = multi-select chips.
  const _F0 = () => ({ rec: new Set(), tier: new Set(), ttier: new Set(), asset: new Set(), metro: '', state: '', price: '', days: '', pipe: '' });
  let _f = _F0();
  const PRICE_BANDS = { lt25: ['Under $25M', 0, 25e6], m25: ['$25M – $75M', 25e6, 75e6], m75: ['$75M – $150M', 75e6, 150e6], gt150: ['$150M+', 150e6, Infinity], none: ['No price', null, null] };
  let _tab = 'deals';            // 'deals' | 'pipeline'
  let _users = [];               // app_users for the pipeline owner picker

  // Pipeline (shortlisted deals). deal_tracking.pipeline_stage NULL = not in the pipeline.
  const STAGES = ['shortlist', 'underwriting', 'loi', 'diligence', 'closing', 'closed', 'dead'];
  const STAGE_LABEL = { shortlist: 'Shortlist', underwriting: 'Underwriting', loi: 'LOI', diligence: 'Diligence', closing: 'Closing', closed: 'Closed', dead: 'Dead' };
  const STAGE_COLOR = { shortlist: '#0ea5e9', underwriting: '#8b5cf6', loi: '#f59e0b', diligence: '#ec4899', closing: '#059669', closed: '#15803d', dead: '#94a3b8' };
  const ACTIVE_STAGES = ['shortlist', 'underwriting', 'loi', 'diligence', 'closing'];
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
      #dtRoot .dt-kpi.click { cursor:pointer; transition:border-color .15s, box-shadow .15s; }
      #dtRoot .dt-kpi.click:hover { border-color:#0ea5e9; }
      #dtRoot .dt-kpi.click.on { border-color:#0ea5e9; box-shadow:0 0 0 2px rgba(14,165,233,.18); }
      #dtRoot .dt-filters { display:flex; flex-wrap:wrap; gap:10px 18px; align-items:center; margin:-2px 0 14px; padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; }
      #dtRoot .dt-fgroup { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
      #dtRoot .dt-flabel { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:#64748b; margin-right:2px; }
      #dtRoot .dt-chip.sm { padding:3px 10px; font-size:12.5px; }
      #dtRoot .dt-fsel { border:1px solid #e2e8f0; background:#fff; border-radius:8px; padding:5px 8px; font-size:12.5px; color:#334155; font-family:inherit; max-width:200px; }
      #dtRoot .dt-fsel.on { border-color:#0ea5e9; color:#0369a1; font-weight:600; background:#f0f9ff; }
      #dtRoot .dt-clear { background:none; border:none; color:#b91c1c; font-size:12.5px; font-weight:600; cursor:pointer; padding:4px 6px; font-family:inherit; }
      #dtRoot .dt-email { border:1px solid #e2e8f0; border-radius:10px; background:#fff; margin-top:10px; overflow:hidden; }
      #dtRoot .dt-email-head { padding:12px 16px; border-bottom:1px solid #e2e8f0; background:#f8fafc; font-size:13.5px; line-height:1.6; }
      #dtRoot .dt-email-subj { font-size:16px; font-weight:700; margin-bottom:4px; }
      #dtRoot .dt-email iframe { display:block; width:100%; height:480px; border:0; background:#fff; }
      #dtRoot .dt-email-text { white-space:pre-wrap; font:14px/1.55 -apple-system,Segoe UI,sans-serif; margin:0; padding:14px 16px; background:#fff; border:0; }
      #dtRoot .dt-tabs { display:flex; gap:4px; border-bottom:1px solid #e2e8f0; margin:16px 0 16px; }
      #dtRoot .dt-tab { background:none; border:none; border-bottom:2px solid transparent; padding:9px 14px; font-size:14px; font-weight:600; color:#64748b; cursor:pointer; margin-bottom:-1px; font-family:inherit; }
      #dtRoot .dt-tab.active { color:#0f172a; border-bottom-color:#0ea5e9; }
      #dtRoot .dt-tab b { margin-left:6px; font-size:12px; background:#f1f5f9; color:#475569; border-radius:10px; padding:1px 7px; }
      #dtRoot .dt-star { background:none; border:none; font-size:18px; line-height:1; cursor:pointer; color:#cbd5e1; padding:2px; }
      #dtRoot .dt-star:hover { color:#f59e0b; }
      #dtRoot .dt-star.on { color:#f59e0b; }
      #dtRoot .dt-board { display:flex; gap:12px; overflow-x:auto; padding-bottom:12px; align-items:flex-start; }
      #dtRoot .dt-col { flex:0 0 260px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; min-height:120px; }
      #dtRoot .dt-col.muted { flex-basis:220px; opacity:.85; }
      #dtRoot .dt-col.over { border-color:#0ea5e9; background:#f0f9ff; }
      #dtRoot .dt-col-head { display:flex; justify-content:space-between; align-items:baseline; padding:10px 12px; border-top:3px solid; border-radius:10px 10px 0 0; font-size:13px; }
      #dtRoot .dt-col-head span { font-size:12px; color:#64748b; }
      #dtRoot .dt-col-body { padding:0 8px 8px; display:flex; flex-direction:column; gap:8px; }
      #dtRoot .dt-col-empty { color:#cbd5e1; text-align:center; padding:16px 0; font-size:13px; }
      #dtRoot .dt-card { background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:10px; cursor:pointer; box-shadow:0 1px 2px rgba(15,23,42,.04); }
      #dtRoot .dt-card:hover { border-color:#0ea5e9; }
      #dtRoot .dt-card.dragging { opacity:.5; }
      #dtRoot .dt-card-top { display:flex; justify-content:space-between; gap:6px; align-items:flex-start; }
      #dtRoot .dt-card-top .dt-name { font-size:13.5px; }
      #dtRoot .dt-card-nums { display:flex; gap:10px; flex-wrap:wrap; font-size:12.5px; margin-top:6px; color:#334155; font-weight:600; }
      #dtRoot .dt-next { width:100%; box-sizing:border-box; margin-top:8px; border:1px dashed #e2e8f0; border-radius:6px; padding:5px 8px; font-size:12.5px; font-family:inherit; }
      #dtRoot .dt-next:focus { border-style:solid; border-color:#0ea5e9; outline:none; }
      #dtRoot .dt-card-foot { display:flex; gap:6px; margin-top:6px; }
      #dtRoot .dt-card-foot select { flex:1; min-width:0; font-size:12px; padding:3px 4px; border:1px solid #e2e8f0; border-radius:6px; background:#fff; font-family:inherit; }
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
  const stagePill = (st) => (st ? `<span class="pill" style="background:${STAGE_COLOR[st] || '#94a3b8'}">${esc(STAGE_LABEL[st] || st)}</span>` : '');
  const starBtn = (d) => `<button class="dt-star ${d.pipeline_stage ? 'on' : ''}" onclick="event.stopPropagation();dtShortlist('${d.id}')" title="${d.pipeline_stage ? 'In pipeline (' + (STAGE_LABEL[d.pipeline_stage] || '') + ') — click to remove' : 'Shortlist: add to the pipeline'}">${d.pipeline_stage ? '★' : '☆'}</button>`;
  const _me = () => { const u = window.currentUser || {}; return u.email || ''; };
  const _daysSince = (t) => (t ? Math.max(0, Math.floor((Date.now() - new Date(t)) / 864e5)) : null);
  function _syncTabHash() {
    if (_current || !history.replaceState) return;
    const want = '#dealtracking' + (_tab === 'pipeline' ? '&tab=pipeline' : '');
    if (location.hash.startsWith('#dealtracking') && location.hash !== want) history.replaceState({ view: 'dealtracking', sub: null }, '', want);
  }

  // ── Data ─────────────────────────────────────────────────
  async function _load() {
    _deals = await window.supaFetch('deal_tracking', '?select=id,created_at,updated_at,source,submitted_by,submitted_by_name,email_subject,deal_name,address,city,state,asset_type,deal_type,sf,units,asking_price,price_psf,noi,cap_rate,occupancy_pct,market_id,market_name,market_distance_mi,market_score_res,market_tier_res,market_score_office,market_tier_office,market_rank_office,market_rank_res,scoring_view,opportunity_score,opportunity_tier,town_score:extracted->>town_score,area_n:extracted->area->>n,recommendation,status,notes,replied_at,broker_email,broker_name,broker,seller,key_tenants,pipeline_stage,pipeline_added_at,pipeline_added_by,pipeline_owner,pipeline_next_step,pipeline_updated_at,broker_reply_status,broker_reply_sent_at,mkt:market_research_markets(nearest_top50_city)&order=created_at.desc&limit=1000');
    _deals.forEach((d) => { d.metro = (d.mkt && d.mkt.nearest_top50_city) || null; delete d.mkt; });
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
  // Matched town's own Market Research tier, in the deal's scoring view (office or residential).
  const _townTier = (d) => (d.scoring_view === 'office' ? d.market_tier_office : d.market_tier_res) || null;
  function _passes(d, skip) {
    const f = _f;
    if (skip !== 'rec' && f.rec.size && !f.rec.has(d.recommendation || '—')) return false;
    if (skip !== 'tier' && f.tier.size && !f.tier.has(String(d.opportunity_tier || '—'))) return false;
    if (skip !== 'ttier' && f.ttier.size && !f.ttier.has(String(_townTier(d) || '—'))) return false;
    if (f.metro && (d.metro || '—') !== f.metro) return false;
    if (f.state && (d.state || '—') !== f.state) return false;
    if (skip !== 'asset' && f.asset.size && !f.asset.has(d.asset_type || '—')) return false;
    if (f.price) {
      const b = PRICE_BANDS[f.price], p = Number(d.asking_price);
      if (f.price === 'none') { if (d.asking_price != null && p > 0) return false; }
      else if (!(p >= b[1] && p < b[2])) return false;
    }
    if (f.days && Date.now() - new Date(d.created_at) > Number(f.days) * 864e5) return false;
    if (f.pipe === 'in' && !d.pipeline_stage) return false;
    if (f.pipe === 'out' && d.pipeline_stage) return false;
    return true;
  }
  const _activeFilters = () => _f.rec.size + _f.tier.size + _f.ttier.size + _f.asset.size + ['metro', 'state', 'price', 'days', 'pipe'].filter((k) => _f[k]).length + (_filter !== 'all' ? 1 : 0) + (_q.trim() ? 1 : 0);
  function _renderFilters() {
    const el = document.getElementById('dtFilterBar'); if (!el) return;
    const base = _deals.filter((d) => (_filter === 'all' || d.status === _filter) && _matches(d));
    const cnt = (fn) => base.filter(fn).length;
    const optList = (key, label, getter, labeller) => {
      const m = new Map();
      base.forEach((d) => { const v = getter(d) || '—'; m.set(v, (m.get(v) || 0) + 1); });
      const vals = [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
      if (_f[key] && !m.has(_f[key])) vals.push([_f[key], 0]);
      return `<select class="dt-fsel ${_f[key] ? 'on' : ''}" onchange="dtSetFilter('${key}', this.value)"><option value="">${label}: all</option>${vals.map(([v, n]) => `<option value="${esc(v)}" ${_f[key] === v ? 'selected' : ''}>${esc(labeller ? labeller(v) : v === '—' ? 'Unknown' : v)} (${n})</option>`).join('')}</select>`;
    };
    const recChip = (r) => `<span class="dt-chip sm ${_f.rec.has(r) ? 'active' : ''}" onclick="dtToggle('rec','${r}')" ${_f.rec.has(r) ? `style="background:${REC_COLOR[r]};border-color:${REC_COLOR[r]}"` : ''}>${r}<b>${cnt((d) => d.recommendation === r && _passes(d, 'rec'))}</b></span>`;
    const tierChip = (t) => `<span class="dt-chip sm ${_f.tier.has(t) ? 'active' : ''}" onclick="dtToggle('tier','${t}')" ${_f.tier.has(t) ? `style="background:${TIER_COLOR[t]};border-color:${TIER_COLOR[t]}"` : ''}>Tier ${t}<b>${cnt((d) => String(d.opportunity_tier) === t && _passes(d, 'tier'))}</b></span>`;
    const ttierChip = (t) => `<span class="dt-chip sm ${_f.ttier.has(t) ? 'active' : ''}" onclick="dtToggle('ttier','${t}')" ${_f.ttier.has(t) ? `style="background:${TIER_COLOR[t]};border-color:${TIER_COLOR[t]}"` : ''}>Tier ${t}<b>${cnt((d) => String(_townTier(d)) === t && _passes(d, 'ttier'))}</b></span>`;
    const assetLabel = (v) => (v === '—' ? 'Unknown' : v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()));
    const assetVals = [...new Set(_deals.map((d) => d.asset_type || '—'))].sort((a, b) => (a === '—') - (b === '—') || _deals.filter((d) => (d.asset_type || '—') === b).length - _deals.filter((d) => (d.asset_type || '—') === a).length);
    const assetChip = (v) => `<span class="dt-chip sm ${_f.asset.has(v) ? 'active' : ''}" onclick="dtToggle('asset','${esc(v)}')">${esc(assetLabel(v))}<b>${cnt((d) => (d.asset_type || '—') === v && _passes(d, 'asset'))}</b></span>`;
    const sel = (key, label, opts) => `<select class="dt-fsel ${_f[key] ? 'on' : ''}" onchange="dtSetFilter('${key}', this.value)"><option value="">${label}</option>${opts.map(([v, l]) => `<option value="${v}" ${_f[key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const n = _activeFilters();
    el.innerHTML = `
      <div class="dt-fgroup"><span class="dt-flabel">Recommendation</span>${['Pursue', 'Review', 'Pass'].map(recChip).join('')}</div>
      <div class="dt-fgroup"><span class="dt-flabel">Asset class</span>${assetVals.map(assetChip).join('')}</div>
      <div class="dt-fgroup"><span class="dt-flabel" title="Area score: distance-weighted average of the 10 nearest researched towns">Opportunity tier</span>${['1', '2', '3', '4'].map(tierChip).join('')}</div>
      <div class="dt-fgroup"><span class="dt-flabel" title="The matched town's own Market Research tier, in the deal's view (office or residential)">Town tier</span>${['1', '2', '3', '4'].map(ttierChip).join('')}</div>
      <div class="dt-fgroup">
        ${optList('metro', 'Metro', (d) => d.metro)}
        ${optList('state', 'State', (d) => d.state)}
        ${sel('price', 'Price: any', Object.entries(PRICE_BANDS).map(([k, v]) => [k, v[0]]))}
        ${sel('days', 'Submitted: any time', [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last 12 months']])}
        ${sel('pipe', 'Pipeline: any', [['in', 'In pipeline'], ['out', 'Not in pipeline']])}
        ${n ? `<button class="dt-clear" onclick="dtClearFilters()">✕ Clear filters (${n})</button>` : ''}
      </div>`;
  }
  // Search box: every word must appear somewhere in the deal's text fields.
  function _matches(d) {
    const words = _q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = [d.deal_name, d.address, d.city, d.state, d.asset_type, d.deal_type, d.email_subject, d.market_name,
      d.broker, d.broker_name, d.broker_email, d.seller, d.submitted_by, d.submitted_by_name, d.notes, d.recommendation,
      d.pipeline_next_step, d.pipeline_owner, d.pipeline_stage && STAGE_LABEL[d.pipeline_stage],
      typeof d.key_tenants === 'string' ? d.key_tenants : JSON.stringify(d.key_tenants || '')].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  }
  function _filtered() {
    let rows = _filter === 'all' ? _deals.slice() : _deals.filter((d) => d.status === _filter);
    rows = rows.filter((d) => _matches(d) && _passes(d));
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

    const inPipe = _deals.filter((d) => d.pipeline_stage);
    const activePipe = inPipe.filter((d) => ACTIVE_STAGES.includes(d.pipeline_stage));
    _syncTabHash();
    const tabs = `
      <div class="dt-tabs" role="tablist">
        <button class="dt-tab ${_tab === 'deals' ? 'active' : ''}" role="tab" onclick="dtTab('deals')">Deal Tracking <b>${_deals.length}</b></button>
        <button class="dt-tab ${_tab === 'pipeline' ? 'active' : ''}" role="tab" onclick="dtTab('pipeline')">★ Pipeline <b>${activePipe.length}</b></button>
      </div>`;
    const search = `
        <div class="dt-search">
          <input id="dtSearch" type="search" placeholder="Search deal, address, town, broker, tenant…" value="${esc(_q)}" oninput="dtSearch(this.value)" autocomplete="off">
          <span id="dtSearchCount"></span>
        </div>`;
    const head = `
      <div class="dt-head">
        <div>
          <h2>Deal Tracking &amp; Pipeline</h2>
          <p>Prospective deals emailed to <b>aiassistant@firstmilecap.com</b> are logged here automatically, matched to the nearest town in Market Research, scored, and the sender gets an opportunity report back. You can also paste a deal below.</p>
        </div>
        <div class="dt-actions">
          <button class="dt-btn" onclick="dtRefresh()">↻ Refresh</button>
          <button class="dt-btn primary" onclick="dtOpenLogModal()">+ Log Deal</button>
        </div>
      </div>${tabs}`;

    if (_tab === 'pipeline') {
      const sum = (arr) => arr.reduce((a, d) => a + (Number(d.asking_price) || 0), 0);
      root.innerHTML = head + `
      <div class="dt-kpis">
        <div class="dt-kpi"><div class="v">${activePipe.length}</div><div class="l">Active pipeline deals</div></div>
        <div class="dt-kpi"><div class="v">${fmt$k(sum(activePipe))}</div><div class="l">Asking price, active</div></div>
        <div class="dt-kpi"><div class="v">${inPipe.filter((d) => ['loi', 'diligence', 'closing'].includes(d.pipeline_stage)).length}</div><div class="l">LOI or later</div></div>
        <div class="dt-kpi"><div class="v" style="color:#15803d">${inPipe.filter((d) => d.pipeline_stage === 'closed').length}</div><div class="l">Closed</div></div>
        <div class="dt-kpi"><div class="v" style="color:#94a3b8">${inPipe.filter((d) => d.pipeline_stage === 'dead').length}</div><div class="l">Dead</div></div>
      </div>
      <div class="dt-chips"><span class="dt-meta">Drag cards between stages, or use the stage menu on each card. Star a deal on the Deal Tracking tab to add it here.</span>${search}</div>
      <div id="dtBoard"></div>`;
      _renderBoard();
      return;
    }

    root.innerHTML = head + `
      <div class="dt-kpis">
        <div class="dt-kpi click ${!_activeFilters() ? 'on' : ''}" onclick="dtKpi('all')" title="Show all deals"><div class="v">${_deals.length}</div><div class="l">Deals logged</div></div>
        <div class="dt-kpi click ${_f.days === '30' ? 'on' : ''}" onclick="dtKpi('30d')" title="Filter: submitted in the last 30 days"><div class="v">${thirty}</div><div class="l">Last 30 days</div></div>
        <div class="dt-kpi click ${_f.rec.size === 1 && _f.rec.has('Pursue') ? 'on' : ''}" onclick="dtKpi('pursue')" title="Filter: recommendation = Pursue"><div class="v" style="color:#059669">${pursue}</div><div class="l">Recommended pursue</div></div>
        <div class="dt-kpi click ${_filter === 'pursuing' ? 'on' : ''}" onclick="dtKpi('pursuing')" title="Filter: status = Pursuing"><div class="v">${counts.pursuing}</div><div class="l">Actively pursuing</div></div>
        <div class="dt-kpi click ${_sort.key === 'opportunity_score' ? 'on' : ''}" onclick="dtKpi('score')" title="Sort by opportunity score, highest first"><div class="v">${avg}</div><div class="l">Avg. opportunity score</div></div>
      </div>
      <div class="dt-chips">
        <span class="dt-chip ${_filter === 'all' ? 'active' : ''}" onclick="dtFilter('all')">All<b>${counts.all}</b></span>
        ${STATUSES.map((s) => `<span class="dt-chip ${_filter === s ? 'active' : ''}" onclick="dtFilter('${s}')">${STATUS_LABEL[s]}<b>${counts[s]}</b></span>`).join('')}
        ${search}
      </div>
      <div class="dt-filters" id="dtFilterBar"></div>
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
          <th style="width:28px" title="Shortlist into the pipeline"></th>${th('Deal', 'deal_name')}${th('Asset', 'asset_type')}${th('Price', 'asking_price', 'num')}${th('Cap', 'cap_rate', 'num')}${th('Market match', 'market_name')}${th('Opp. score', 'opportunity_score', 'num')}${th('Rec.', 'recommendation')}${th('Submitted', 'created_at')}${th('Status', 'status')}
        </tr></thead>
        <tbody>${rows.map((d) => `
          <tr class="row" onclick="dtOpen('${d.id}')">
            <td>${starBtn(d)}</td>
            <td><div class="dt-name">${d.pipeline_stage ? stagePill(d.pipeline_stage) + ' ' : ''}${esc(d.deal_name || d.email_subject || 'Untitled deal')}</div><div class="dt-sub">${esc([d.address, d.city, d.state].filter(Boolean).join(', '))}</div></td>
            <td>${esc(d.asset_type || '—')}${d.sf ? `<div class="dt-sub">${fmtN(d.sf)} SF</div>` : d.units ? `<div class="dt-sub">${fmtN(d.units)} units</div>` : ''}</td>
            <td class="num">${fmt$k(d.asking_price)}${d.price_psf ? `<div class="dt-sub">${fmt$(d.price_psf)}/SF</div>` : ''}</td>
            <td class="num">${d.cap_rate != null ? Number(d.cap_rate).toFixed(2) + '%' : '—'}</td>
            <td>${d.market_name ? `${esc(d.market_name)} <span class="dt-sub" style="display:inline">${d.market_distance_mi != null ? Number(d.market_distance_mi).toFixed(1) + ' mi' : ''}</span><div class="dt-sub">Office ${tierPill(d.market_tier_office)} ${d.market_score_office ?? '—'} &nbsp; Res ${tierPill(d.market_tier_res)} ${d.market_score_res ?? '—'}</div>` : '<span style="color:#94a3b8">no match</span>'}</td>
            <td class="num"><b style="font-size:15px">${d.opportunity_score != null ? Number(d.opportunity_score).toFixed(1) : '—'}</b> ${tierPill(d.opportunity_tier)}<div class="dt-sub">${d.scoring_view || ''} view${d.area_n ? ` · area of ${d.area_n} · town ${d.town_score ?? '—'}` : ''}</div></td>
            <td>${recPill(d.recommendation)}${d.broker_reply_status === 'pending' || d.broker_reply_status === 'sent' ? '<div style="margin-top:3px">' + brokerPill(d, true) + '</div>' : ''}</td>
            <td>${fmtDate(d.created_at)}<div class="dt-sub">${esc(d.submitted_by_name || d.submitted_by || d.source || '')}</div></td>
            <td>${statusSel(d)}</td>
          </tr>`).join('')}</tbody>
      </table>` : `<div class="dt-empty">${_activeFilters() && !(_filter !== 'all' && _activeFilters() === 1) ? 'No deals match the current filters' + (_q.trim() ? ' and “' + esc(_q.trim()) + '”' : '') + '. <a href="javascript:dtClearFilters()">Clear filters</a>' : _q.trim() ? 'No deals match “' + esc(_q.trim()) + '”' + (_filter === 'all' ? '' : ' with status "' + STATUS_LABEL[_filter] + '"') + '.' : 'No deals ' + (_filter === 'all' ? 'logged yet' : 'with status "' + STATUS_LABEL[_filter] + '"') + '.<br><br>Forward a deal email to <b>aiassistant@firstmilecap.com</b> or click <b>+ Log Deal</b>.'}</div>`}
    `;
    const cnt = document.getElementById('dtSearchCount');
    if (cnt) cnt.textContent = _activeFilters() ? rows.length + ' of ' + _deals.length + ' deals' : '';
    _renderFilters();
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
      try { em = (await window.supaFetch('emails', `?select=id,from_address,from_name,to_addresses,cc_addresses,subject,received_at,has_attachments,body_html,body_text&id=eq.${encodeURIComponent(d.source_email_id)}&limit=1`))[0] || null; }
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
      `;
    if (em) _renderEmail(em);
  }

  // "Original submission" as the email looked: header block + the HTML body in a sandboxed iframe
  // (no scripts; allow-same-origin only so we can size the frame to its content).
  function _renderEmail(em) {
    const box = document.getElementById('dtOrig'); if (!box) return;
    const ppl = (arr) => (Array.isArray(arr) ? arr : []).map((p) => (p && (p.name || p.email) ? `${esc(p.name || '')}${p.email ? ` <span class="dt-meta">&lt;${esc(p.email)}&gt;</span>` : ''}` : '')).filter(Boolean).join(', ');
    const when = em.received_at ? new Date(em.received_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    box.innerHTML = `
      <div class="dt-email">
        <div class="dt-email-head">
          <div class="dt-email-subj">${esc(em.subject || '(no subject)')}</div>
          <div><b>${esc(em.from_name || em.from_address || '')}</b>${em.from_address ? ` <span class="dt-meta">&lt;${esc(em.from_address)}&gt;</span>` : ''}<span class="dt-meta" style="float:right">${esc(when)}</span></div>
          ${ppl(em.to_addresses) ? `<div class="dt-meta">To: ${ppl(em.to_addresses)}</div>` : ''}
          ${ppl(em.cc_addresses) ? `<div class="dt-meta">Cc: ${ppl(em.cc_addresses)}</div>` : ''}
          ${em.has_attachments ? `<div class="dt-meta">📎 This email had attachments. They aren't stored on the portal; open the email in the aiassistant@ mailbox to get them.</div>` : ''}
        </div>
        <iframe id="dtSrcFrame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="Original email"></iframe>
      </div>`;
    const f = document.getElementById('dtSrcFrame');
    const body = em.body_html || `<pre style="white-space:pre-wrap;font:14px/1.5 -apple-system,sans-serif">${esc(em.body_text || '')}</pre>`;
    f.addEventListener('load', () => {
      try { const h = f.contentDocument.documentElement.scrollHeight; f.style.height = Math.min(Math.max(h + 8, 160), 1400) + 'px'; } catch (e) { /* keep default height */ }
    });
    f.srcdoc = `<!doctype html><meta charset="utf-8"><base target="_blank"><style>html,body{margin:0}body{padding:14px 16px;font:14px/1.5 -apple-system,Segoe UI,Calibri,sans-serif;color:#1e293b;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>${body}`;
  }
  // Manually logged deals (no email): show the pasted text readably — decode entities, restore line breaks.
  function _readableText(t) {
    const div = document.createElement('textarea'); div.innerHTML = String(t || ''); let s = div.value.replace(/\u00a0/g, ' ');
    if (!/\n/.test(s)) s = s.replace(/\s+(From|Sent|Date|To|Cc|Subject):\s/g, '\n$1: ').replace(/(Subject: [^\n]{0,200}?)\s{2,}/, '$1\n\n');
    return s.replace(/[ \t]+/g, ' ').trim();
  }

  function _renderDetail() {
    const d = _current, root = _root(); if (!d || !root) return;
    const a = d.assessment || {};
    root.innerHTML = `
      <button class="dt-back" onclick="dtBack()">← Back to ${_tab === 'pipeline' ? 'Pipeline' : 'Deal Tracking'}</button>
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
          ${d.pipeline_stage
            ? `<select class="dt-status" title="Pipeline stage" onchange="dtSetStage('${d.id}', this.value)" style="border-color:${STAGE_COLOR[d.pipeline_stage]};font-weight:600">${STAGES.map((st) => `<option value="${st}" ${d.pipeline_stage === st ? 'selected' : ''}>★ ${STAGE_LABEL[st]}</option>`).join('')}<option value="">Remove from pipeline</option></select>`
            : `<button class="dt-btn primary" onclick="dtSetStage('${d.id}','shortlist')" title="Shortlist this deal into the pipeline">☆ Add to Pipeline</button>`}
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
      <details class="dt-raw" open><summary style="cursor:pointer;font-weight:600">Original submission</summary>
        <div id="dtOrig"><div class="dt-email"><pre class="dt-email-text">${esc(_readableText(d.raw_text) || '(none)')}</pre></div></div>
        ${d.raw_text ? `<details style="margin-top:8px"><summary class="dt-meta" style="cursor:pointer">Text the AI read</summary><pre>${esc(_readableText(d.raw_text))}</pre></details>` : ''}
      </details>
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

  // ── Pipeline board ───────────────────────────────────────
  function _renderBoard() {
    const el = document.getElementById('dtBoard'); if (!el) return;
    const rows = _deals.filter((d) => d.pipeline_stage && _matches(d));
    const cnt = document.getElementById('dtSearchCount');
    if (cnt) cnt.textContent = _q.trim() ? rows.length + ' match' + (rows.length === 1 ? '' : 'es') : '';
    const ownerOpts = (d) => `<option value="">Owner…</option>` + _users.map((u) => `<option value="${esc(u.email)}" ${d.pipeline_owner === u.email ? 'selected' : ''}>${esc(u.name || u.email)}</option>`).join('')
      + (d.pipeline_owner && !_users.some((u) => u.email === d.pipeline_owner) ? `<option value="${esc(d.pipeline_owner)}" selected>${esc(d.pipeline_owner)}</option>` : '');
    const card = (d) => {
      const days = _daysSince(d.pipeline_updated_at || d.pipeline_added_at);
      return `<div class="dt-card" draggable="true" data-id="${d.id}" onclick="dtOpen('${d.id}')">
        <div class="dt-card-top"><div class="dt-name">${esc(d.deal_name || d.email_subject || 'Untitled deal')}</div>${recPill(d.recommendation)}</div>
        <div class="dt-sub">${esc([d.city, d.state].filter(Boolean).join(', ') || d.address || '—')} · ${esc(d.asset_type || '—')}</div>
        <div class="dt-card-nums"><span>${fmt$k(d.asking_price)}</span><span>${d.cap_rate != null ? Number(d.cap_rate).toFixed(2) + '% cap' : '— cap'}</span><span>${d.opportunity_score != null ? Number(d.opportunity_score).toFixed(1) : '—'} ${tierPill(d.opportunity_tier)}</span></div>
        <input class="dt-next" placeholder="Next step…" value="${esc(d.pipeline_next_step || '')}" onclick="event.stopPropagation()" onkeydown="if(event.key==='Enter')this.blur()" onblur="dtPipeField('${d.id}','pipeline_next_step',this.value)">
        <div class="dt-card-foot" onclick="event.stopPropagation()">
          <select onchange="dtPipeField('${d.id}','pipeline_owner',this.value)">${ownerOpts(d)}</select>
          <select onchange="dtSetStage('${d.id}',this.value)">${STAGES.map((st) => `<option value="${st}" ${d.pipeline_stage === st ? 'selected' : ''}>${STAGE_LABEL[st]}</option>`).join('')}<option value="">Remove from pipeline</option></select>
        </div>
        <div class="dt-sub" style="margin-top:4px">${days != null ? (days === 0 ? 'moved today' : days + 'd in stage') : ''}</div>
      </div>`;
    };
    el.innerHTML = `<div class="dt-board">${STAGES.map((st) => {
      const list = rows.filter((d) => d.pipeline_stage === st).sort((a, b) => new Date(b.pipeline_updated_at || 0) - new Date(a.pipeline_updated_at || 0));
      const total = list.reduce((a, d) => a + (Number(d.asking_price) || 0), 0);
      return `<div class="dt-col ${ACTIVE_STAGES.includes(st) ? '' : 'muted'}" data-stage="${st}">
        <div class="dt-col-head" style="border-top-color:${STAGE_COLOR[st]}"><b>${STAGE_LABEL[st]}</b><span>${list.length}${total ? ' · ' + fmt$k(total) : ''}</span></div>
        <div class="dt-col-body">${list.map(card).join('') || '<div class="dt-col-empty">—</div>'}</div>
      </div>`;
    }).join('')}</div>`;
    // drag & drop between stage columns
    el.querySelectorAll('.dt-card').forEach((c) => c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', c.dataset.id); c.classList.add('dragging'); }));
    el.querySelectorAll('.dt-card').forEach((c) => c.addEventListener('dragend', () => c.classList.remove('dragging')));
    el.querySelectorAll('.dt-col').forEach((col) => {
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', (e) => { e.preventDefault(); col.classList.remove('over'); const id = e.dataTransfer.getData('text/plain'); if (id) _setStage(id, col.dataset.stage); });
    });
  }
  async function _loadUsers() {
    if (_users.length) return;
    try { _users = ((await window.supaFetch('app_users', '?select=email,display_name&order=display_name.asc')) || []).map((u) => ({ email: u.email, name: u.display_name })); _users = _users.filter((u) => u.email && !/aiassistant@/i.test(u.email)); } catch (e) { _users = []; }
  }
  function _refreshView() {
    if (_current) _renderDetail();
    else if (_tab === 'pipeline') { _renderList(); }
    else _renderTable();
  }
  async function _patchDeal(id, patch) {
    await window.supaWrite('deal_tracking', 'PATCH', patch, `?id=eq.${id}`);
    const d = _deals.find((x) => x.id === id); if (d) Object.assign(d, patch);
    if (_current && _current.id === id) Object.assign(_current, patch);
  }
  async function _setStage(id, stage) {
    const d = _deals.find((x) => x.id === id) || (_current && _current.id === id ? _current : null);
    const now = new Date().toISOString();
    if (!stage) {
      if (d && d.pipeline_stage && d.pipeline_stage !== 'shortlist' && !confirm(`Remove "${d.deal_name || 'this deal'}" from the pipeline? Its stage (${STAGE_LABEL[d.pipeline_stage]}), owner and next step are cleared.`)) { _refreshView(); return; }
      try { await _patchDeal(id, { pipeline_stage: null, pipeline_owner: null, pipeline_next_step: null, pipeline_added_at: null, pipeline_added_by: null, pipeline_updated_at: now }); _toast('Removed from pipeline'); } catch (e) { _toast('Failed: ' + e.message, true); }
      _current ? _renderDetail() : _renderList(); return;
    }
    if (d && d.pipeline_stage === stage) return;
    const patch = { pipeline_stage: stage, pipeline_updated_at: now };
    if (!d || !d.pipeline_stage) Object.assign(patch, { pipeline_added_at: now, pipeline_added_by: _me() || null, pipeline_owner: (d && d.pipeline_owner) || _me() || null });
    try { await _patchDeal(id, patch); _toast((d && d.pipeline_stage ? 'Stage → ' : 'Added to pipeline: ') + STAGE_LABEL[stage]); } catch (e) { _toast('Failed: ' + e.message, true); }
    _current ? _renderDetail() : _renderList();
  }
  async function _shortlist(id) {
    const d = _deals.find((x) => x.id === id);
    return _setStage(id, d && d.pipeline_stage ? '' : 'shortlist');
  }
  async function _pipeField(id, field, value) {
    if (!['pipeline_owner', 'pipeline_next_step'].includes(field)) return;
    const d = _deals.find((x) => x.id === id);
    const v = (value || '').trim() || null;
    if (d && (d[field] || null) === v) return;
    try { await _patchDeal(id, { [field]: v }); _toast('Saved'); } catch (e) { _toast('Failed: ' + e.message, true); }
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
    if (!confirm('Delete this deal from Deal Tracking & Pipeline? This cannot be undone.')) return;
    try { await window.supaWrite('deal_tracking', 'DELETE', null, `?id=eq.${id}`); await _load(); _backToList(); _toast('Deal deleted'); } catch (e) { _toast('Delete failed: ' + e.message, true); }
  }

  // ── Public API ───────────────────────────────────────────
  window.dtOpen = (id) => _openDeal(id);
  window.dtBack = () => _backToList();
  window.dtFilter = (f) => { _filter = f; _renderList(); };
  window.dtSearch = (v) => { _q = v || ''; _tab === 'pipeline' ? _renderBoard() : _renderTable(); };
  window.dtTab = (t) => { _tab = t === 'pipeline' ? 'pipeline' : 'deals'; if (_tab === 'pipeline') _loadUsers().then(() => { if (_tab === 'pipeline' && !_current) _renderBoard(); }); _renderList(); };
  window.dtShortlist = _shortlist;
  window.dtToggle = (k, v) => { _f[k].has(v) ? _f[k].delete(v) : _f[k].add(v); _renderList(); };
  window.dtSetFilter = (k, v) => { _f[k] = v || ''; _renderList(); };
  window.dtClearFilters = () => { _f = _F0(); _filter = 'all'; _q = ''; _renderList(); };
  window.dtKpi = (k) => {
    if (k === 'all') { _f = _F0(); _filter = 'all'; _q = ''; }
    else if (k === '30d') _f.days = _f.days === '30' ? '' : '30';
    else if (k === 'pursue') { const on = _f.rec.size === 1 && _f.rec.has('Pursue'); _f.rec = new Set(on ? [] : ['Pursue']); }
    else if (k === 'pursuing') _filter = _filter === 'pursuing' ? 'all' : 'pursuing';
    else if (k === 'score') _sort = { key: 'opportunity_score', dir: 'desc' };
    _renderList();
  };
  window.dtSetStage = _setStage;
  window.dtPipeField = _pipeField;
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
      if (window.getHashParam && window.getHashParam('tab') === 'pipeline') { _tab = 'pipeline'; _loadUsers().then(() => { if (_tab === 'pipeline' && !_current) _renderBoard(); }); }
      const deep = window.getHashParam && window.getHashParam('deal');
      if (deep) { _openDeal(deep, true); return; }
      if (_current) { _current = await _loadOne(_current.id); if (_current) { _renderDetail(); return; } }
      _renderList();
    } catch (e) {
      root.innerHTML = `<div class="dt-empty">Could not load Deal Tracking & Pipeline: ${esc(e.message)}<br><br><small>Has <code>migration/create-deal-tracking.sql</code> been run?</small></div>`;
    }
  };
})();

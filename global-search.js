// ── Global search (top bar) ──────────────────────────────────────────────
// One box that searches across modules: deals, properties, initiatives,
// violation-tracker buildings, investor vehicles, Market Research towns and
// CRED iQ loan properties. Results open via the hash router
// (#view&param=id → popstate → registerSubNav handler).
// Shortcuts: "/" or Cmd/Ctrl+K focuses, ↑/↓/Enter/Esc navigate.
(function () {
  'use strict';

  const MIN_CHARS = 2;
  let _seq = 0, _timer = null, _items = [], _hi = -1;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function money(n) {
    if (n == null || isNaN(n)) return '';
    n = Number(n);
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function highlight(text, q) {
    const t = String(text || '');
    const i = t.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return esc(t);
    return esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length));
  }
  function canSee(view) {
    const u = window.currentUser;
    if (!u || !u.access) return view !== 'investorwaterfalls';
    if (view === 'investorwaterfalls') return u.isAdmin === true || u.access.investorwaterfalls === true;
    return u.access[view] !== false;
  }
  // PostgREST or=() filter: values are double-quoted (names contain commas).
  function orIlike(cols, q) {
    const v = q.replace(/["\\*%()]/g, ' ').trim();
    return 'or=(' + cols.map(c => `${c}.ilike."*${v}*"`).join(',') + ')';
  }
  function fetchJSON(table, query) {
    return window.supaFetch(table, query, { timeout: 8000 }).catch(e => { console.warn('[search]', table, e.message); return []; });
  }

  // Each source: view it opens, query builder, row → result item.
  const SOURCES = [
    {
      key: 'deals', label: 'Deals', view: 'dealtracking',
      run: q => fetchJSON('deal_tracking', '?select=id,deal_name,address,city,state,asset_type,asking_price,broker,status,opportunity_score,recommendation&' +
        orIlike(['deal_name', 'address', 'city', 'broker', 'seller', 'email_subject', 'market_name'], q) + '&order=created_at.desc&limit=8'),
      map: r => ({
        title: r.deal_name || r.address || 'Untitled deal',
        sub: [r.address && r.address !== r.deal_name ? r.address : '', [r.city, r.state].filter(Boolean).join(', '), r.asset_type, money(r.asking_price), r.broker].filter(Boolean).join(' · '),
        badge: r.recommendation || r.status || '',
        hash: 'dealtracking&deal=' + r.id,
      }),
    },
    {
      key: 'properties', label: 'Properties', view: 'financials',
      run: q => fetchJSON('properties', '?select=id,property_name,address,city,state,property_type,square_footage&' +
        orIlike(['property_name', 'address', 'city', 'entity_name'], q) + '&order=property_name.asc&limit=6'),
      map: r => ({
        title: r.property_name,
        sub: [r.address, [r.city, r.state].filter(Boolean).join(', '), r.square_footage ? Number(r.square_footage).toLocaleString() + ' SF' : ''].filter(Boolean).join(' · '),
        badge: 'Financials',
        hash: 'financials&prop=' + encodeURIComponent(r.property_name || ''),
      }),
    },
    {
      key: 'initiatives', label: 'Initiatives', view: 'initiatives',
      run: async q => {
        const rows = await fetchJSON('initiatives', '?select=id,name,status,category,summary&' + orIlike(['name', 'summary'], q) + '&order=updated_at.desc&limit=12');
        const u = window.currentUser;
        if (!rows.length || !u || u.isAdmin) return rows.slice(0, 6);
        const mem = await fetchJSON('initiative_members', '?select=initiative_id&email=eq.' + encodeURIComponent(u.email || ''));
        const mine = new Set(mem.map(m => m.initiative_id));
        return rows.filter(r => mine.has(r.id)).slice(0, 6);
      },
      map: r => ({
        title: r.name,
        sub: (r.summary || '').replace(/\s+/g, ' ').slice(0, 110),
        badge: r.status || '',
        hash: 'initiatives&project=' + r.id,
      }),
    },
    {
      key: 'violations', label: 'Violation Tracker', view: 'violationtracker',
      run: q => fetchJSON('violation_properties', '?select=id,name,address,municipality,state,health,open_count&' +
        orIlike(['name', 'address', 'bbl', 'bin', 'municipality'], q) + '&limit=5'),
      map: r => ({
        title: r.name,
        sub: [r.address, r.municipality, r.open_count != null ? r.open_count + ' open' : ''].filter(Boolean).join(' · '),
        badge: r.health ? ({ red: '● Red', amber: '● Amber', green: '● Green', na: 'Not covered' }[r.health] || r.health) : '',
        hash: 'violationtracker&prop=' + r.id,
      }),
    },
    {
      key: 'vehicles', label: 'Investor Waterfalls', view: 'investorwaterfalls',
      run: q => fetchJSON('iw_vehicles', '?select=id,name,property_name,entity_name,kind,status&' +
        orIlike(['name', 'property_name', 'entity_name'], q) + '&order=sort.asc&limit=5'),
      map: r => ({
        title: r.name,
        sub: [r.entity_name, r.property_name, (r.kind || '').replace(/_/g, ' ')].filter(Boolean).join(' · '),
        badge: r.status || '',
        hash: 'investorwaterfalls&vehicle=' + r.id,
      }),
    },
    {
      key: 'towns', label: 'Market Research towns', view: 'marketresearch',
      run: q => fetchJSON('market_research_markets', '?select=id,name,population,score,tier,office_score,office_tier,phase&name=ilike.' +
        encodeURIComponent('*' + q.replace(/["\\*%()]/g, ' ').trim() + '*') + '&order=phase.asc,office_score.desc.nullslast&limit=6'),
      map: r => ({
        title: r.name,
        sub: [r.population ? 'Pop ' + Number(r.population).toLocaleString() : '',
              r.office_score != null ? 'Office ' + Number(r.office_score).toFixed(1) + ' T' + r.office_tier : '',
              r.score != null ? 'Res ' + Number(r.score).toFixed(1) + ' T' + r.tier : '',
              r.phase === 'shortlisted' ? 'Shortlist' : ''].filter(Boolean).join(' · '),
        badge: r.office_tier ? 'T' + r.office_tier : '',
        hash: 'marketresearch&market=' + r.id,
      }),
    },
    {
      key: 'loans', label: 'Loan properties (CRED iQ)', view: 'marketresearch',
      minChars: 3,
      // one row per CMBS note — collapse pari-passu notes on the same property
      run: async q => {
        const rows = await fetchJSON('market_loans', '?select=id,market_id,property_name,address,city,state,property_type,current_balance,maturity_date,special_serviced,watchlist&market_id=not.is.null&' +
          orIlike(['property_name', 'address', 'loan_name', 'borrower', 'sponsor'], q) + '&order=current_balance.desc.nullslast&limit=20');
        const seen = new Map();
        rows.forEach(r => {
          const k = ((r.property_name || '') + '|' + (r.address || '')).toLowerCase();
          if (seen.has(k)) { const o = seen.get(k); o.current_balance = (+o.current_balance || 0) + (+r.current_balance || 0); }
          else seen.set(k, Object.assign({}, r));
        });
        return [...seen.values()].slice(0, 6);
      },
      map: r => ({
        title: r.property_name || r.address,
        sub: [r.address && r.address !== r.property_name ? r.address : '', [r.city, r.state].filter(Boolean).join(', '), r.property_type,
              r.current_balance ? money(r.current_balance) + ' debt' : '', r.maturity_date ? 'matures ' + String(r.maturity_date).slice(0, 7) : ''].filter(Boolean).join(' · '),
        badge: r.special_serviced ? 'SS' : r.watchlist ? 'Watchlist' : 'Loan',
        hash: 'marketresearch&market=' + r.market_id,
      }),
    },
  ];

  function css() {
    if (document.getElementById('gsStyle')) return;
    const s = document.createElement('style');
    s.id = 'gsStyle';
    s.textContent = `
      .gs-wrap { position:relative; flex:1; max-width:520px; margin:0 16px; }
      .gs-input { width:100%; box-sizing:border-box; padding:8px 12px 8px 34px; border-radius:8px; border:1px solid var(--border);
        background:var(--surface2); color:var(--text); font-size:13px; outline:none; font-family:inherit; }
      .gs-input:focus { border-color:var(--accent); background:var(--surface); }
      .gs-icon { position:absolute; left:11px; top:50%; transform:translateY(-50%); width:15px; height:15px; color:var(--text-dim); pointer-events:none; }
      .gs-kbd { position:absolute; right:9px; top:50%; transform:translateY(-50%); font-size:11px; color:var(--text-dim);
        border:1px solid var(--border); border-radius:4px; padding:0 5px; pointer-events:none; }
      .gs-input:focus ~ .gs-kbd { display:none; }
      .gs-panel { position:absolute; top:calc(100% + 6px); left:0; right:0; max-height:70vh; overflow-y:auto; z-index:2000;
        background:var(--surface); border:1px solid var(--border); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.18); display:none; }
      .gs-panel.open { display:block; }
      .gs-group { padding:8px 14px 4px; font-size:10.5px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color:var(--text-dim); }
      .gs-item { display:flex; align-items:center; gap:10px; padding:7px 14px; cursor:pointer; }
      .gs-item.hi, .gs-item:hover { background:var(--surface2); }
      .gs-main { flex:1; min-width:0; }
      .gs-title { font-size:13px; font-weight:600; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .gs-sub { font-size:11.5px; color:var(--text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:1px; }
      .gs-badge { font-size:10.5px; color:var(--text-dim); border:1px solid var(--border); border-radius:10px; padding:1px 8px; white-space:nowrap; }
      .gs-item mark { background:rgba(255,200,0,.35); color:inherit; border-radius:2px; }
      .gs-empty { padding:14px; font-size:12.5px; color:var(--text-dim); }
      @media (max-width: 767px) { .gs-wrap { margin:0 8px; } .gs-kbd { display:none; } }
    `;
    document.head.appendChild(s);
  }

  function mount() {
    const host = document.getElementById('globalSearch');
    if (!host || host.dataset.ready) return;
    host.dataset.ready = '1';
    css();
    host.className = 'gs-wrap';
    host.innerHTML = `
      <svg class="gs-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/></svg>
      <input class="gs-input" id="gsInput" type="search" autocomplete="off" spellcheck="false"
        placeholder="Search deals, properties, addresses, initiatives, towns…" aria-label="Search the admin site">
      <span class="gs-kbd">/</span>
      <div class="gs-panel" id="gsPanel" role="listbox"></div>`;
    const input = host.querySelector('#gsInput');
    input.addEventListener('input', () => { clearTimeout(_timer); _timer = setTimeout(() => search(input.value), 200); });
    input.addEventListener('focus', () => { if (input.value.trim().length >= MIN_CHARS) panel().classList.add('open'); });
    input.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', e => { if (!host.contains(e.target)) close(); });
    document.addEventListener('keydown', e => {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault(); input.focus(); input.select();
      }
    });
  }

  const panel = () => document.getElementById('gsPanel');
  function close() { const p = panel(); if (p) p.classList.remove('open'); _hi = -1; }

  async function search(raw) {
    const q = raw.trim();
    const seq = ++_seq;
    const p = panel();
    if (q.length < MIN_CHARS) { _items = []; p.innerHTML = ''; close(); return; }
    p.classList.add('open');
    if (!p.innerHTML) p.innerHTML = '<div class="gs-empty">Searching…</div>';
    const active = SOURCES.filter(s => canSee(s.view) && q.length >= (s.minChars || MIN_CHARS));
    const groups = await Promise.all(active.map(async s => {
      try { return { s, rows: (await s.run(q)) || [] }; } catch (e) { return { s, rows: [] }; }
    }));
    if (seq !== _seq) return; // a newer keystroke won
    _items = [];
    let html = '';
    groups.forEach(({ s, rows }) => {
      if (!rows.length) return;
      html += `<div class="gs-group">${esc(s.label)}</div>`;
      rows.forEach(r => {
        const it = s.map(r);
        if (!it.title) return;
        const i = _items.push(it) - 1;
        html += `<div class="gs-item" role="option" data-i="${i}">
          <div class="gs-main"><div class="gs-title">${highlight(it.title, q)}</div>${it.sub ? `<div class="gs-sub">${highlight(it.sub, q)}</div>` : ''}</div>
          ${it.badge ? `<span class="gs-badge">${esc(it.badge)}</span>` : ''}</div>`;
      });
    });
    p.innerHTML = html || `<div class="gs-empty">No matches for “${esc(q)}”.</div>`;
    _hi = _items.length ? 0 : -1;
    paintHi();
    p.querySelectorAll('.gs-item').forEach(el => {
      el.addEventListener('mousedown', e => { e.preventDefault(); go(+el.dataset.i); });
      el.addEventListener('mousemove', () => { _hi = +el.dataset.i; paintHi(); });
    });
  }

  function paintHi() {
    const p = panel();
    p.querySelectorAll('.gs-item').forEach(el => el.classList.toggle('hi', +el.dataset.i === _hi));
    const el = p.querySelector('.gs-item.hi');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  function onKey(e) {
    if (e.key === 'ArrowDown' && _items.length) { e.preventDefault(); _hi = (_hi + 1) % _items.length; paintHi(); }
    else if (e.key === 'ArrowUp' && _items.length) { e.preventDefault(); _hi = (_hi - 1 + _items.length) % _items.length; paintHi(); }
    else if (e.key === 'Enter' && _hi >= 0) { e.preventDefault(); go(_hi); }
    else if (e.key === 'Escape') { close(); e.target.blur(); }
  }

  function go(i) {
    const it = _items[i];
    if (!it) return;
    close();
    const input = document.getElementById('gsInput');
    if (input) input.blur();
    // Assigning the hash fires popstate with state=null → the router switches module
    // and hands the id to the module's registerSubNav handler (same path as pasted links).
    if (location.hash === '#' + it.hash) window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    else location.hash = it.hash;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();

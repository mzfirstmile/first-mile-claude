/* property-snapshot.js — shared renderer for the monthly property snapshot.
 *
 * Used by index.html (Property Financials → Stacking Plan / Forecast & Cash tabs)
 * and by partner-report.html (11×17 landscape partner PDF).
 * Data: table property_snapshots (kind stacking | forecast | cash), written monthly
 * by scripts/property_sync (see the README there). Needs window.supaFetch(table, query).
 *
 *   await PropSnap.load(propertyId)        → {stacking, forecast, cash} (latest of each)
 *   PropSnap.stackingHTML(snap.stacking, {compact})
 *   PropSnap.forecastHTML(snap.forecast, {compact})
 *   PropSnap.occupancyChart(snap.forecast, snap.stacking)
 *   PropSnap.cashHTML(snap.cash)
 *   PropSnap.capexHTML(snap.forecast)
 */
(function () {
  'use strict';

  const CSS = `
  .ps-ivn{margin:8px 0 6px;padding-left:18px;font-size:12px;line-height:1.35}.ps-ivn li{margin:2px 0}.ps-iv sup{font-size:.7em;margin-left:2px}.ps-cx td{padding-top:1px!important;padding-bottom:1px!important}.ps-cx .ps-pill{padding:0 4px;font-size:.85em}
  .ps-wrap{--ps-text:var(--text,#1d2433);--ps-dim:var(--text-dim,#6b7280);--ps-border:var(--border,#e3e6ea);--ps-surface:var(--surface2,#f6f7f9);color:var(--ps-text);font-size:12px}
  .ps-h{font-size:15px;font-weight:700;margin:0 0 2px}
  .ps-sub{font-size:11px;color:var(--ps-dim)}
  .ps-kpis{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-end}
  .ps-kpi b{display:block;font-size:16px;color:var(--ps-text)}
  .ps-kpi span{font-size:10.5px;color:var(--ps-dim);text-transform:uppercase;letter-spacing:.03em}
  .ps-kpi small{display:block;font-size:10.5px;color:var(--ps-dim);margin-top:2px;line-height:1.35;white-space:nowrap}
  .ps-kpis:has(small){align-items:flex-start}
  .ps-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:10.5px;color:var(--ps-dim);margin:10px 0}
  .ps-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-2px;margin-right:4px;border:1px solid rgba(0,0,0,.25)}
  .ps-bldg{display:flex;justify-content:space-between;align-items:baseline;margin:14px 0 6px;padding-bottom:4px;border-bottom:2px solid var(--ps-border);font-weight:700;font-size:13px}
  .ps-floors{display:flex;flex-direction:column;gap:3px}
  .ps-floor{display:flex;gap:4px;align-items:stretch;min-height:64px}
  .ps-flabel{width:46px;flex-shrink:0;overflow:hidden;text-align:center;word-break:break-word;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:700;font-size:12px;color:var(--ps-dim);background:var(--ps-surface);border:1px solid var(--ps-border);border-radius:6px;line-height:1.1}
  .ps-flabel small{font-weight:500;font-size:9px}
  .ps-suites{flex:1;display:flex;gap:3px;min-width:0}
  .ps-s{container-type:inline-size;padding:5px 6px;border-radius:5px;overflow:hidden;display:flex;flex-direction:column;gap:1px;line-height:1.2;position:relative}
  .ps-s .t{font-weight:700;font-size:11px;flex-shrink:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:break-word}
  .ps-s .x{font-size:11px;font-weight:700;white-space:nowrap;flex-shrink:0}
  .ps-s .x i{font-style:normal;font-weight:600;font-size:.82em;opacity:.75;margin-right:3px}
  .ps-s .m{font-size:10px;opacity:.8;overflow:hidden}
  .ps-s .m span{white-space:nowrap}
  .ps-s .r{font-size:11px;font-weight:700;white-space:nowrap}
  .ps-s .tag{position:absolute;bottom:3px;right:4px;font-size:8.5px;font-weight:700;text-transform:uppercase;background:rgba(255,255,255,.8);color:#0e5a4c;border-radius:3px;padding:0 3px}
  /* below-grade floors: a thin band */
  .ps-floor.ps-slim{flex:none!important;min-height:0!important;height:26px}
  .ps-slim .ps-flabel{flex-direction:row;gap:3px;font-size:9px;white-space:nowrap;word-break:normal;letter-spacing:-.02em;padding-left:0;padding-right:0}.ps-slim .ps-flabel small{font-size:8px}
  .ps-slim .ps-s{flex-direction:row!important;align-items:center;gap:8px;padding:1px 6px!important;white-space:nowrap}
  .ps-slim .ps-s .t,.ps-slim .ps-s .x,.ps-slim .ps-s .r,.ps-slim .ps-s .m{font-size:10px!important}
  .ps-slim .ps-s .t{display:block;flex-shrink:1;min-width:0;white-space:nowrap;text-overflow:ellipsis}
  .ps-slim .ps-s .tag{position:static;align-self:center}
  .ps-slim .ps-s .m,.ps-slim .ps-s .r,.ps-slim .ps-s .x{flex-shrink:0}
  @container (max-width:330px){.ps-slim .ps-s{gap:5px}.ps-slim .ps-s .m span:not(:last-child){display:none}}
  @container (max-width:92px){.ps-slim .ps-s .m,.ps-slim .ps-s .r{display:none}}
  .ps-dense .ps-s{display:block;padding:3px 6px;line-height:1.15}
  .ps-dense .ps-s .x,.ps-dense .ps-s .r{display:inline-block;margin-right:8px}
  .ps-dense .ps-slim .ps-s{display:flex}
  @container (max-width:92px){.ps-dense .ps-s .m span{display:inline!important}.ps-dense .ps-s .m span:last-child{margin-left:4px}}
  /* narrow suites: smaller type, suite # and SF on their own lines; the LXD line is never cut */
  @container (max-width:92px){.ps-s .t{font-size:10px!important;line-height:1.12;-webkit-line-clamp:3}.ps-s .x,.ps-s .r{font-size:10px!important}.ps-s .m{font-size:9px}.ps-s .m span{display:block}.ps-s .m .dot{display:none}.ps-s .tag{position:static;align-self:flex-start}}
  @container (max-width:54px){.ps-s .t{font-size:8.5px!important}.ps-s .x,.ps-s .r{font-size:9px!important}.ps-s .x i{display:none}.ps-s .m{font-size:8px}}
  .ps-pipe{margin-top:10px;font-size:11px;color:var(--ps-dim)}
  .ps-pipe b{color:var(--ps-text)}
  table.ps-t .ex-b{background:#e4f1fa;font-weight:700}
  table.ps-t{border-collapse:collapse;width:100%;font-size:11.5px;font-variant-numeric:tabular-nums}
  table.ps-t th,table.ps-t td{padding:4px 7px;border-bottom:1px solid var(--ps-border);text-align:right;white-space:nowrap}
  table.ps-t th:first-child,table.ps-t td:first-child{text-align:left}
  table.ps-t thead th{font-size:10.5px;color:var(--ps-dim);font-weight:600;border-bottom:2px solid var(--ps-border)}
  table.ps-t thead th .b{display:block;font-weight:500;font-size:9px;text-transform:uppercase;letter-spacing:.03em}
  table.ps-t tr.k td{font-weight:700;background:var(--ps-surface)}
  table.ps-t tr.d td{font-weight:700;color:#0e7c6b}
  table.ps-t td.hist,table.ps-t th.hist{background:rgba(120,120,120,.06)}
  table.ps-t td.neg{color:#b42318}
  .ps-narr{margin:8px 0 0;padding:0;list-style:none;display:grid;gap:5px}
  .ps-narr li{font-size:11.5px;line-height:1.35}
  .ps-narr li b{display:inline-block;min-width:42px}
  .ps-grid{display:grid;gap:14px;min-width:0}
  .ps-grid>*{min-width:0}
  .ps-wrap{max-width:100%}
  .ps-card{border:1px solid var(--ps-border);border-radius:8px;padding:10px 12px;background:var(--surface,#fff)}
  .ps-card h4{margin:0 0 6px;font-size:12.5px}
  .ps-note{font-size:10.5px;color:var(--ps-dim);margin-top:6px;line-height:1.35}
  .ps-pill{display:inline-block;font-size:9.5px;font-weight:700;padding:1px 6px;border-radius:10px;background:var(--ps-surface);border:1px solid var(--ps-border);color:var(--ps-dim);text-transform:uppercase}
  `;
  function injectCss() {
    if (document.getElementById('ps-css')) return;
    const s = document.createElement('style'); s.id = 'ps-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  // ── formatting ──
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = (v) => (v == null || v === '' || isNaN(+v)) ? null : +v;
  const fmtK = (v) => { v = num(v); if (v == null) return '—'; const k = Math.round(v / 1000); return (k < 0 ? '(' : '') + '$' + Math.abs(k).toLocaleString() + 'K' + (k < 0 ? ')' : ''); };
  const fmtM = (v) => { v = num(v); if (v == null) return '—'; return (v < 0 ? '−' : '') + '$' + (Math.abs(v) / 1e6).toFixed(2) + 'M'; };
  const fmtD = (v) => { v = num(v); if (v == null) return '—'; return (v < 0 ? '(' : '') + '$' + Math.round(Math.abs(v)).toLocaleString() + (v < 0 ? ')' : ''); };
  const pct = (v, d = 1) => { v = num(v); return v == null ? '—' : (v * 100).toFixed(d) + '%'; };
  const sf = (v) => { v = num(v); return v == null ? '—' : Math.round(v).toLocaleString(); };
  const mmyy = (d) => { if (!d) return ''; const m = /^(\d{4})-(\d{2})/.exec(d); return m ? `${m[2]}/${m[1].slice(2)}` : esc(d); };

  // ── data ──
  async function load(propertyId) {
    const rows = await window.supaFetch('property_snapshots',
      `?property_id=eq.${encodeURIComponent(propertyId)}&order=as_of.desc,synced_at.desc&limit=40`);
    const out = { stacking: null, forecast: null, cash: null };
    (rows || []).forEach(r => { if (!out[r.kind]) out[r.kind] = r; });
    return out;
  }

  // ── stacking plan ──
  function bucket(s, cur) {
    if (s.status === 'vacant') return { bg: '#3a3a3a', bd: '#1a1a1a', fg: '#f5f5f5', dash: true };
    if (!s.lease_exp || s.rent_psf == null && /amenit|caf|conference|mgmt|management|fitness|storage|lobby/i.test(s.tenant || ''))
      return { bg: '#ECE6D8', bd: '#cabea5', fg: '#5e5343' };
    const y = +String(s.lease_exp).slice(0, 4);
    const B = [
      { bg: '#F7C1C1', bd: '#A32D2D', fg: '#501313' }, { bg: '#FAC775', bd: '#854F0B', fg: '#412402' },
      { bg: '#C0DD97', bd: '#3B6D11', fg: '#173404' }, { bg: '#B5D4F4', bd: '#185FA5', fg: '#042C53' },
      { bg: '#CECBF6', bd: '#534AB7', fg: '#26215C' }, { bg: '#FFFFFF', bd: '#9aa1ab', fg: '#1d2433' }];
    if (!y || y <= cur) return B[0];
    return B[y - cur] || { bg: '#D3D1C7', bd: '#5F5E5A', fg: '#2C2C2A' };
  }
  function legend(cur) {
    const items = [['Vacant', '#3a3a3a'], [cur, '#F7C1C1'], [cur + 1, '#FAC775'], [cur + 2, '#C0DD97'],
      [cur + 3, '#B5D4F4'], [cur + 4, '#CECBF6'], [cur + 5, '#FFFFFF'], [(cur + 6) + '+', '#D3D1C7'], ['Amenity / other', '#ECE6D8']];
    return `<div class="ps-legend"><span>Lease expiration (LXD):</span>${items.map(([l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join('')}
      <span><i style="background:#fff;border:2px solid #0e7c6b"></i>Signed, not yet occupying</span></div>`;
  }
  function stackingHTML(row, opts = {}) {
    injectCss();
    if (!row) return `<div class="ps-wrap ps-sub" style="padding:20px">No stacking plan on file yet — the monthly sync fills this in from the latest investor-report stack.</div>`;
    const d = row.data || {}, cur = new Date(row.as_of || Date.now()).getFullYear();
    const multi = (d.buildings || []).length > 1;
    let h = `<div class="ps-wrap">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap">
        <div><div class="ps-h">${esc(d.title || 'Stacking Plan')}</div>
          <div class="ps-sub">${esc(row.period_label || '')} · as of ${esc(row.as_of)} · rent shown = current base rent $/SF/yr</div></div>
        <div class="ps-kpis">
          <div class="ps-kpi"><b>${pct(d.occupancy_pct)}</b><span>Occupied</span></div>
          <div class="ps-kpi"><b>${sf(d.leased_rsf)}</b><span>of ${sf(d.total_rsf)} RSF leased</span></div>
          <div class="ps-kpi"><b>${sf(d.vacant_rsf)}</b><span>RSF vacant</span></div>
          ${d.prior ? `<div class="ps-kpi"><b>${pct(d.prior.occupancy_pct)}</b><span>${esc(d.prior.label)}</span></div>` : ''}
          ${d.next ? `<div class="ps-kpi"><b>${pct(d.next.occupancy_pct)}</b><span>${esc(d.next.label)}</span></div>` : ''}
        </div></div>${legend(cur)}`;
    const twoCol = opts.compact && (d.buildings || []).length > 2;
    h += `<div class="ps-blds" style="${twoCol ? 'display:grid;grid-template-columns:1fr 1fr;gap:4px 14px;align-content:start' : 'display:flex;flex-direction:column;flex:1;min-height:0'}">`;
    (d.buildings || []).forEach(b => {
      h += `<div class="ps-b" style="display:flex;flex-direction:column;min-height:0${twoCol ? '' : ';flex:1'}">`;
      if (multi || opts.showBuilding) {
        const bs = (b.floors || []).reduce((a, f) => a + (f.suites || []).reduce((x, s) => x + (+s.sf || 0), 0), 0);
        const bl = (b.floors || []).reduce((a, f) => a + (f.suites || []).filter(s => s.status !== 'vacant').reduce((x, s) => x + (+s.sf || 0), 0), 0);
        h += `<div class="ps-bldg"><span>${esc(b.name)}</span><span class="ps-sub">${bs ? pct(bl / bs, 0) : '—'} occupied · ${sf(bl)} / ${sf(bs)} SF</span></div>`;
      }
      // tall buildings on the printed page: LXD, rent and suite share lines so nothing spills into the next floor
      h += `<div class="ps-floors${opts.compact && !twoCol && (b.floors || []).length > 8 ? ' ps-dense' : ''}">`;
      (b.floors || []).forEach(f => {
        const slim = /^(LL|B|BL|C|SC|bsmt|basement|lower|cellar|sub)\b/i.test(String(f.floor || '').trim());   // below grade: a thin band, one line per suite
        h += `<div class="ps-floor${slim ? ' ps-slim' : ''}" style="min-height:${slim ? 0 : opts.compact ? 54 : 64}px"><div class="ps-flabel">${esc(f.floor)}${f.rsf && !(slim && String(f.floor).length > 3) ? `<small>${sf(f.rsf)}</small>` : ''}</div><div class="ps-suites">`;
        const n = (f.suites || []).length, minW = `min(${opts.compact ? 50 : 76}px, calc((100% - ${(n - 1) * 3}px) / ${n || 1}))`;
        (f.suites || []).forEach(s => {
          const c = bucket(s, cur), signed = s.status === 'signed';
          const border = signed ? '2px solid #0e7c6b' : c.dash ? `2px dashed ${c.bd}` : `1px solid ${c.bd}`;
          const rent = s.status === 'vacant' ? (s.rent_psf ? `ask $${(+s.rent_psf).toFixed(2)}` : '') : (s.rent_psf != null ? `$${(+s.rent_psf).toFixed(2)}` : '');
          const title = [s.tenant, s.suite && 'Suite ' + s.suite, s.sf && sf(s.sf) + ' SF', s.rent_psf != null && '$' + (+s.rent_psf).toFixed(2) + '/SF', s.lease_exp && 'exp ' + s.lease_exp, s.rent_note, s.exp_note, s.note].filter(Boolean).join(' · ');
          h += `<div class="ps-s" title="${esc(title)}" style="flex:${Math.max(+s.sf || 1, 1)} 1 0;min-width:${minW};background:${c.bg};border:${border};color:${c.fg}">
            ${signed ? '<span class="tag">Signed</span>' : ''}
            <div class="t">${esc(s.status === 'vacant' ? 'Vacant' : s.tenant)}</div>
            ${s.lease_exp ? `<div class="x"><i>LXD</i>${mmyy(s.lease_exp)}</div>` : ''}
            ${rent ? `<div class="r">${rent}${s.rent_note ? '*' : ''}</div>` : ''}
            <div class="m"><span>#${esc(s.suite || '—')}</span><span class="dot"> · </span><span>${sf(s.sf)} SF</span></div>
          </div>`;
        });
        h += `</div></div>`;
      });
      h += `</div></div>`;
    });
    h += `</div>`;
    const notes = [];
    (d.buildings || []).forEach(b => (b.floors || []).forEach(f => (f.suites || []).forEach(s => { const n = s.rent_note && `<b>${esc(s.tenant)}</b>: ${esc(s.rent_note)}`; if (n && !notes.includes(n)) notes.push(n); })));
    if (d.pipeline && d.pipeline.length)
      h += `<div class="ps-pipe"><b>Pipeline:</b> ${d.pipeline.map(p => `${esc(p.tenant)}${p.sf ? ` — ${sf(p.sf)} SF` : ''}${p.suite ? ' (#' + esc(p.suite) + ')' : ''}${p.note ? ', ' + esc(p.note) : ''}`).join(' · ')}</div>`;
    if (notes.length) {
      const cap = opts.compact ? 8 : 999;
      h += `<div class="ps-note">* ${notes.slice(0, cap).join(' · ')}${notes.length > cap ? ` · +${notes.length - cap} more rent notes on the site` : ''}</div>`;
    }
    if (!opts.compact) h += `<div class="ps-note">Source: ${esc(row.source_file || '')}</div>`;
    return h + `</div>`;
  }

  // ── forecast / annual cash flow ──
  const BASIS = { actual: 'Actual', 'actual+budget': 'Act + Bgt', budget: 'Budget', 'cash flow forecast': 'UW', uw: 'UW', estimate: 'Estimate', 'in-place leases': 'In-place leases' };
  function forecastColumns(fc) {
    const d = (fc && fc.data) || {};
    const hist = (d.history || []).map(h => ({ ...h, _hist: true, basis: 'actual' }));
    const ys = (d.years || []).slice().sort((a, b) => a.year - b.year);
    return { d, cols: hist.concat(ys).filter(c => !c.stub) };   // under 3 months owned: not shown
  }
  function forecastHTML(fc, opts = {}) {
    injectCss();
    if (!fc) return `<div class="ps-wrap ps-sub" style="padding:20px">No forecast on file yet — the monthly sync builds it from the closed books, the approved budget and the ongoing underwriting file.</div>`;
    const { d, cols } = forecastColumns(fc);
    const noDist = !!d.no_distributions;
    const cur = new Date(fc.as_of || Date.now()).getFullYear();
    const cell = (c, v, fmt = fmtK) => `<td class="${c._hist ? 'hist' : ''}${num(v) < 0 ? ' neg' : ''}">${fmt(v)}</td>`;
    const row = (label, key, cls = '', fmt = fmtK, sign = 1) =>
      `<tr class="${cls}"><td>${label}</td>${cols.map(c => cell(c, c[key] == null ? null : sign * c[key], fmt)).join('')}</tr>`;
    const head = `<thead><tr><th>$ thousands</th>${cols.map(c => `<th class="${c._hist ? 'hist' : ''}">${c.year}${c.year === cur ? '' : ''}<span class="b">${BASIS[c.basis] || esc(c.basis || '')}${c.partial ? ' ' + esc(c.partial) : ''}${c.year === cur && c.actual_months && c.actual_months.length ? ' (' + c.actual_months.length + ' mo)' : ''}</span></th>`).join('')}</tr></thead>`;
    const uo = d.uw_original, uy = (uo && uo.years) || {};
    const uwRows = () => !uo ? '' : [['Underwritten NOI at closing (variance)', 'noi', c => c.noi], [uo.cfad_after_amf ? 'Underwritten cash flow after debt &amp; asset mgmt fee (variance)' : 'Underwritten cash flow after debt (variance)', 'cfad', c => c.cash_flow_after_debt == null ? null : c.cash_flow_after_debt - (uo.cfad_after_amf ? (c.amf || 0) : 0)]]
      .map(([label, k, cur]) => `<tr class="uw"><td>${label}</td>${cols.map(c => {
        const u = uy[c.year] && uy[c.year][k], cls = c._hist ? 'hist' : '';
        if (u == null) return `<td class="${cls}">—</td>`;
        const v = cur(c);
        if (v == null || !u) return `<td class="${cls}">${fmtK(u)}</td>`;
        const dv = (v - u) / Math.abs(u) * 100;
        return `<td class="${cls}">${fmtK(u)} <span style="color:${dv < 0 ? '#b42318' : '#1b7a43'};font-size:.85em">${dv >= 0 ? '+' : ''}${dv.toFixed(0)}%</span></td>`;
      }).join('')}</tr>`).join('');
    // AMF first, then what investors netted after it, then return on equity on that net
    const ytd = d.distributed_ytd;
    const amfOf = c => c._hist ? c.amf : (c.year === cur && ytd && ytd.amf_included != null ? ytd.amf_included : c.amf);
    const netOf = c => {
      if (c._hist) return c.distributed;
      if (c.year === cur && ytd && ytd.amount != null) return ytd.amount - (ytd.amf_included || 0);
      return c.distribution == null ? null : c.distribution - (c.amf || 0);
    };
    const tag = c => c._hist ? '' : ` <span class="ps-pill">${c.year === cur && ytd ? 'YTD' : c.distribution_projected ? 'proj' : 'plan'}</span>`;
    const distRow = noDist ? '' :
      `<tr><td>Asset mgmt fee paid</td>${cols.map(c => { const v = amfOf(c); return `<td class="${c._hist ? 'hist' : ''}">${v == null ? '—' : fmtK(v) + tag(c)}</td>`; }).join('')}</tr>
      <tr class="d"><td>Distributed to investors (net of the fee)</td>${cols.map(c => { const v = netOf(c); return `<td class="${c._hist ? 'hist' : ''}">${v == null ? '—' : fmtK(v) + tag(c)}</td>`; }).join('')}</tr>
      ${d.equity_basis ? `${cols.some(c => c.equity_returned) ? row(`&nbsp;&nbsp;Equity returned (refinance / ${cols.some(c => c.sale_net) ? 'property sale' : 'parcel sale'})`, 'equity_returned') : ''}
      ${cols.some(c => c.sale_net) ? row('&nbsp;&nbsp;Net sale proceeds (after loan payoff and costs)', 'sale_net') : ''}
      ${cols.some(c => c.equity_added) ? row('&nbsp;&nbsp;Equity added (cash shortfall)', 'equity_added') : ''}
      ${row('&nbsp;&nbsp;Equity basis (start of year)', 'equity_basis')}
      <tr><td>&nbsp;&nbsp;Return on equity</td>${cols.map(c => `<td class="${c._hist ? 'hist' : ''}">${c.roe == null ? (c.equity_basis === 0 ? 'returned' : '—') : pct(c.roe) + (c.roe_ytd ? ' <span class="ps-pill">YTD</span>' : '')}</td>`).join('')}</tr>` : ''}`;
    let h = `<div class="ps-wrap"><table class="ps-t">${head}<tbody>
      ${row('Revenue', 'revenue')}
      ${row('Operating expenses', 'opex', '', fmtK, -1)}
      ${row('Net operating income', 'noi', 'k')}
      ${cols.some(c => c.free_rent) ? `${row('&nbsp;&nbsp;Free rent included in NOI', 'free_rent')}
      ${row('Adjusted NOI (ANOI, free rent added back)', 'anoi', 'k')}` : ''}
      ${cols.some(c => c.ga) ? row('Non-recoverable G&amp;A', 'ga', '', fmtK, -1) : ''}
      ${cols.some(c => c.termination_income) ? row('Lease termination payments (one-time, not in NOI)', 'termination_income') : ''}
      ${row('Capital projects', 'capex', '', fmtK, -1)}
      ${row('TI &amp; leasing commissions', 'tilc', '', fmtK, -1)}
      ${row('Debt service', 'debt_service', '', fmtK, -1)}
      ${row('Reserve draw / (deposit)', 'reserve_draw')}
      ${cols.some(c => c.reserve_deposits) ? `${row('&nbsp;&nbsp;Lender reserve deposits', 'reserve_deposits', '', fmtK, -1)}
      ${row('&nbsp;&nbsp;Deposits released back (against capex, TI/LC, insurance)', 'reserve_release')}` : ''}
      ${row('Cash flow after debt', 'cash_flow_after_debt', 'k')}
      ${uwRows()}
      ${distRow}
      <tr><td>Year-end occupancy</td>${cols.map(c => {
        let v = c.occupancy_pct; if (c._hist && v == null) { const o = (d.occupancy_history || []).find(x => x.year === c.year); v = o && o.occupancy_pct; }
        return `<td class="${c._hist ? 'hist' : ''}">${pct(v)}</td>`; }).join('')}</tr>
      ${cols.some(c => c.yield_on_cost != null) ? `${row('Total cost to date (purchase + capital + TI/LC)', 'cost_basis')}
      <tr><td>Stabilized unlevered yield on cost</td>${cols.map(c => `<td class="${c._hist ? 'hist' : ''}">${c.yield_on_cost == null ? '—' : pct(c.yield_on_cost)}</td>`).join('')}</tr>` : ''}
      ${cols.some(c => c.reserve_balance != null) ? row('Leasing &amp; capital reserve balance at year-end', 'reserve_balance') : ''}
    </tbody></table>`;
    const narr = (d.years || []).filter(y => y.narrative && !y.stub);
    if (narr.length && !opts.noNarrative)
      h += `<ul class="ps-narr">${narr.map(y => `<li><b>${y.year}</b> ${esc(y.narrative)}</li>`).join('')}</ul>`;
    const foot = [];
    if (cols.some(c => c.reserve_deposits)) foot.push('Reserve deposits released back = lender deposits (replacement, TI/LC, insurance and tax escrows) assumed drawn back during the year against that year\'s capex, TI/LC and premiums, capped at the spend' + (cols.some(c => c.reserve_floor_held) ? '; the catch-up to the lender\'s required minimum balance is held, not released.' : '; any catch-up to a required minimum balance is assumed released too — confirm with the lender.'));
    if (cols.some(c => c._hist)) foot.push('Shaded columns are closed years: NOI from the books, distributions from the JV tax returns (Form 1065 Sch. M-2) cross-checked with the investor ledger.');
    if (noDist) foot.push('First Mile has no ownership interest here, so distributions are not shown.');
    if (cols.some(c => c.free_rent)) foot.push('Free rent = rent concessions in the books / budget (closed and budget years) or the abatements in the underwriting file (out-years); ANOI adds it back.');
    if (d.equity_basis) {
      const eb = d.equity_basis;
      foot.push(`Return on equity = operating distributions after the asset management fee ÷ the equity basis. The basis starts at ${fmtM(eb.amount)} contributed equity${eb.label ? ' (' + esc(eb.label) + ')' : ''} and falls from the year after equity is returned at a refinance or sale; those proceeds are not counted in the return.${cols.some(c => c.distribution_projected) ? ' “proj” = operating cash flow in the underwriting, not an approved distribution.' : ''}`);
      (eb.notes || []).forEach(n => foot.push(`<b>${esc(n)}</b>`));
    }
    if (d.reserve_note) foot.push(`Reserve balance: ${esc(d.reserve_note)}`);
    if (d.cost_note) foot.push(`Yield on cost = NOI with free rent added back ÷ total cost to the end of that year. ${esc(d.cost_note)}`);
    if (d.uw_label) foot.push(`Out-years: ${esc(d.uw_label)}${d.adjustments && d.adjustments.length ? `, adjusted for ${d.adjustments.length} lease change${d.adjustments.length > 1 ? 's' : ''} since it was saved` : ''}.`);
    if (uo && uo.irr != null) foot.push(`Underwriting at closing (${esc(uo.label || uo.file || '')}): ${pct(uo.irr)} IRR, ${(+uo.emx || 0).toFixed(2)}x${uo.equity ? ' on ' + fmtM(uo.equity) + ' equity' : ''}${d.returns && d.returns.irr != null ? ` — now projected ${pct(d.returns.irr)} / ${(+d.returns.emx || 0).toFixed(2)}x (${d.returns.irr >= uo.irr ? '+' : ''}${((d.returns.irr - uo.irr) * 100).toFixed(1)} pts IRR)` : ''}.`);
    if (d.returns && d.returns.irr != null) foot.push(`${esc(d.returns.label || 'Projected')} returns: ${pct(d.returns.irr)} IRR, ${(+d.returns.emx || 0).toFixed(2)}x${d.returns.equity ? ' on ' + fmtM(d.returns.equity) + ' equity' : ''}.`);
    if (foot.length) h += `<div class="ps-note">${foot.join(' ')}</div>`;
    if (!opts.compact && d.adjustments && d.adjustments.length)
      h += `<div class="ps-note"><b>Changes vs. the underwriting file:</b> ${d.adjustments.map(a => `${a.year}: ${fmtK(a.noi_delta)} NOI — ${esc(a.reason)}`).join(' · ')}</div>`;
    return h + `</div>`;
  }

  // ── returns by exit cap (Morris 2026-12-22): sale date, exit cap (next 12 months' NOI) and implied cap (last 12) ──
  const saleDay = (e) => { const [y, m, d] = String(e.sale_date).split('-'); return `${+m}/${+d}/${y}`; };
  const cap2 = (v) => (v * 100).toFixed(2) + '%';
  function exitHTML(fc) {
    const rt = fc && fc.data && fc.data.returns, e = rt && rt.exit;
    if (!e) return '';
    const hit = (r) => Math.abs(r.cap - e.base_cap) < 1e-6, on = e.rows.some(hit);
    const line = (lab, f) => `<tr><td>${lab}</td>${e.rows.map(r => `<td${hit(r) ? ' class="ex-b"' : ''}>${f(r)}</td>`).join('')}</tr>`;
    return `<div class="ps-exit"><h3>Projected returns by exit cap — sale ${saleDay(e)}</h3>
      <table class="ps-t"><tr><th>Exit cap</th>${e.rows.map(r => `<th${hit(r) ? ' class="ex-b"' : ''}>${cap2(r.cap)}</th>`).join('')}</tr>
      ${line('Levered IRR', r => pct(r.irr))}${line('Equity multiple', r => r.emx.toFixed(2) + 'x')}${line('Sale price', r => fmtM(r.price))}</table>
      <div class="ps-sub"><b>Base case: ${cap2(e.base_cap)} exit cap</b> (NOI of the 12 months after the sale) = <b>${cap2(e.implied_cap)} implied cap</b> (NOI of the 12 months before), ${fmtM(e.base.price)}${on ? '' : ` → ${pct(e.base.irr)} / ${e.base.emx.toFixed(2)}x`}. Free rent added back in both.</div></div>`;
  }

  // ── occupancy by year-end (small bar chart) ──
  function occupancyChart(fc, st, opts = {}) {
    injectCss();
    const d = (fc && fc.data) || {};
    const pts = new Map();
    const own = d.acquired && /^(\d{4})(?:-(\d{2}))?/.exec(d.acquired);   // years before closing or with under 3 full months owned are not shown
    const from = own ? +own[1] + (own[2] && +own[2] > 10 ? 1 : 0) : 0;
    (d.occupancy_history || []).forEach(o => { if (o.year >= from && num(o.occupancy_pct) != null) pts.set(o.year, { v: +o.occupancy_pct, f: false }); });
    (d.years || []).forEach(y => { if (num(y.occupancy_pct) != null && !pts.has(y.year)) pts.set(y.year, { v: +y.occupancy_pct, f: y.basis !== 'actual' }); });
    const cur = new Date((fc && fc.as_of) || Date.now()).getFullYear();
    const list = [...pts.entries()].sort((a, b) => a[0] - b[0]);
    if (!list.length) return `<div class="ps-sub">No occupancy history yet.</div>`;
    const W = opts.width || 420, H = opts.height || 150, pad = 30, bw = Math.min(46, (W - pad * 2) / list.length - 8);
    const min = Math.max(0, Math.floor(Math.min(...list.map(([, p]) => p.v)) * 10 - 1) / 10);
    const y = v => H - 20 - (v - min) / (1 - min) * (H - 44);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px;display:block" font-family="inherit">`;
    [min, (1 + min) / 2, 1].forEach(t => { svg += `<line x1="${pad}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}" stroke="#e3e6ea"/><text x="${pad - 3}" y="${y(t) + 3}" font-size="8.5" text-anchor="end" fill="#8a919c">${Math.round(t * 100)}%</text>`; });
    list.forEach(([yr, p], i) => {
      const x = pad + 6 + i * ((W - pad - 10) / list.length), fut = yr > cur || (yr === cur && p.f);
      svg += `<rect x="${x}" y="${y(p.v)}" width="${bw}" height="${H - 20 - y(p.v)}" rx="3" fill="${fut ? '#9cc7e6' : '#2f6f9f'}"${fut ? ' fill-opacity=".75" stroke="#2f6f9f" stroke-dasharray="3 2"' : ''}/>
        <text x="${x + bw / 2}" y="${y(p.v) - 4}" font-size="9.5" font-weight="700" text-anchor="middle" fill="#1d2433">${(p.v * 100).toFixed(1)}%</text>
        <text x="${x + bw / 2}" y="${H - 6}" font-size="9.5" text-anchor="middle" fill="#6b7280">${yr}</text>`;
    });
    return svg + `</svg><div class="ps-note">Solid = actual year-end · light = projected</div>`;
  }

  // ── capex plan ──
  // paid / not-paid status for a capital-plan item (filled by the monthly audit)
  function payStatus(p) {
    const st = (p.status || '').toLowerCase();
    if (!st) return '';
    const ep = String(p.expected_pay || '');
    const mm = ep.match(/(20\d\d)-(\d\d)/);
    const due = !ep ? '' : ' · due ' + esc(mm ? new Date(+mm[1], +mm[2] - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ep.split(/[;(,]/)[0].slice(0, 22));
    if (st === 'paid') return `<span class="ps-pill" style="background:#e7f5ec;color:#1b7a43">Paid${p.paid_dates ? ' ' + esc(String(p.paid_dates).split(/[;(]/)[0].slice(0, 22)) : ''}</span>`;
    if (st === 'partly paid') return `<span class="ps-pill" style="background:#fff4e0;color:#9a5b00">Paid ${fmtD(p.paid)} of ${fmtD(p.amount)}${due}</span>`;
    if (st === 'not paid') return `<span class="ps-pill">Not paid${due}</span>`;
    return `<span class="ps-pill">${esc(p.status)}${due}</span>`;
  }
  // capital plan split into TI & leasing commissions / base building (+ one-time opex items),
  // each line tagged contractual (signed lease / contract) or speculative (Morris 2026-12-21)
  const CX_GROUPS = [['tilc', 'TI & leasing commissions'], ['bb', 'Base building'], ['opex', 'One-time projects in opex (already inside NOI)']];
  const cxGroup = p => { const c = (p.category || '').toLowerCase();
    return /opex/.test(c) ? 'opex' : (/^(ti|lc)\b|ti\/lc|tenant|leasing/.test(c) ? 'tilc' : 'bb'); };
  const commitPill = p => p.commitment === 'contractual' ? '<span class="ps-pill" style="background:#e3f4ea;color:#1b7a43">Contractual</span>'
    : p.commitment === 'speculative' ? '<span class="ps-pill" style="background:#fdf0dc;color:#9a5b00">Speculative</span>'
    : (p.commitment === 'planned' ? '<span class="ps-pill" style="background:#e8eef8;color:#2b4c7e">Planned</span>' : '');
  const cxSplit = list => { const c = list.filter(p => p.commitment === 'contractual').reduce((a, p) => a + (+p.amount || 0), 0),
    s = list.filter(p => p.commitment === 'speculative').reduce((a, p) => a + (+p.amount || 0), 0);
    const pl = list.filter(p => p.commitment === 'planned').reduce((a, p) => a + (+p.amount || 0), 0);
    const parts = [c && 'contractual ' + fmtD(c), s && 'speculative ' + fmtD(s), pl && 'planned ' + fmtD(pl)].filter(Boolean);
    return parts.length && !(parts.length === 1 && pl) ? `<span class="ps-note" style="display:inline;margin-left:6px;font-weight:400">${parts.join(' · ')}</span>` : ''; };
  function capexHTML(fc, opts = {}) {
    injectCss();
    const cp = fc && fc.data && fc.data.capex_plan;
    if (!cp || !(cp.projects || []).length) return `<div class="ps-sub">No capital plan in the budget.</div>`;
    const hasSt = cp.projects.some(p => p.status);
    const hasCm = cp.projects.some(p => p.commitment);
    const sum = l => l.reduce((a, p) => a + (+p.amount || 0), 0);
    // a tenant's TI and LC sit together (TI first), tenants by combined amount, everything largest first (Morris 2026-12-30)
    const who = p => p.tenant || p.project, isLC = p => /^lc\b/i.test(p.category || '');
    const ord = l => { const t = {}; l.forEach(p => { t[who(p)] = (t[who(p)] || 0) + (+p.amount || 0); });
      return l.slice().sort((x, y) => who(x) === who(y) ? isLC(x) - isLC(y) || y.amount - x.amount : t[who(y)] - t[who(x)] || (who(x) < who(y) ? -1 : 1)); };
    const groups = CX_GROUPS.map(([k, t]) => [k, t, ord(cp.projects.filter(p => cxGroup(p) === k))]).filter(g => g[2].length);
    const totalAmt = cp.total != null ? cp.total : sum(cp.projects);
    const remainingAmt = cp.projects.reduce((a, p) => a + (p.remaining != null ? +p.remaining : (p.status === 'paid' ? 0 : +p.amount || 0)), 0);
    const capital = cp.projects.filter(p => cxGroup(p) !== 'opex');
    if (opts.compact) {   // printed page: section header / lines / subtotal rows, balanced over two columns
      const short = p => payStatus(p).replace(/>Not paid · due /, '>Due ').replace(/>Paid \$[\d,]+ of \$[\d,]+[^<]*</, () => `>Part paid ${fmtD(p.paid)}<`);
      const pillC = p => commitPill(p).replace('>Contractual<', '>Contr.<').replace('>Speculative<', '>Spec.<').replace('>Planned<', '>Plan.<');
      const span = 2 + (hasCm ? 1 : 0);
      const blocks = [];   // one per section, so a section never loses its subtotal to the other column
      groups.forEach(([k, t, list]) => {
        const rows = []; blocks.push(rows);
        rows.push(`<tr class="sec"><td colspan="${span + 1}" style="background:#eef2f7;font-weight:700;color:#1f3a5f">${esc(t)}</td></tr>`);
        list.forEach(p => rows.push(`<tr><td style="white-space:normal">${esc(p.project)}</td>${hasCm ? `<td style="text-align:left">${pillC(p)}</td>` : ''}<td style="text-align:left">${hasSt ? short(p) : esc(p.timing || '')}</td><td>${fmtD(p.amount)}</td></tr>`));
        rows.push(`<tr class="k"><td colspan="${span}" style="white-space:normal">Subtotal${k !== 'opex' ? cxSplit(list) : ''}</td><td>${fmtD(sum(list))}</td></tr>`);
      });
      const tail = [];
      tail.push(`<tr class="k"><td colspan="${span}" style="white-space:normal">Total ${esc(cp.year)}${hasCm ? cxSplit(capital) : ''}</td><td>${fmtD(totalAmt)}</td></tr>`);
      if (hasSt) tail.push(`<tr><td colspan="${span}">Still to pay</td><td>${fmtD(remainingAmt)}</td></tr>`);
      blocks[blocks.length - 1].push(...tail);
      const nRows = blocks.reduce((a, b) => a + b.length, 0);
      let left = blocks.flat(), right = [];
      if (nRows > 9 && blocks.length > 1) {   // break between sections, at the most even point
        let best = 1, bestH = Infinity;
        for (let i = 1; i < blocks.length; i++) {
          const h = Math.max(blocks.slice(0, i).flat().length, blocks.slice(i).flat().length);
          if (h < bestH) { bestH = h; best = i; }
        }
        left = blocks.slice(0, best).flat(); right = blocks.slice(best).flat();
      } else if (nRows > 14) {   // one long section: break between projects, never next to its header or subtotal
        const list = groups[0][2]; let at = Math.min(list.length - 2, Math.ceil(nRows / 2) - 1);
        while (at > 1 && who(list[at]) === who(list[at - 1])) at--;   // never split a tenant's TI and LC
        left = blocks[0].slice(0, 1 + at);
        right = [blocks[0][0].replace('</td>', ' (continued)</td>'), ...blocks[0].slice(1 + at)];
      }
      const tbl = list => `<table class="ps-t ps-cx" style="flex:1;min-width:0;table-layout:fixed"><colgroup><col>${hasCm ? '<col style="width:.48in">' : ''}<col style="width:1.08in"><col style="width:.72in"></colgroup><tbody>${list.join('')}</tbody></table>`;
      return `<div class="ps-wrap"><div style="display:flex;gap:.14in;align-items:flex-start">${tbl(left)}${right.length ? tbl(right) : ''}</div></div>`;
    }
    const nc = 3 + (hasCm ? 1 : 0) + (hasSt ? 1 : 0);
    return `<div class="ps-wrap"><table class="ps-t"><thead><tr><th>${esc(cp.year)} project</th>${hasCm ? '<th style="text-align:left">Commitment</th>' : ''}<th style="text-align:left">Type</th><th style="text-align:left">Timing</th>${hasSt ? '<th style="text-align:left">Status</th>' : ''}<th>Amount</th></tr></thead><tbody>
      ${groups.map(([k, t, list]) => `<tr><td colspan="${nc}" style="background:#eef2f7;font-weight:700;color:#1f3a5f">${esc(t)}</td></tr>
      ${list.map(p => `<tr><td style="white-space:normal">${esc(p.project)}${p.note ? `<div class="ps-note" style="margin:0">${esc(p.note)}</div>` : ''}</td>${hasCm ? `<td style="text-align:left">${commitPill(p)}</td>` : ''}<td style="text-align:left">${esc(p.category || '')}</td><td style="text-align:left">${esc(p.timing || '')}</td>${hasSt ? `<td style="text-align:left;white-space:normal">${payStatus(p)}</td>` : ''}<td>${fmtD(p.amount)}</td></tr>`).join('')}
      <tr class="k"><td colspan="${nc - 1}">Subtotal — ${esc(t)}${k !== 'opex' ? cxSplit(list) : ''}</td><td>${fmtD(sum(list))}</td></tr>`).join('')}
      <tr class="k"><td colspan="${nc - 1}">Total${hasCm ? cxSplit(capital) : ''}</td><td>${fmtD(totalAmt)}</td></tr>
      ${hasSt ? `<tr><td colspan="${nc - 1}">Still to pay</td><td>${fmtD(remainingAmt)}</td></tr>` : ''}
    </tbody></table>${hasCm ? '<div class="ps-note">TI &amp; leasing commissions: Contractual = a signed lease or amendment obliges the spend; Speculative = no signed lease yet (spec suites, unsigned deals). Base building work is Planned (budgeted building projects). Type follows the property budget.</div>' : ''}</div>`;
  }

  // ── cash position + reserves ──
  // next-year cash plan lines, with free rent + ANOI inserted under the NOI line
  function planRows(d, fc) {
    const lines = (d.next_year && d.next_year.lines) || [];
    const ny = fc && fc.data && (fc.data.years || []).find(y => y.year === (d.next_year.year || (new Date(fc.as_of || Date.now()).getFullYear() + 1)));
    const tr = (label, v, cls = '') => `<tr class="${cls}"><td style="white-space:normal">${label}</td><td class="${v < 0 ? 'neg' : ''}">${fmtD(v)}</td></tr>`;
    let done = false, out = '';
    for (const l of lines) {
      out += tr(esc(l.label), l.amount);
      if (!done && ny && ny.free_rent && /^noi\b/i.test(l.label || '')) {
        out += tr('&nbsp;&nbsp;Free rent included in NOI', ny.free_rent) + tr('ANOI (free rent added back)', ny.anoi, 'k');
        done = true;
      }
    }
    if (!done && ny && ny.free_rent)
      out += tr('Memo: free rent in ' + ny.year + ' NOI', ny.free_rent) + tr('Memo: ' + ny.year + ' ANOI (free rent added back)', ny.anoi);
    return out;
  }
  // the two reserves that matter day to day: leasing (TI/LC) and repairs / capex. Taxes, insurance,
  // security, free-rent and holdback accounts stay in the total only.
  function reserveSplit(d) {
    const sum = re => (d.reserves || []).filter(r => re.test(r.name || '')).reduce((a, r) => a + (num(r.balance) || 0), 0);
    const parts = [['Leasing', sum(/leasing|\bTI\b/i)], ['Repairs / capex', sum(/repair|cap(ital|ex)\b|replacement/i)]].filter(p => p[1] > 0);
    return parts.length ? `<small>${parts.map(([l, v]) => `${l} ${v >= 1e6 ? fmtM(v) : fmtK(v)}`).join(' · ')}</small>` : '';
  }
  function cashHTML(row, opts = {}) {
    injectCss();
    if (!row) return `<div class="ps-sub">No cash flow workbook on file yet.</div>`;
    const d = row.data || {};
    let h = `<div class="ps-wrap"><div class="ps-kpis" style="margin-bottom:8px">
      <div class="ps-kpi"><b>${fmtD(d.bank_balance)}</b><span>Operating cash</span></div>
      <div class="ps-kpi"><b>${fmtD(d.ar_outstanding)}</b><span>AR to collect</span></div>
      <div class="ps-kpi"><b>${fmtD(d.ap_outstanding)}</b><span>AP outstanding</span></div>
      <div class="ps-kpi"><b>${fmtD(d.reserves_total)}</b><span>Reserves</span>${opts.compact ? '' : reserveSplit(d)}</div>
      ${d.surplus_shortage != null ? `<div class="ps-kpi"><b style="color:${d.surplus_shortage < 0 ? '#b42318' : '#0e7c6b'}">${fmtD(d.surplus_shortage)}</b><span>${d.surplus_shortage < 0 ? 'Shortage' : 'Surplus'} · ${esc(d.label || '')}</span></div>` : ''}
    </div>`;
    if ((d.reserves || []).length)
      h += `<table class="ps-t"><thead><tr><th>Reserve account</th><th>Balance</th></tr></thead><tbody>
        ${d.reserves.map(r => `<tr><td style="white-space:normal">${esc(r.name)}${r.note && !opts.compact ? `<div class="ps-note" style="margin:0">${esc(r.note)}</div>` : ''}</td><td>${fmtD(r.balance)}</td></tr>`).join('')}
        <tr class="k"><td>Total reserves</td><td>${fmtD(d.reserves_total)}</td></tr></tbody></table>`;
    if (!opts.compact && (d.lines || []).length)
      h += `<table class="ps-t" style="margin-top:10px"><thead><tr><th>${esc(d.label || 'Cash flow')}</th><th>Amount</th></tr></thead><tbody>
        ${d.lines.map(l => `<tr><td style="white-space:normal">${esc(l.label)}</td><td class="${l.amount < 0 ? 'neg' : ''}">${fmtD(l.amount)}</td></tr>`).join('')}
        ${d.surplus_shortage != null ? `<tr class="k"><td>Surplus / (shortage)</td><td class="${d.surplus_shortage < 0 ? 'neg' : ''}">${fmtD(d.surplus_shortage)}</td></tr>` : ''}</tbody></table>`;
    if (!opts.compact && d.next_year && (d.next_year.lines || []).length)
      h += `<table class="ps-t" style="margin-top:10px"><thead><tr><th>${esc(d.next_year.label)}</th><th>Amount</th></tr></thead><tbody>
        ${planRows(d, opts.fc)}
        ${d.next_year.surplus_shortage != null ? `<tr class="k"><td>Surplus / (shortage)</td><td class="${d.next_year.surplus_shortage < 0 ? 'neg' : ''}">${fmtD(d.next_year.surplus_shortage)}</td></tr>` : ''}</tbody></table>`;
    h += `<div class="ps-note">As of ${esc(d.as_of || row.as_of)} · ${esc(row.source_file || '')}</div>`;
    return h + `</div>`;
  }

  // ── income variance: this year's income to next year's, by cause (data.income_bridge, tied to both years' revenue) ──
  const sgn = v => v === 0 ? '$0' : (v > 0 ? '+' : '−') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
  function varianceHTML(fc, opts = {}) {
    const b = fc && fc.data && fc.data.income_bridge;
    if (!b) return '<div class="ps-sub">No income variance on file yet.</div>';
    injectCss();
    let n = 0; const notes = [], pc = v => b.from && b.to <= 3 * b.from ? (v / b.from * 100).toFixed(1) + '%' : '—';   // a one-month first year: no percentages
    const rows = b.rows.map(r => {
      let mark = '';
      if (r.foot) { n++; mark = `<sup>${n}</sup>`; notes.push(`<li><b>${esc(r.label)}:</b> ${esc(r.foot)}</li>`); }
      return `<tr><td style="white-space:normal">${esc(r.label)}${mark}</td><td class="${r.amount < 0 ? 'neg' : ''}">${sgn(r.amount)}</td><td>${pc(r.amount)}</td></tr>`;
    }).join('');
    const ch = b.to - b.from;
    return `<table class="ps-t ps-iv"><thead><tr><th>Income variance</th><th>Amount</th><th>% of ${b.from_year}</th></tr></thead><tbody>
      <tr class="k"><td>${b.from_year} income</td><td>${fmtD(b.from)}</td><td></td></tr>${rows}
      <tr class="k"><td>${b.to_year} income</td><td>${fmtD(b.to)}</td><td></td></tr>
      <tr><td>Total change</td><td class="${ch < 0 ? 'neg' : ''}"><b>${sgn(ch)}</b></td><td><b>${pc(ch)}</b></td></tr></tbody></table>
      ${opts.split ? '' : varianceNotes(b, notes)}`;
  }
  function varianceNotes(b, notes) {
    if (!notes) { notes = b.rows.filter(r => r.foot).map(r => `<li><b>${esc(r.label)}:</b> ${esc(r.foot)}</li>`); }
    return `<ol class="ps-ivn">${notes.join('')}</ol><div class="ps-note">${esc(b.basis)}. Free rent is a deduction: a plus means less free rent than the year before.${b.psf_note ? ' ' + esc(b.psf_note) + '.' : ''}${(b.notes || []).map(x => ' ' + esc(x)).join('')}</div>`;
  }
  function varianceChart(fc, W = 640, H = 430) {
    const b = fc && fc.data && fc.data.income_bridge; if (!b) return '';
    const bars = [{ l: b.from_year + ' income', a: 0, z: b.from, t: 1 }]; let run = b.from;
    b.rows.filter(r => r.amount).forEach(r => { bars.push({ l: r.label, a: run, z: run + r.amount, v: r.amount }); run += r.amount; });
    bars.push({ l: b.to_year + ' income', a: 0, z: b.to, t: 1 });
    const pts = bars.slice(1, -1).flatMap(x => [x.a, x.z]).concat([b.from, b.to]);
    const hi = Math.max(...pts), lo0 = Math.min(...pts), lo = Math.max(0, lo0 - (hi - lo0) * .35), L = 218, R = 76, rh = (H - 8) / bars.length;
    const x = v => L + (Math.max(v, lo) - lo) / ((hi - lo) || 1) * (W - L - R);
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Income bridge">${bars.map((k, i) => {
      const y = 4 + i * rh, x0 = k.t ? L : Math.min(x(k.a), x(k.z)), x1 = k.t ? x(k.z) : Math.max(x(k.a), x(k.z)), c = k.t ? '#12355b' : k.v < 0 ? '#c0392b' : '#1a7f4b';
      return `<text x="${L - 8}" y="${y + rh / 2 + 4}" text-anchor="end" font-size="11" fill="currentColor"${k.t ? ' font-weight="700"' : ''}>${esc(k.l)}</text><rect x="${x0.toFixed(1)}" y="${(y + rh * .18).toFixed(1)}" width="${Math.max(1.5, x1 - x0).toFixed(1)}" height="${(rh * .64).toFixed(1)}" rx="2" fill="${c}"/><text x="${(x1 + 5).toFixed(1)}" y="${y + rh / 2 + 4}" font-size="11" fill="currentColor"${k.t ? ' font-weight="700"' : ''}>${k.t ? fmtM(k.z) : (k.v < 0 ? '−' : '+') + fmtK(Math.abs(k.v)).replace(/^\+/, '')}</text>`;
    }).join('')}</svg>${lo > 0 ? '<div class="ps-note">Bars start above zero so the changes can be seen.</div>' : ''}`;
  }

  // ── site tab: Forecast & Cash ──
  function forecastTabHTML(snap) {
    injectCss();
    const fc = snap.forecast, cash = snap.cash;
    return `<div class="ps-wrap ps-grid">
      <div class="ps-card"><div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
        <h4 style="margin:0">Annual cash flow &amp; forecast</h4>
        <span class="ps-sub">${fc ? 'Updated ' + esc(fc.as_of) + (fc.data && fc.data.uw_source ? ' · ' + esc(fc.data.uw_source) : '') : ''}</span></div>
        <div style="overflow-x:auto;margin-top:6px">${forecastHTML(fc)}</div><div style="max-width:620px;margin-top:10px">${exitHTML(fc)}</div></div>
      ${fc && fc.data && fc.data.income_bridge ? `<div class="ps-card"><h4>Income variance: ${fc.data.income_bridge.from_year} to ${fc.data.income_bridge.to_year}</h4>
        <div class="ps-grid" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr))"><div style="overflow-x:auto">${varianceHTML(fc)}</div><div>${varianceChart(fc)}</div></div></div>` : ''}
      <div class="ps-grid" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr))">
        <div class="ps-card"><h4>Occupancy at year end</h4>${occupancyChart(fc, snap.stacking)}</div>
        <div class="ps-card"><h4>Capital plan</h4>${capexHTML(fc)}</div>
      </div>
      <div class="ps-card"><h4>Cash, receivables, payables &amp; reserves</h4>${cashHTML(cash, { fc })}</div>
    </div>`;
  }


  // ── partner report (11×17 tabloid, landscape, 2 pages) ──
  const REPORT_CSS = `
  @page{size:17in 11in;margin:0.35in}
  *{box-sizing:border-box}
  html,body{margin:0;background:#fff;font-family:"Helvetica Neue",Helvetica,Arial,sans-serif;color:#1d2433;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  :root{--text:#1d2433;--text-dim:#5b6472;--border:#dde1e6;--surface:#fff;--surface2:#f4f6f8}
  .rp-page{width:16.3in;height:10.3in;overflow:hidden;page-break-after:always;break-after:page;display:flex;flex-direction:column;gap:.12in}
  .rp-page:last-child{page-break-after:auto;break-after:auto}
  .rp-head{display:flex;align-items:center;gap:.2in;border-bottom:3px solid #12355b;padding-bottom:.08in}
  .rp-head img.logo{height:.42in}
  .rp-head img.photo{height:.62in;width:1.1in;object-fit:cover;border-radius:6px}
  .rp-head h1{margin:0;font-size:24px;line-height:1.1}
  .rp-head .s{font-size:12px;color:#5b6472}
  .rp-head .r{margin-left:auto;text-align:right;font-size:11px;color:#5b6472}
  .rp-body{flex:1;display:grid;gap:.18in;min-height:0}
  .rp-col{display:flex;flex-direction:column;gap:.14in;min-height:0;min-width:0}
  .rp-box{border:1px solid #dde1e6;border-radius:8px;padding:.1in .14in;min-width:0}
  .rp-plan table{width:100%;font-size:13px}.rp-plan td,.rp-plan th{padding:2px 4px;text-align:right}.rp-plan td:first-child,.rp-plan th:first-child{text-align:left}.rp-plan .pos{color:#1a7f4b;font-weight:600}.rp-plan .neg{color:#c0392b;font-weight:600}.rp-plan .ps-sub{font-size:9.5px;margin-top:3px}
  .pf-t{width:100%;border-collapse:collapse;font-size:14px}.pf-t th{font-size:11.5px;color:#5b6472;font-weight:600;text-align:right;padding:4px 6px;border-bottom:1.5px solid #12355b}.pf-t tr.pf-g th{border-bottom:none;text-align:center;color:#12355b;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  .pf-t td{padding:5px 6px;text-align:right;border-bottom:1px solid #e3e6ea;white-space:nowrap}.pf-t td:first-child,.pf-t th:first-child{text-align:left}.pf-name img{height:.42in;width:.62in;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:.1in}
  .pf-roe{font-size:17px;font-weight:700;color:#1a7f4b}.pf-big{font-size:21px;font-weight:700;color:#12355b}.pf-mut{color:#6b7280}.pf-t .pos,.pf-bar .pos{color:#1a7f4b;font-weight:600}.pf-t .neg{color:#c0392b;font-weight:600}
  .pf-tight td{padding-top:2px!important;padding-bottom:2px!important}.pf-tight img{height:.3in!important}
  .pf-bar{display:flex;align-items:center;margin:.02in 0}.pf-bl{width:2.1in;font-size:12.5px;font-weight:600}.pf-bt{flex:1;font-size:12px;line-height:1.05}.pf-b{display:inline-block;height:.12in;vertical-align:middle;border-radius:2px;margin:1px .06in 1px 0}.pf-b0{background:#c7ccd3}.pf-b1{background:#2a6db0}
  .pf-notes ul{margin:0;padding-left:16px;font-size:10.5px;line-height:1.3}.pf-notes li{margin:0 0 2px}
  .rp-box h3{margin:0 0 .06in;font-size:13px;color:#12355b;text-transform:uppercase;letter-spacing:.04em}
  .rp-foot{font-size:9.5px;color:#8a919c;display:flex;justify-content:space-between}
  .rp-page .ps-wrap{font-size:12px}
  .rp-page .ps-floor{min-height:70px}
  .rp-page .ps-s .t{font-size:11.5px}.rp-page .ps-s .r{font-size:12px}
  .rp-page table.ps-t{font-size:11.5px}
  .rp-page table.ps-t th,.rp-page table.ps-t td{padding:3px 8px}
  .rp-page .rp-cash table.ps-t th,.rp-page .rp-cash table.ps-t td{padding:1.5px 8px}
  .rp-page table.ps-t .ps-note{font-size:10px;line-height:1.2}
  .rp-page .rp-cf table.ps-t td{padding:1px 8px}.rp-page .rp-cf .ps-narr li{line-height:1.22;margin:0}
  .rp-foot span:last-child{white-space:nowrap;margin-left:.2in}
  .rp-page .ps-pill{font-size:8.5px}
  .rp-page .ps-narr li{font-size:11px;line-height:1.3;margin:1px 0}
  .rp-page .ps-foot,.rp-page .ps-wrap > .ps-sub:last-child{font-size:9px;line-height:1.25}
  .rp-small table.ps-t td{white-space:nowrap}
  .rp-small table.ps-t{font-size:10.5px}.rp-small table.ps-t td,.rp-small table.ps-t th{padding:2px 6px}
  .rp-small table.ps-t td:first-child{white-space:normal;line-height:1.15}
  .rp-stack .ps-wrap{height:100%;display:flex;flex-direction:column}
  .rp-stack .ps-floors{flex:1;min-height:0}
  .rp-stack .ps-floor{flex:1 1 0;max-height:1.5in;min-height:.5in}
  .rp-stack .ps-blds[style*=grid] .ps-floor{flex:none}
  .rp-stack .ps-blds[style*=grid] .ps-s{padding:2px 5px;gap:0;line-height:1.1}.rp-stack .ps-blds[style*=grid] .ps-s .t{line-height:1.05}.rp-stack .ps-blds[style*=grid] .ps-floor{min-height:.58in}.rp-stack .ps-blds[style*=grid] .ps-floors{gap:2px}
  .rp-stack .ps-bldg{margin:6px 0 4px;font-size:12px}
  .rp-small table.ps-t{font-size:10px}
  .rp-small table.ps-t th,.rp-small table.ps-t td{padding:1.5px 6px}
  .rp-small .ps-narr li{font-size:11px}
  .rp-iv table.ps-t{font-size:14px}.rp-iv table.ps-t td,.rp-iv table.ps-t th{padding:5px 8px}.rp-iv .ps-ivn{font-size:12.5px;line-height:1.35}.rp-iv .ps-note{font-size:11px}
  .noprint{position:fixed;top:10px;right:10px}
  @media print{.noprint{display:none}}
  @media screen{body{background:#e9ecef}.rp-page{background:#fff;margin:.3in auto;padding:.35in;width:17in;height:11in;box-shadow:0 2px 12px rgba(0,0,0,.15)}}
  `;
  // long cash plans print as two side-by-side tables
  function splitPlan(rowsHtml) {
    const rows = rowsHtml.split('</tr>').filter(r => r.trim()).map(r => r + '</tr>');
    if (rows.length <= 11) return `<table class="ps-t">${rows.join('')}</table>`;
    const h = Math.ceil(rows.length / 2);
    return `<div style="display:flex;gap:.12in;align-items:flex-start"><table class="ps-t" style="flex:1">${rows.slice(0, h).join('')}</table><table class="ps-t" style="flex:1">${rows.slice(h).join('')}</table></div>`;
  }
  function reportHTML(snap, meta = {}) {
    const st = snap.stacking, fc = snap.forecast, cash = snap.cash;
    const asOf = (fc && fc.as_of) || (st && st.as_of) || new Date().toISOString().slice(0, 10);
    const month = new Date(asOf + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const head = (sub) => `<div class="rp-head">
      ${meta.logo ? `<img class="logo" src="${esc(meta.logo)}" alt="">` : ''}
      ${meta.photo ? `<img class="photo" src="${esc(meta.photo)}" alt="">` : ''}
      <div><h1>${esc(meta.name || '')}</h1><div class="s">${esc(sub)}${meta.sqft ? ' · ' + sf(meta.sqft) + ' SF' : ''}</div></div>
      <div class="r"><b>Monthly property snapshot — ${esc(month)}</b><br>Prepared ${esc(asOf)} · First Mile Capital · Confidential</div></div>`;
    const foot = (n) => `<div class="rp-foot"><span>Sources: ${esc([st && st.source_file, fc && fc.data && fc.data.uw_source, cash && cash.source_file].filter(Boolean).join(' · '))}</span><span>Page ${n} of ${fc && fc.data && fc.data.income_bridge ? 3 : 2}</span></div>`;
    const curY = new Date(asOf).getFullYear();
    const fy = fc && fc.data && (fc.data.years || []).find(y => y.year === curY);
    const ny = fc && fc.data && (fc.data.years || []).find(y => y.year === curY + 1);
    const kpis = `<div class="ps-wrap ps-kpis" style="gap:22px">
      <div class="ps-kpi"><b>${st ? pct(st.data.occupancy_pct) : '—'}</b><span>Occupied today</span></div>
      <div class="ps-kpi"><b>${fy ? fmtM(fy.noi) : '—'}</b><span>${curY} NOI (${fy && fy.basis === 'estimate' ? 'full-year est.' : 'act + bgt'})</span></div>
      <div class="ps-kpi"><b>${ny ? fmtM(ny.noi) : '—'}</b><span>${curY + 1} NOI (${ny && ny.basis === 'budget' ? 'budget' : ny && ny.basis === 'in-place leases' ? 'signed leases' : 'UW'})${ny && ny.free_rent ? ' · ANOI ' + fmtM(ny.anoi) : ''}</span></div>
      <div class="ps-kpi"><b>${cash ? fmtM(cash.data.reserves_total) : '—'}</b><span>Reserves</span>${cash ? reserveSplit(cash.data) : ''}</div></div>`;
    const uo = fc && fc.data && fc.data.uw_original, rt = fc && fc.data && fc.data.returns;
    const plan = uo && uo.irr != null ? (() => {
      const dIrr = rt && rt.irr != null ? (rt.irr - uo.irr) * 100 : null, dEmx = rt && rt.emx != null ? rt.emx - uo.emx : null;
      const chg = (v, f) => v == null ? '—' : `<span class="${v < 0 ? 'neg' : 'pos'}">${v >= 0 ? '+' : ''}${f(v)}</span>`;
      return `<div class="rp-box rp-plan"><h3>Original plan vs now</h3>
        <table class="ps-t"><tr><th></th><th>At closing</th><th>Projected now</th><th>Change</th></tr>
        <tr><td>Levered IRR</td><td>${pct(uo.irr)}</td><td><b>${rt && rt.irr != null ? pct(rt.irr) : '—'}</b></td><td>${chg(dIrr, v => v.toFixed(1) + ' pts')}</td></tr>
        <tr><td>Equity multiple</td><td>${(+uo.emx).toFixed(2)}x</td><td><b>${rt && rt.emx != null ? (+rt.emx).toFixed(2) + 'x' : '—'}</b></td><td>${chg(dEmx, v => v.toFixed(2) + 'x')}</td></tr>
        ${uo.equity ? `<tr><td>Equity</td><td>${fmtM(uo.equity)}</td><td>${rt && rt.equity ? fmtM(rt.equity) : '—'}</td><td></td></tr>` : ''}</table>
        <div class="ps-sub">Closing: ${esc(String(uo.label || '').replace(/\s*\(.*$/, ''))}. Now: ${esc((rt && rt.label) || '—')}.${uo.irr_note ? ' Levered IRR: ' + esc(uo.irr_note) + '.' : ''}</div></div>`;
    })() : '';
    const p1 = `<div class="rp-page">${head('Stacking plan, occupancy, cash & reserves')}
      <div class="rp-body" style="grid-template-columns:11.2in 1fr">
        <div class="rp-col"><div class="rp-box rp-stack" style="flex:1;overflow:hidden">${stackingHTML(st, { compact: true })}</div></div>
        <div class="rp-col">
          <div class="rp-box">${kpis}</div>${plan}${rt && rt.exit ? `<div class="rp-box">${exitHTML(fc)}</div>` : ''}
          <div class="rp-box"><h3>Occupancy at year end</h3>${occupancyChart(fc, st, { width: 440, height: 170 })}</div>
          <div class="rp-box rp-cash" style="flex:1;overflow:hidden"><h3>Cash &amp; reserves</h3>${cashHTML(cash, { compact: true })}</div>
        </div></div>${foot(1)}</div>`;
    const p2 = `<div class="rp-page">${head('Annual cash flow, NOI forecast & capital plan')}
      <div class="rp-body" style="grid-template-rows:auto 1fr">
        <div class="rp-box rp-cf"><h3>Annual cash flow — prior years actual, ${curY} actual + budget, ${curY + 1} and later from the ongoing underwriting</h3>${forecastHTML(fc, { compact: true })}</div>
        <div class="rp-small" style="display:grid;grid-template-columns:1.25fr 1fr;gap:.18in;min-height:0">
          <div class="rp-box" style="overflow:hidden"><h3>${ny ? curY + 1 : ''} capital plan by project</h3>${capexHTML(fc, { compact: true })}</div>
          <div class="rp-box" style="overflow:hidden"><h3>${esc((cash && cash.data.next_year && cash.data.next_year.label) || 'Cash plan')}</h3>${cash && cash.data.next_year ? splitPlan(planRows(cash.data, fc) + (cash.data.next_year.surplus_shortage != null ? `<tr class="k"><td>Surplus / (shortage)</td><td class="${cash.data.next_year.surplus_shortage < 0 ? 'neg' : ''}">${fmtD(cash.data.next_year.surplus_shortage)}</td></tr>` : '')) : '<div class="ps-sub">No next-year cash plan on file.</div>'}
            ${fc && fc.data && (fc.data.adjustments || []).length ? `<h3 style="margin-top:.12in">Changes vs. the underwriting file</h3><ul class="ps-narr">${fc.data.adjustments.map(a => `<li><b>${a.year}</b> ${fmtK(a.noi_delta)} NOI — ${esc(a.reason)}</li>`).join('')}</ul>` : ''}
          </div></div>
      </div>${foot(2)}</div>`;
    const iv = fc && fc.data && fc.data.income_bridge;
    const p3 = iv ? `<div class="rp-page">${head('Income variance, ' + iv.from_year + ' to ' + iv.to_year)}
      <div class="rp-body rp-iv" style="grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr">
        <div class="rp-box"><h3>What changes income from ${iv.from_year} to ${iv.to_year}</h3>${varianceHTML(fc, { split: true })}</div>
        <div class="rp-box"><h3>Bridge</h3>${varianceChart(fc, 700, 400)}</div>
        <div class="rp-box" style="grid-column:1/-1;overflow:hidden"><h3>Notes</h3>${varianceNotes(iv)}</div>
      </div>${foot(3)}</div>` : '';
    return p1 + p2 + p3;
  }
  // Shrinks a page's text just enough that no box is cut off at the bottom (runs in the report document).
  const FIT = `<script>(function(){
    document.querySelectorAll('.rp-page').forEach(function(p){
      var boxes=[].slice.call(p.querySelectorAll('.rp-box'));
      var body=p.querySelector('.rp-body'); if(!body||!boxes.length) return;
      var over=function(){return boxes.some(function(b){return b.scrollHeight-b.clientHeight>2})||body.scrollHeight-body.clientHeight>2};
      for(var z=1;z>0.74&&over();z-=0.02) boxes.forEach(function(b){b.style.zoom=z.toFixed(2)});
      // layout report read by run_monthly.py (every property has a different list length)
      var bad=[], name=((p.querySelector('.rp-head h1,.rp-head h2,h1,h2')||{}).textContent||'').trim(), t=function(e){return e.textContent.trim().replace(/\\s+/g,' ').slice(0,60)};
      boxes.forEach(function(b){ if(b.scrollHeight-b.clientHeight>2||b.scrollWidth-b.clientWidth>3) bad.push('cut off: '+t(b)); });
      if(body.scrollHeight-body.clientHeight>2) bad.push('page overflows');
      var fz=parseFloat(boxes[0].style.zoom||1); if(fz<0.8) bad.push('text shrunk to '+Math.round(fz*100)+'%');
      p.querySelectorAll('table.ps-cx').forEach(function(tb){ var r=tb.rows; if(!r.length) return;
        if(r[0].className==='k') bad.push('subtotal separated from its section: '+t(r[0]));
        if(r[r.length-1].className==='sec') bad.push('section header alone at the bottom: '+t(r[r.length-1])); });
      p.querySelectorAll('td,th,h3').forEach(function(e){ if(e.scrollWidth-e.clientWidth>3&&getComputedStyle(e).overflow!=='visible'&&e.clientWidth) bad.push('text cut: '+t(e)); });
      p.querySelectorAll('.ps-floor').forEach(function(f){ var bot=f.getBoundingClientRect().bottom;
        f.querySelectorAll('.ps-s').forEach(function(e){ if(e.getBoundingClientRect().bottom>bot+2||e.scrollHeight-e.clientHeight>3) bad.push('suite spills out of its floor: '+t(e)); }); });
      p.setAttribute('data-layout',JSON.stringify({page:name,zoom:fz,problems:bad}));
    });
  })()</`+`script>`;
  function reportDocument(snap, meta = {}) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(meta.name || 'Property')} — snapshot</title>
      <style>${CSS}${REPORT_CSS}</style></head><body>
      <button class="noprint" onclick="window.print()" style="padding:8px 14px;font-weight:600">Print / Save as PDF</button>
      ${reportHTML(snap, meta)}${FIT}</body></html>`;
  }

  // Downscale a photo to a small JPEG data URL so PDFs stay small enough to email.
  async function thumb(url, w = 240) {
    if (!url) return '';
    try {
      const img = new Image(); img.crossOrigin = 'anonymous';
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url; });
      const c = document.createElement('canvas'); c.width = w; c.height = Math.round(img.naturalHeight * w / img.naturalWidth);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.65);
    } catch (e) { return url; }
  }
  // Portfolio summary: projected IRR / EMx vs the closing plan for every property, first page of the combined PDF.
  function portfolioHTML(items) {
    const asOf = items.map(it => it.snap.forecast && it.snap.forecast.as_of).filter(Boolean).sort().pop() || new Date().toISOString().slice(0, 10);
    const month = new Date(asOf + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const curY = new Date(asOf).getFullYear();
    const x = (v, d = 2) => v == null ? '—' : (+v).toFixed(d) + 'x';
    const rows = items.map(it => {
      const fc = it.snap.forecast, st = it.snap.stacking, d = (fc && fc.data) || {};
      const uo = d.uw_original && d.uw_original.irr != null ? d.uw_original : null, rt = d.returns && d.returns.irr != null ? d.returns : null;
      const y = (n) => (d.years || []).find(r => r.year === n) || {};
      const cy = y(curY), ny = y(curY + 1);
      const eq = (rt && rt.equity) || (uo && uo.equity) || null;
      return { name: it.meta.name, photo: it.meta.photo, uo, rt, eq, occ: st && st.data.occupancy_pct,
        noi0: cy.noi, noi1: ny.noi, cf1: ny.cash_flow_after_debt,
        dist0: d.no_distributions ? null : d.distributed_ytd && d.distributed_ytd.amount,
        gross1: d.no_distributions || ny.distribution == null ? null : ny.distribution - (ny.distribution_capital || 0),
        amf1: d.no_distributions ? null : (ny.amf || 0), cap1: ny.distribution_capital || 0, amfDef: ny.amf_deferred || 0,
        dist1: d.no_distributions ? null : (ny.distribution != null ? ny.distribution - (ny.distribution_capital || 0) - (ny.amf || 0) : null),
        roeEq: d.equity_basis && ny.equity_basis, roe1: d.no_distributions ? null : ny.roe, noDist: d.no_distributions };
    });
    const chg = (a, b, f) => a == null || b == null ? '' : Math.abs(b - a) < 0.005 ? '<span class="pf-mut">no change</span>' : `<span class="${b - a < 0 ? 'neg' : 'pos'}">${b - a >= 0 ? '+' : ''}${f(b - a)}</span>`;
    const tr = rows.map(r => `<tr>
      <td class="pf-name">${r.photo ? `<img src="${esc(r.photo)}" alt="">` : ''}<b>${esc(r.name)}</b></td>
      <td>${r.eq ? fmtM(r.eq) : '—'}</td>
      <td class="pf-big">${r.rt ? pct(r.rt.irr) : '—'}</td><td class="pf-mut">${r.uo ? pct(r.uo.irr) : '—'}</td><td>${r.uo && r.rt ? chg(r.uo.irr * 100, r.rt.irr * 100, v => v.toFixed(1) + ' pts') : ''}</td>
      <td class="pf-big">${r.rt ? x(r.rt.emx) : '—'}</td><td class="pf-mut">${r.uo ? x(r.uo.emx) : '—'}</td><td>${r.uo && r.rt ? chg(+r.uo.emx, +r.rt.emx, v => v.toFixed(2) + 'x') : ''}</td>
      ${r.rt && r.rt.exit ? `<td>${saleDay(r.rt.exit)}</td><td><b>${cap2(r.rt.exit.base_cap)}</b></td><td>${cap2(r.rt.exit.implied_cap)}</td>` : '<td>—</td><td>—</td><td>—</td>'}
      <td>${r.occ != null ? pct(r.occ) : '—'}</td><td>${fmtM(r.noi0)}</td><td>${fmtM(r.noi1)}</td>
      <td class="${r.cf1 < 0 ? 'neg' : ''}">${r.cf1 != null ? fmtM(r.cf1) : '—'}</td>
      <td>${r.noDist ? 'n/a' : (r.dist0 != null ? fmtM(r.dist0) : '—')}</td>
      ${r.noDist ? '<td colspan="5" class="pf-mut" style="text-align:center">asset management only</td>' : !r.gross1 && r.cap1 ? `<td colspan="5" class="pf-mut" style="text-align:center;white-space:normal">${fmtM(r.cap1)} refi proceeds (return of capital); no operating distribution</td>` : r.gross1 == null || !r.gross1 ? '<td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>' : `
      <td>${fmtM(r.gross1)}</td><td class="pf-mut">${r.roeEq ? pct(r.gross1 / r.roeEq) : '—'}</td>
      <td class="pf-mut">${r.amf1 ? '(' + fmtM(r.amf1) + ')' : '$0'}${r.amfDef ? `<br><span style="font-size:10px">${fmtM(r.amfDef)} deferred</span>` : ''}</td>
      <td><b>${fmtM(r.dist1)}</b></td><td class="pf-roe">${r.roeEq ? pct(r.dist1 / r.roeEq) : '—'}</td>`}</tr>`).join('');
    // paired bars: closing vs projected IRR
    const withIrr = rows.filter(r => r.rt || r.uo), max = Math.max(0.2, ...withIrr.map(r => Math.max(r.rt ? r.rt.irr : 0, r.uo ? r.uo.irr : 0)));
    const bw = 2.05;  // inches for the longest bar
    const bars = withIrr.map(r => `<div class="pf-bar"><div class="pf-bl">${esc(r.name)}</div><div class="pf-bt">
      <div class="pf-b pf-b0" style="width:${(r.uo ? r.uo.irr : 0) / max * bw}in"></div><span class="pf-v pf-mut">${r.uo ? pct(r.uo.irr) : 'no closing UW'}</span>
      <br><div class="pf-b pf-b1" style="width:${(r.rt ? r.rt.irr : 0) / max * bw}in"></div><span class="pf-v"><b>${r.rt ? pct(r.rt.irr) : '—'}</b> ${r.rt ? x(r.rt.emx) : ''}</span></div></div>`).join('');
    const notes = rows.filter(r => r.uo || r.rt).map(r => `<li><b>${esc(r.name)}</b> — closing: ${esc(String((r.uo && r.uo.label) || '—').replace(/\s*\(.*$/, ''))}; now: ${esc((r.rt && r.rt.label) || '—')}</li>`).join('');
    const ex = rows.filter(r => r.rt && r.rt.exit);
    const capGrid = !ex.length ? '' : `<table class="ps-t"><tr><th>Deal · sale date</th>${ex[0].rt.exit.rows.map(c => `<th>${cap2(c.cap)}</th>`).join('')}<th>Base case</th></tr>${ex.map(r => { const e = r.rt.exit;
      return `<tr><td><b>${esc(r.name)}</b><br><span class="pf-mut">sale ${saleDay(e)}</span></td>${e.rows.map(c => `<td${Math.abs(c.cap - e.base_cap) < 1e-6 ? ' class="ex-b"' : ''}>${pct(c.irr)}<br><span class="pf-mut">${c.emx.toFixed(2)}x</span></td>`).join('')}<td class="ex-b">${pct(e.base.irr)}<br><span class="pf-mut">${e.base.emx.toFixed(2)}x at ${cap2(e.base_cap)}</span></td></tr>`; }).join('')}</table>`;
    return `<div class="rp-page">
      <div class="rp-head">${items[0] && items[0].meta.logo ? `<img class="logo" src="${esc(items[0].meta.logo)}" alt="">` : ''}
        <div><h1>Portfolio summary</h1><div class="s">Projected returns vs. the original plan at closing · ${rows.length} properties</div></div>
        <div class="r"><b>Monthly property snapshot — ${esc(month)}</b><br>Prepared ${esc(asOf)} · First Mile Capital · Confidential</div></div>
      <div class="rp-body" style="grid-template-rows:auto 1fr;gap:.16in">
        <div class="rp-box"><table class="pf-t${rows.length > 9 ? ' pf-tight' : ''}">
          <tr class="pf-g"><th></th><th></th><th colspan="3">Levered IRR</th><th colspan="3">Equity multiple</th><th colspan="3">Planned sale</th><th colspan="4">Operations</th><th></th><th colspan="5">${curY + 1} plan — gross, First Mile fee, net to investors</th></tr>
          <tr><th>Property</th><th>Equity (UW)</th><th>Projected now</th><th>At closing</th><th>Change</th><th>Projected now</th><th>At closing</th><th>Change</th><th>Sale date</th><th>Exit cap</th><th>Implied cap</th>
            <th>Occupied</th><th>${curY} NOI</th><th>${curY + 1} NOI</th><th>${curY + 1} cash after debt &amp; cap.</th><th>${curY} distributed YTD (net)</th><th>Gross</th><th>Gross RoE</th><th>Asset mgmt fee</th><th>Net to investors</th><th>Net RoE</th></tr>
          ${tr}</table></div>
        <div style="display:grid;grid-template-columns:1fr 1.12fr .95fr;gap:.16in;min-height:0">
          <div class="rp-box"><h3>Levered IRR — at closing (grey) vs projected now (blue)</h3>${bars}</div>
          <div class="rp-box"><h3>Levered IRR and multiple by exit cap</h3>${capGrid}</div>
          <div class="rp-box pf-notes"><h3>How to read this</h3><ul>
            <li><b>Exit cap</b> prices the sale on NOI of the 12 months after it; <b>implied cap</b> is NOI of the 12 months before it ÷ the same price. Free rent is added back in both. The five NJ deals’ projected returns deduct 4.5% of the price at sale: 1% selling costs plus NJ’s 3.5% seller fee. At-closing figures keep the selling costs used at the time.</li>
            <li><b>Projected now</b> = the property's current ongoing underwriting (latest operating results, leasing and capital plan through the planned sale). <b>At closing</b> = the underwriting file the deal was approved on.</li>
            <li>${curY} NOI is actual through the last closed month plus budget; ${curY + 1} NOI matches the ongoing underwriting (575 Broadway: its 10-year cash flow; 41 Flatbush: signed leases only).</li>
            <li><b>Gross</b> = what the property distributes; the <b>asset-management fee</b> goes to First Mile out of it; <b>net</b> is what investors receive. RoE = that amount ÷ the equity basis: contributed equity less what refinances and parcel sales have returned. 575 Broadway and 41 Flatbush have no First Mile ownership, so no distributions or returns are shown.</li>
            ${notes}</ul></div>
        </div></div>
      <div class="rp-foot"><span>Detail for each property follows (two pages each).</span><span>Portfolio summary</span></div></div>`;
  }
  // Several properties in one document (one PDF for the monthly partner email).
  function reportDocumentMulti(items) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Monthly property snapshots</title>
      <style>${CSS}${REPORT_CSS}</style></head><body>
      ${portfolioHTML(items)}${items.map(it => reportHTML(it.snap, it.meta)).join('')}${FIT}</body></html>`;
  }

  window.PropSnap = { load, stackingHTML, forecastHTML, occupancyChart, capexHTML, cashHTML, forecastTabHTML, reportHTML, reportDocument, reportDocumentMulti, portfolioHTML, thumb, REPORT_CSS, fmt: { fmtK, fmtM, fmtD, pct, sf, esc } };
})();

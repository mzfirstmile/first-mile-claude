# Monthly property sync (Dropbox → Supabase → Property Financials page + partner PDF)

Runs on Morris's Mac (Dropbox is local) as a Claude desktop scheduled task on the
**15th**; any property whose last month isn't closed yet is checked again on the
**20th** (`run_monthly.py should-run` decides). Two halves:

1. **Deterministic (Python):** `sync_gl.py` (budgets + monthly actuals from Yardi
   exports, with a YTD tie-out against the latest Budget Comparison),
   `../sync_balance_sheets.py` / `../sync_rent_rolls.py` on the newest files found.
2. **Claude-read (hand-built Excel):** stacking plan, forecast (refreshed "ongoing
   UW"), cash / reserves. Each is written as JSON and uploaded with
   `push_snapshot.py FILE.json` → table `property_snapshots` (newest `as_of` per
   property + kind is what the page and PDF show).

Helpers: `xl_dump.py FILE [SHEET rows cols]` prints a workbook as text;
`gl_totals.py --property X --years 2026 2027` gives revenue / opex / NOI from the GL
tables (closed actuals + budget for the open months).

Dropbox root: `~/Library/CloudStorage/Dropbox-FirstMileProp`. Property folders and
ids: `common.py` `PROPERTIES`.

## Where to look (newest file wins; ignore `OLD`, `Archive`, `~$` lock files)

| What | Where |
|---|---|
| Stacking plan | `<prop>/6 - Investors/A. Investor Reports/<latest YYYY Qn>/*Stacking Plan*.xlsx` (Red Bank: `Investor Reports/<latest>/Stacking plan*.xlsx`, one sheet per building). Use the *current* stack sheet, not "Future" (put future/possible deals in `pipeline`). If a quarter folder has no stacking file, use the newest earlier one. No stacking file at all (Deforest, Metropolitans) → build from the newest rent roll (Deforest: `1 - DD…/K. Rent Roll & Stacking Plan/`; Metros: `2.2 Passive Investments/<prop>/`), floors from suite numbers. |
| Rent per cell | The stack cell's rent if shown; otherwise the tenant's current rent PSF from the rent roll / `rent_roll` table. `rent_psf` is annual $/SF of the rent in effect **today**; a scheduled step goes in `rent_note` ("$41.00 from 5/1/27"). |
| Forecast, ongoing UW | `<prop>/0 - Executive/H. Underwriting/` → ongoing UW file (61 SP `Ongoing UW Tracking/*Ongoing underwriting analysis*`, Paramus Plaza `ongoing underwriting/`, 340 `340 Ongoing Operational UW/`, 1700 `ReCap Underwriting…/<year>/Greenwhich UW V*`, 575 `10 Year Cash Flow/`, Red Bank `Undewriting - 2026/`, Deforest `4 - Accounting/…/CASH FLOW/*FM UW v*`, Metros `UW/`). |
| Cash, AR/AP, reserves, next-year cash plan | `<prop>/4 - Accounting/A. Month_Quarter Financials/CASH FLOW/` newest workbook (sheets "Cash Flow 12.31.YYYY", "AP Summary", "AR", "Budget"). Reserves also on the newest Yardi balance sheet (`Balance_Sheet_*.xlsx` — escrow / reserve / TI-LC reserve accounts). 575 Broadway and Paramus Plaza have no CASH FLOW folder → use the balance sheet + Monthly Reports. |
| Capex plan (next year, by project) | Approved budget file `2.1…/0. Overall Property Management/Budgets/<next year> Budgets/<dir>/` (sheets "Capital", "*Non-Recur Projects", "Leasing & CapEx Assumptions") and the CASH FLOW workbook's "YYYY TI / Bldg / LC" sheets. |

## Snapshot JSON (one file per property + kind)

```json
{"property_id": "recqfxJfdqCXCLOuD", "kind": "stacking", "as_of": "2026-12-21",
 "period_label": "Q4 2026", "source_file": "<path relative to Dropbox root>",
 "notes": "anything odd you noticed", "data": { ... }}
```

### kind = stacking
```json
{"title": "Stacking Plan – Q4 2026", "total_rsf": 279700, "leased_rsf": 272705,
 "vacant_rsf": 6995, "occupancy_pct": 0.975,
 "prior":  {"label": "Q3 2026", "occupancy_pct": 0.9547},
 "next":   {"label": "Q1 2027 (projected)", "occupancy_pct": 0.9947},
 "buildings": [{"name": "61 S Paramus", "floors": [
   {"floor": "5", "rsf": 58625, "suites": [
     {"suite": "575", "tenant": "Mass Mutual Insurance", "sf": 6960, "rent_psf": 38.25,
      "rent_note": null, "lease_exp": "2028-11-30", "exp_note": null,
      "status": "leased", "note": null}]}]}],
 "pipeline": [{"tenant": "Samsung (possible)", "sf": 3612, "suite": "260 & 265", "note": "Q1 2027"}]}
```
Floors top → bottom, suites left → right as in the source. `status`: `leased`,
`vacant`, `signed` (lease signed, not yet occupying). Amenity / café / mgmt office
suites: `status: "leased"`, `tenant` = the use, `rent_psf: null`.
Tenant display rule: **Lincoln National Life → "Lincoln National Life (Osaic)"**.

### kind = forecast (the refreshed "ongoing UW")
Five years: current year → current + 4.
```json
{"uw_source": "<file> / <sheet>", "uw_label": "Ongoing UW v4 (Q4 2025 update)",
 "years": [
  {"year": 2026, "basis": "actual+budget", "revenue": 0, "opex": 0, "noi": 0,
   "capex": 0, "tilc": 0, "debt_service": 0, "cash_flow_after_debt": 0,
   "occupancy_pct": 0.97, "narrative": "Jan–Nov closed + Dec budget. NOI +5% vs 2025: Morgan Stanley free rent burned off in March; Frieslandcampina downsized 11.4K SF."},
  {"year": 2027, "basis": "budget", ...},
  {"year": 2028, "basis": "uw", ...}],
 "occupancy_history": [{"year": 2024, "occupancy_pct": 0.965, "source": "Q4 2024 stacking plan"}],
 "adjustments": [{"year": 2028, "noi_delta": -250000, "reason": "Lincoln (Osaic) 15,638 SF expires 6/30/27 — UW assumed renewal; no renewal signed as of Dec 2026, 6 mo downtime added"}],
 "returns": {"irr": 0.14, "emx": 2.57, "equity": 31500000, "label": "Current projection"},
 "capex_plan": {"year": 2027, "source": "<file>", "total": 2850137,
   "projects": [{"project": "UBS TI (#460)", "category": "TI", "amount": 1800640, "timing": "Q1 2027", "note": null}]}}
```
- `basis`: current year = `actual+budget` and **its numbers come from `gl_totals.py`**
  (closed actuals + budget for open months); next year = `budget` (approved budget,
  also `gl_totals.py`); later years = `uw`, from the ongoing UW file's annual CF.
- Refresh the UW years each month: start from the ongoing UW file, then adjust for
  leases / amendments / move-outs that happened since that file was saved (compare
  against the current stacking plan + rent roll + `0. Overall Property Management/Lease Amendment Tracking Sheet.xlsx`).
  Every change goes in `adjustments` with the reason; `noi` is the adjusted number.
- `narrative`: 1–2 sentences per year explaining the move vs the prior year in
  plain words — big free-rent periods, large move-outs / move-ins, rent steps,
  tax or insurance jumps. Name tenants and SF.
- `occupancy_history`: actual **year-end** occupancy for each prior year since
  acquisition; every `years[]` row's `occupancy_pct` is projected year-end
  occupancy. Together they drive the occupancy-by-year chart.
- Prior years' NOI and distributions are NOT stored here — the page / PDF read
  them live from `actuals_line_items` and the Investor Waterfalls ledger
  (`iw_ledger` distributions + AMF; AppFolio batches feed that ledger).
- Amounts positive; `noi = revenue − opex`. `capex` / `tilc` / `debt_service` as
  positive outflows; `reserve_draw` = net draw from reserves that funds capex/TI-LC
  (positive = draw, negative = deposit into reserves);
  `cash_flow_after_debt = noi − capex − tilc − debt_service + reserve_draw`
  → this is what's available to distribute. Optional `distribution` = planned
  distribution for that year (from the cash plan / UW).
- `distribution_history`: `[{"year": 2024, "distributed": 2205000, "amf": 630000,
  "source": "FM Paramus JV LLC 2024 Form 1065 Sch. M-2 / iw_ledger"}]` — what was
  actually paid out each prior year (tax returns in `FM Accounting - Shared LJ/<property>/<JV entity>/<year>`,
  cross-checked with the Investor Waterfalls ledger). **575 Broadway: FM has no
  ownership — omit distributions; show cash flow only.**

### kind = cash
```json
{"label": "Cash flow to 12/31/2026", "as_of": "2026-12-21",
 "bank_balance": 580831, "ap_outstanding": 1206190, "ar_outstanding": 151753,
 "reserves": [{"name": "Leasing reserve (UBS)", "balance": 2326020, "note": null}],
 "reserves_total": 2326020,
 "lines": [{"section": "To year end", "label": "Bank balance 12/21", "amount": 580831},
           {"section": "To year end", "label": "AP outstanding", "amount": -1206190}],
 "surplus_shortage": -482236,
 "next_year": {"label": "2027 cash plan", "lines": [{"label": "Distributions", "amount": -2205000}], "surplus_shortage": -1103291}}
```
Signs: cash in positive, cash out negative (as in the workbooks).

## Monthly run (scheduled task, 15th, then daily from the 20th until the month goes out)

1. `python3 run_monthly.py should-run` — stop on `skip` (before the 15th, 16th–19th after a first
   pass, month done, or already sent to the partners). The daily check ends with the calendar month:
   from the 1st the target is the next month.
2. `python3 run_monthly.py gl` — loads approved budgets + every closed month it can find
   (`sync_gl.py --commit`), and records per property whether last month is closed.
   On the 20th only the properties still open are re-synced. It also runs `uw_distributions.py --commit`
   (section "Distributions paid"); if it reports an error, fix that before refreshing the snapshots.
3. `python3 run_monthly.py preflight` — exit code 2 = inputs are missing (books, balance
   sheet, budget, distributions, closing UW); it has emailed Morris the list. Stop there and
   report; build only after he fixes them or replies to go ahead (`--ignore` to override).
   It emails him only when something new is missing, plus a reminder every 5 days. His reply shows
   up in `feedback.py pending`; only a clear go-ahead from mz@ for that month counts.
4. Refresh the snapshots for every property (Deforest + the Metropolitans have no Yardi
   books — refresh from their UW / rent roll / cash files only):
   - Re-read the newest stacking plan, ongoing UW, cash flow workbook, rent roll,
     `0. Overall Property Management/Lease Amendment Tracking Sheet.xlsx`, and anything new
     in `FM Accounting - Shared LJ/<property>` (tax returns → distribution history).
   - Start from last month's JSON (`property_snapshots`, latest `as_of`) and change only what
     moved; every UW change goes in `adjustments` with the reason. Keep narratives in sync
     with the numbers.
   - Next year's NOI comes from the property's latest Accounting CASH FLOW workbook when it
     has one (Morris 2026-12-21), not the approved budget: `python3 cf_next_year.py <dir>`
     writes `next_year_cf.json` (61 S Paramus, 340 and 1700 have workbooks; 575 / Deforest use
     their UW files; the rest stay on budget). Add `free_rent` / `narrative` there by hand when
     the workbook's NOI moves for free rent (e.g. 1700 2027: Millennium $1.51M).
   - `pnl_history.json` (work folder): acquisition date + year-end revenue / opex / NOI for closed
    years that are not in our GL tables, each with its source report. `finalize.py` merges them into
    `data.history` and sets `data.acquired`; the site's bar chart and the PDF both read them.
  - Also in the work folder: `closing_uw.json` (underwriting at closing, per property),
     `capex_status.json` (paid / not paid / expected month per capital-plan line — re-check
     against the GL, construction payment histories and the cash workbook every month),
     `free_rent.json`, `equity.json`, and `reserve_policy.json` — lender reserve deposits that
     can be requested back (Morris 2026-12-21): `{pid: {year, deposits:[{label, amount, kind:
     replacement|tilc|insurance|tax|floor}], hold_floor, distribute_surplus}}`. finalize.py shows
     the deposits and a "released back" amount (capped at that year's capex + TI/LC + premiums) in
     the forecast and adds the release to the next-year cash plan; `kind: floor` (catch-up to a
     required minimum balance) is released unless `hold_floor: true`; `distribute_surplus` lets
     the plan's distribution absorb the change (fee first, then investors). Add a property when
     its cash workbook shows separate deposit lines (61 S Paramus as of 12/2026).
     The work folder is `~/fm-jobs/property-sync/work/` (investor data — never the repo). Asset management fees come from the Investor Waterfalls
     ledger, which is loaded from `0.2 FMC Executive/4. Accounting/First Mile Monthly Distro
     Checklist.xlsx` — if that file changed since the last import, update the ledger first.
   - **Equity basis and return on equity** (Morris 2026-12-22), `equity.json` per property:
     `{amount, label, share, returned:{year:amt}, added:{year:amt}, operating_cash:{year:amt}, notes:[...]}`.
     The basis starts at contributed equity, falls the year AFTER equity comes back at a refinance or parcel
     sale (`returned`) and rises for a shortfall funded with new equity (`added`). RoE = operating distributions
     after the asset management fee / basis at the start of the year. `operating_cash` = the underwriting's
     cash flow before the fee; finalize.py uses it (x `share`) for future years with no distribution plan and
     tags them "proj". `returned` / `added` are already at the share shown. `notes` are the refinance footnotes:
     NOI, cap rate, value, loan-to-value, new loan, payoff, fee, holdback, equity returned.
     Every month, when the ongoing underwriting changes: copy its equity rows, cash flow and refinance inputs
     here, and tie basis and RoE to the file. New refinance or parcel sale = new entry + footnote.
   - Next-year commissions, recoveries and NOI also sit in `<pid>_cash.json` (`next_year.lines`): change them
     together with the forecast, `capex_plan`, `capex_status.json` and the cash-flow PDF.
   - Audit while refreshing: anything that doesn't tie (cash forecast vs balance sheet / GL,
     a capital item paid and still planned, a missing project) goes in a "Property audit —
     <Month>" email to Morris + Anthony (aalapatt@) with the numbers on both sides.
   - Write `<property_id>_<kind>.json` + `distribution_history.json` to a work folder, run
     `python3 finalize.py <dir>` (books numbers, history, Osaic naming) — fix any
     "CHECK NARRATIVE" lines it prints — then `python3 push_snapshot.py <file>` for each.
5. `python3 run_monthly.py pdfs` — prints the 11×17 PDFs (combined + per property) to
   `~/fm-jobs/property-sync/pdfs/<YYYY-MM>/` and copies them to Dropbox
   `2.1 FMC Property Management/0. Overall Property Management/Monthly Property Snapshots/<YYYY-MM>/`.
   Look at the combined PDF before sending (page images via `pdftoppm`).
6. `python3 run_monthly.py email --partners` — goes to Morris, Ricky, Toby and Stanley
   only once `partners_approved: true` is in `~/fm-jobs/property-sync/state.json`
   (set it only on Morris's say-so); until then Morris gets a review copy.
   Send only when last month is closed for every property with Yardi books, on every run (Morris 2026-12-22). If one isn't, ask him first: `preflight` emails him the
   question and `email` refuses to send (exit 2) until he says go ahead (`--ignore-open`).
   The email itself no longer lists closed-through months.
   It also refuses until the lease questions are answered ("Ask Morris before emailing").
6. `python3 run_monthly.py done --note "…"`.

Gotchas: 575 Broadway files monthly "Work Papers" (a trial balance), not a P&L — its actuals
only advance when a Yardi Budget Comparison / 12-month statement is filed. Red Bank uses
Paramount's COA and is not loaded by `sync_gl.py`; its snapshot uses Paramount's books.
1700 East Putnam's 2027 budget is the Yardi "Monthly-Cash-Flow-Summary" in the Budgets folder
(the approved workbook only carries annual totals; both tie to the dollar).

## Adding a property: history, chart and layout rules (Morris 2026-12-22)

1. **Closing date:** add `{property_id: {"acquired": "YYYY-MM-DD"}}` to `pnl_history.json` in the work folder. The bar chart starts there.
2. **Every year since acquisition:** load closed years from year-end reports (property `4 - Accounting`, `6 - Investors/Investor Reports`, lender requests) into `years`, each with revenue, opex, noi and `pnl_source`. NOI is before G&A, TI/LC, capital and debt. Use the investor report's own NOI when it states one. Never estimate a missing year; the chart shows "No report".
3. **First year (stub):** under 3 full months of ownership → the chart skips the year. 3 months or more → the chart scales it to a full year by days owned and marks it †. Set `partial` (for example "Jun 28–Dec") when that year's books start at closing: on the year's row, or under `"partial": {"2025": "Jan 21–Dec"}` when the year comes from the GL tables. If the books cover the full calendar year, leave `partial` out (575 Broadway 2025). The Forecast & Cash table and the PDF always show the actual partial-year figures.
4. **Next year:** shown as dashed bars with an asterisk, "forecast only".
5. **Stacking plan:** give every leased suite a `lease_exp`; the LXD prints on its own line under the tenant.
6. **Reserves:** name accounts so the split finds them: "TI" or "leasing" → Leasing; "repairs", "replacement", "capital" or "capex" → Repairs / capex. Taxes, insurance, security and other escrows count only in the total.
7. **PDF:** keep the combined file under 2.9 MB; pages shrink their text to fit, so check that small print is still readable.

## Deals drawn as leased without a signed document on file (Morris 2026-12-22)

If the source stacking plan shows a suite as leased and there is no lease or amendment on file, ask Morris and keep the plan as drawn until he answers. A deal he calls done stays leased, counts in occupancy, and its TI/LC lines stay `contractual`.

- **61 S Paramus, Pronomics (suites 550 and 580):** First Amendment signed 12/22/26, carried in UW v15. Both suites end 10 years after suite 580 is delivered; 8/1/27 delivery is an estimate that depends on the building permit, so move the rent start, both expirations and the 2027 base year when the commencement letter arrives. The commission is an estimate (no agreement on file) and the build-out is the 12/17/26 project budget (Morris 12/30/26) until a contractor contract is signed.

## Layout check, every property, every run (Morris 2026-12-22)

- `run_monthly.py pdfs` measures every printed page (cut-off boxes, cut text, text shrunk below 80%, a capital plan subtotal separated from its section, a section header left alone) and prints `LAYOUT p<n> <property>: <problem>`. The result must show `"layout_ok": true`. Fix and rerun before emailing.
- Then look at the pages: each property's list has a different length and may need its own fix. Render the combined PDF (`pdftoppm -r 80 -png`) and open both pages of every property; do not rely on the automatic check alone.
- Capital plan columns break between sections only (TI & leasing commissions with its subtotal, base building with its own). Project names wrap instead of being cut.

## Recovery and commission check, every property, every month (Morris 2026-12-22)

- **Recoveries:** build them lease by lease: base year (or NNN), the lease's own share and building size, each cost
  category measured over its own base and floored at zero, and any free-rent period that also waives additional rent.
  Compare with the last CAM reconciliation. Never scale them to match a budget line. (61 S Paramus' 2027 budget carried
  $1.46M: one tenant at its full share with no base year, on top of a line covering all tenants. 2025 actual: $0.71M.)
- **Commissions:** carry the full fee (signed commission agreement, else the budget's rate x rent over the paid months) and
  its payment dates; the second part is often due when free rent ends. Check that a second half is not dropped.
- The ongoing underwriting (new version), the website and both PDFs change together, then tie them out.
- 61 S Paramus: the `Recoveries` tab of UW v7+ holds the calculation. Update its base amounts from each new reconciliation.

## Ask Morris before emailing (Morris 2026-12-22)

`python3 run_monthly.py questions` lists leases ending within 12 months and the month's open questions. `email` refuses to
send until the review is recorded and every question has an answer (`--ignore-open` does not skip this).

- Ask whether a deal is being signed, whether one has probably been reached on a lease near expiration, and the final rent,
  term, free rent, TI and commission. Check the lease files and his earlier answers first.
- `questions --add "Property|question|what the forecast assumes now"` · `questions --reviewed "<what is settled and why>" --send`
  (emails Morris only; reminder every 5 days) · `questions --answer N "<his words>"` (mz@ only, never your own answer).
- Apply each answer in the underwriting, the website and the PDFs before sending.

## Changing a leasing assumption (Morris 2026-12-22: the underwriting, the PDFs and the website must tie)

1. Save a new version of the ongoing underwriting (never overwrite the last one; it may be open in Excel) and calculate it in Excel.
2. Next year: add the rent change to `changes` on the property's entry in `next_year_cf.json` ({reason, revenue, opex}); it sits on top of the accounting workbook and survives refreshes. If the workbook's NOI later changes, `cf_next_year.py` prints CHECK: drop the change once the workbook includes it.
3. Update the TI/LC projects in the forecast file and `capex_status.json` (same names), next year's `tilc`, the NOI / TI / commission lines of the cash plan, `free_rent.json`, the out-years, returns and narratives from the new version.
4. Run finalize, push, pdfs, and rebuild the 2027 cash forecast PDF (`tools/cash_forecast_2027.py` in the job folder).
5. Tie out: the change in next-year distributable cash must equal the change in the underwriting's levered cash flow, and out-year NOI must match to the dollar.

- **61 S Paramus, Osaic (suite 425):** assume it renews the full 15,638 SF from 7/1/27 (UW v6). The accounting workbook and approved budget still show half renewed and half re-leased.

## 41 Flatbush (added 2026-12-22)

Asset management only, like 575 Broadway: no distributions, RoE or closing underwriting. JLL keeps the
books, so there is no GL sync and no approved-budget load; refresh the three JSON files by hand each month
from `2.1 FMC Property Management/41 Flatbush/`:
- stacking: newest `Stacking Plan*` checked against the rent roll in `Financial Packages/<year>` and signed leases.
- forecast: prior years go in `data.history_file` (finalize.py uses it when a property has no GL books); current
  year basis `estimate` (JLL full-year look-back tab in the budget workbook), next year = the newest budget
  version (say in the narrative if it is a draft), later years basis `in-place leases` (signed leases only).
  Free rent goes in `free_rent.json`, project status and tags in `capex_status.json`; finalize overwrites
  both if they are put in the forecast file instead.
- cash: newest JLL balance sheet. Debt service stays blank until the note rates are on file.

The monthly email carries two PDFs: the combined property snapshots and that month's Debt Snapshot
(Morris 2026-12-22), to the same recipients. If the debt PDF did not build, the email goes without it and
Morris's review copy says so. Each file must stay under 2.9 MB; `send-email` handles the pair by building a
draft and adding files one at a time when attachments are too big for one Graph request.

## Email replies (snapshot / audit feedback)

Replies from Morris (mz@) or Anthony (aalapatt@) to a "Monthly property snapshots…" or
"Property audit…" email are tagged `ai_category='snapshot_feedback'` by `auto-reply`, which
sends a one-line acknowledgement and nothing else. `feedback.py pending` lists them with their
thread; after diagnosing and fixing (data → snapshot JSON + finalize + push_snapshot; logic →
property-snapshot.js / scripts, commit + push), answer with `feedback.py reply <id> <html>`
(threaded, from aiassistant@, via auto-reply `action:'thread_reply'`, which only works on
snapshot_feedback emails) and close with `feedback.py done <id>`. Partner sends still need
Morris's approval (`partners_approved`).

## Debt Snapshot (added 2026-12-22)
`debt_snapshot.py` builds an 11×17 PDF of every loan — senior mortgages and the investor (Ring / yen pref fund + USD) loans — and files it in Dropbox `0.2 FMC Executive/10. Property…/Debt Snapshots/First Mile Debt Snapshot - <Mon YYYY>.pdf`. `run_monthly.py pdfs` runs it after the property PDFs (or `run_monthly.py debt` alone).
- **Senior loans:** curated in `~/fm-jobs/property-sync/work/debt_senior.json` (one object per loan: lender, status current|proposed|repaid, balance, rate + `rate_label`, maturity, amortization, prepayment, covenants, reserves, reporting, `watch` notes, `source_files`). `bs_accounts` lists Yardi balance-sheet accounts (prefix `-` to subtract); when a newer balance sheet exists their sum replaces the balance, so balances refresh monthly. Other terms change only on a modification / refinancing — edit the JSON then.
- **Investor loans:** read live from `iw_vehicles` / `iw_positions` / `iw_ledger` (kind loan | pref_equity); deal assignment from position notes (`DEAL_RE`). Yen converted at the ECB rate (api.frankfurter.dev) and compared with the rate locked at funding.
- NOI for DSCR / debt yield = next year's forecast from `property_snapshots`.
- **Yen notes:** the amount due is shown in yen first, then in USD at the day's ECB rate. "Who the yen lenders are"
  is built from `iw_investors` (contact_name, country) and the positions; edit those records, not the PDF.
- `maturity_note` on a senior loan prints beside its maturity date and as a `*` footnote on page 1. Use it when
  the documents disagree, and clear it once the signed note is on file.

## Cost to date, yield on cost, reserve balance, years shown (Morris 2026-12-22)
`cost_reserve.json` in the work folder drives three rows under occupancy (`finalize.py apply_stub_cost_reserve`):
`{property_id: {purchase_cost, cost_from?, cost_adjust?: {year: $}, capital: {closed year: {capex, tilc}}, cost_note, reserve_balance: {year: $}, reserve_note}}`
- **Total cost to date** = purchase cost on the books + every year's capital projects and TI/LC. `cost_from` starts it in a later year, `cost_adjust` handles a sold parcel or spend outside the table. Accumulation stops at a year with no capital figure.
- **Stabilized unlevered yield on cost** = NOI with free rent added back / total cost to date. Only for years owned all 12 months.
- **Reserve balance at year-end**: a refinance holdback for leasing must be drawn in the years the leasing cost falls, through `reserve_draw`.
- **Closed-year capital** comes from the year-end budget comparisons (accounts 7100, 7150, 7250, 7300) or the balance sheet. No report found = blank, never estimated.
- **Years shown**: none before closing, none with under 3 full months of ownership (`owned_months`; such a current year is flagged `stub` and hidden).
- Below-grade floors (LL, B, cellar) are a thin one-line band; buildings over 8 floors use the dense layout in the PDF. The layout check also fails when a suite spills out of its floor.
- The same rows sit in the ongoing underwriting files: Current Returns Summary (61 S, Plaza), Summary (Red Bank), Annual CF row 4 + Corrections tab (1700), Assumptions (575, reserves only).

## "<year> Actual + Budget" tab in the ongoing underwriting files (Morris 2026-12-22)

Every ongoing underwriting file carries a tab with this year's books by account: one column per month, closed
months = actual, open months = budget, then year to date, total, original budget and variance. 61 S and Paramus
Plaza: the current-year column of the annual cash flow reads from the tab. 575 calls it "2026 Actuals". Red Bank
is by quarter (Paramount reports quarterly). 1700 and 340 keep their own projection and show the difference.
61 S also has "2026 vs 2027 NOI" (bridge + every account, one-time projects split out).

- Refresh it with each monthly close: move the new month from budget to actual, then check that the tab's NOI equals the site.
- First built with `~/fm-jobs/property-sync/tools/uw_tabs/` (`run.py`, `t.py`; writes the sheet into the xlsx
  package so charts survive, then Excel recalculates it; the paths point at a temporary folder, change them first).
- Not covered: Deforest (first full close pending), the two Metropolitan properties and 41 Flatbush (no monthly books on file).

## Exit cap table, exit vs implied cap, sale date (Morris 2026-12-22)

Every deal with projected returns shows IRR / multiple at 6.75%, 7.00%, 7.25%, 7.50% and 7.75% exit caps with the sale
date, on its PDF page, the portfolio summary and the site. Exit cap = price on NOI of the 12 months AFTER the sale;
implied cap = NOI of the 12 months BEFORE it / the same price; free rent added back in both.

- After any underwriting change: update the file pattern in `exit_caps.py` SPEC if the version changed, run
  `python3 exit_caps.py ~/fm-jobs/property-sync/work`, then `finalize.py`. It refuses a deal whose base case does not tie.
- Closing vs current returns must be on the same basis: both after the asset management fee, same IRR timing. 61 S:
  `irr_note` and `cfad_after_amf` in `closing_uw.json`; the site then compares cash flow after the fee on both sides.
- **NJ seller fee (Morris 2026-12-22):** projected sales of 61 S Paramus, Paramus Plaza, 340 Mt Kemble, Red Bank (exit and
  the 2028 NVA sale) and Deforest deduct the 3.5% NJ Graduated Percent Fee on top of the model's selling cost. Closing
  underwriting is not restated. Add it to any new NJ deal. Deforest: its 4.5% selling cost already includes the fee
  (Morris 2026-12-23), so nothing is added there.

## NOI is before non-recoverable G&A in every year (Morris 2026-12-23)

Accounting's cash-flow workbooks take G&A (GL 7061-7099) out before "Net Operating Income"; the budgets, the books and
the underwriting do not. `ga.json` in the work folder holds G&A by year; it shows on its own line below NOI. When a new
workbook is loaded in `next_year_cf.json`, add its G&A back with a `changes` row. Every month the next-year NOI on the
site and PDF must equal the ongoing underwriting to the dollar, and the narrative walks it from the approved budget.
A lease added to next-year rent brings its TI and commission into the capital plan and cash plan too.

## Distributions paid → underwriting → PDF (Morris 2026-12-23)
`uw_distributions.py --commit` rebuilds the "Actual Distributions" tab of the 61 S Paramus and Paramus Plaza underwriting from the
Investor Waterfalls ledger, recalculates the file in Excel (old copy → Archive) and carries the IRR, multiple and distributions into
the work folder (`returns`, `distribution`, `distribution_history.json`; also 340 and Red Bank history), then runs `exit_caps.py`.
It runs inside the AppFolio import on the 1st and inside `run_monthly.py gl`; a second run changes nothing. `finalize.py` + push come after.

- **Rule in the workbook:** a year uses what was paid once all 12 months are in; until then the underwriting's figure, or the amount paid if
  already higher. The sale year and years the underwriting shows short of cash stay at the underwriting.
- **Asset management fee, never count it twice:** AppFolio's 61 S batch ($183,750) includes the $52,500 fee, and the underwriting deducts that fee,
  so the tab takes the $131,250 only. Paramus Plaza's batch has $0 in AppFolio's Fee column; its returns are before the fee, so $5,200 is added
  back once. Checked against AppFolio's own breakdown (click a batch amount) on 12/23/2026, all six JVs with a fee in the ledger split.
- Tax-return years in `distribution_history.json` are never touched, only rows with confidence `ledger`.
- **340 Mt Kemble (linked 2026-12-23, Morris):** month by month. Paid months in Monthly CF row 101 read the tab, fed by AppFolio's property-level
  "340 Mt Kemble" batches (`iw_appfolio_batches`, back to the first one, 2/24/2025), before the fees the JVs pay; the model has no fee. Cash kept
  or overpaid carries in the model's own balance (row 104) into later distributions, so the multiple does not move, only timing. A shortfall in
  the 12 months after the last payment is repaid from cash flow, not shown as a capital call (row 100). The file has charts and data tables:
  edit it only through `xl_patch.py`, never save it with openpyxl. The model's Checks tab must stay all TRUE.
- 340's distributions are property-level in every year (Morris 2026-12-23): 2025 = $3,985,000 per AppFolio, not the $3,604,285 on FM 340 Kemble LLC's
  tax return, which covers that entity only. Do not reset it from the return. `amf_included` marks the fee inside the amount; finalize.py takes it
  out of the "net of the fee" row, so fee + net = the total paid.
- Red Bank returns do not use actual distributions (its model uses all 2026 cash flow).
- New file version or column: update `uw_check.py` SPEC (file) and SPEC here (rows, columns). Close the workbook in Excel first.

## Underwriting first, then the PDF (Morris 2026-12-23)
The ongoing underwriting file is the source of truth. Each month: update the underwriting (actuals tab, next-year forecast tab,
new leases, recoveries, loan), recalculate it, then copy its numbers into the forecast files. Never put a newer accounting
forecast or a lease correction into the PDF only. `uw_check.py <work>` compares NOI for every year with each file (and that cash
after debt adds up); `run_monthly.py pdfs` runs it and refuses to build on a mismatch. When a file gets a new version, update its
pattern in `uw_check.py` and `exit_caps.py`. 340 Mt Kemble and 1700 carry a "2027 Forecast" tab (budget by month + adjustments)
that feeds Monthly CF; add the same tab for the next year when its budget is approved. Prior versions go to the folder's Archive.

## Billing audit (Morris 2026-12-30)
Runs with the monthly snapshot job: did Accounting bill, and collect, everything each lease calls for? Results go to Morris and Anthony.

1. Lease record: `~/fm-jobs/property-sync/billing/leases/<property_id>.json`, taken from signed leases, amendments and commencement
   letters only (rules and shape in `billing/LEASE_ABSTRACT_BRIEF.md`). Each month look in Dropbox for new amendments and commencement
   letters first and update the record. Never fill it from the rent roll, the budget or the underwriting: that would test Yardi against itself.
2. `python3 billing_audit.py`: finds the newest Yardi rent roll and aged receivables in each property folder (each must add to its own
   total), and compares (a) rent billed per tenant with the lease for that month, including steps, free rent, lease end and area,
   (b) booked base rent less concessions with the leases for every month of the year, (c) balances over 30 and 90 days. It also lists
   changes due in the next 75 days and dates no document settles. Fields on a lease record: `yardi` = regex for its Yardi name,
   `separate_charge` = rent billed outside the rent roll's rent column (roof, parking), `left` = date a tenant left early.
3. Check every finding against the lease page, the ledger and Accounting's files (0. Overall Property Management/AR & AP Tracking:
   deposit tracker, SOPs) before calling it an error. CAM, tax and electric: compare the billed estimate with the lease's base year,
   NNN share, caps and the last reconciliation.
4. Dates or terms no document settles are questions for Morris: `run_monthly.py questions --add`, sent with the other questions.
   Record an explained difference in `billing/settled.json` so it is not raised again.
5. Write `billing/reports/<month>_review.json` (shape in `billing_email.py`), preview with `billing_email.py`, then `--send`. It goes only
   to Morris and Anthony, once a month. Anything unproven goes under "Not confirmed yet", never as an error.

Covers the six properties billed in Yardi. Red Bank (Paramount), 41 Flatbush (JLL) and the Metropolitan Avenue properties are billed by others.

## Capital plan order (Morris 2026-12-30)
On the site, partner PDF and cash report a tenant's TI and commission sit in consecutive rows (TI first), tenants are sorted by their
combined amount, and base building and one-time items by amount, largest first. The grouping uses `tenant` on each TI / LC item in
`capex_status.json`; `finalize.py` warns when a new item has no tag. The cash report matches on the names in `TEN`.

## Income variance, this year to next (Morris 2026-12-30)
Every property explains the change in income from this year to next year's budget by cause: contractual step-ups, new leases,
renewals, vacates, free rent, CAM/tax step-ups over the base year, CAM decreases from base year resets, tenant electric, one-time
billings, other income, and anything not traced to a tenant. Tenants are footnoted with amounts. Never hide a gap in another
row: it goes in "Not traced to a tenant" with the reason.

- Data: `~/fm-jobs/property-sync/tools/income_bridge.py` writes `income_bridge.json` in the work folder (tenant amounts stay
  outside this repo). It stops if a property does not tie to both years' revenue, or if the free rent change does not match.
- Site (Forecast & Cash tab) and partner PDF (page 3 of each property): `finalize.py` attaches it to the forecast. If revenue has
  moved since, it warns and leaves the table off, and the layout check then reports missing pages. Re-run the builder.
- Underwriting: `income_variance_tab.py OUT` writes a copy of each file with the "Income Variance" tab (totals are formulas, income
  links to the file, check row = 0). Recalculate in Excel one at a time, compare every cell with the original, save as a NEW version.
  Excel drops the file's iterative-calculation setting when the open session has it off: restore the original `calcPr`.
  132-40 Metropolitan is circular, so Excel changes its sensitivity table: add the tab without recalculating and store the values.
- Rent per SF (Morris 2026-12-30): every tenant in the step-up and renewal footnotes shows its contract rent per SF at each step and
  the change ("$36.00 → $40.00 → $42.00, +$6.00/SF"); recovery footnotes show the change per SF of the tenant's space. Set it with
  `B.rate(...)` / `B.camsf(...)` in the builder. The builder also checks tenants against their line and lines against the total.
- `income_variance_psf.py OUT` then adds the per-SF column to the tab as text, so no Excel recalculation is needed. It stops if any
  amount on the tab differs from `income_bridge.json`.
- Cash report: `cash_forecast_2027.py` prints the same table after each property's cash walk.
- Each month: move the closed month from budget to actual in the builder, then finalize, push, PDFs. In January change the two years.
- 41 Flatbush has no underwriting file (site and PDF only). Red Bank's base year resets are not available: Paramount reports
  recoveries in total.

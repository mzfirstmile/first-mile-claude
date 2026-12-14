# Market Research — town-level scoring scripts (2026-12-14)

Run from a Mac with `config.js` at the repo root (anon key). Downloads and caches go to
`$MR_WORK` (default `~/fm-jobs/market_research`). `le.py` needs `pyshp` + `shapely`,
`cc_score.py` needs `openpyxl` (use a venv: `python3 -m venv v && v/bin/pip install pyshp shapely openpyxl`).

| Script | Criterion | Source |
|---|---|---|
| `le.py` → `le_write.py` | Life Expectancy (+ `market_research_markets.county_fips`) | County Health Rankings 2024 analytic CSV (v147) → `dl/chr/chr2024.csv`; county of each town's centre point from Census `cb_2020_us_county_500k` → `dl/county/`. Score: ≤71 yrs → 0, linear to 100 at 81 (target_min). |
| `cc_geo.py` → `cc_score.py` | Company Concentrations (6 criteria) | `Big_Four_and_Wealth_Mgmt_Within_60mi.xlsx` (Dropbox `/1.4 Special Projects/Market Research - Claude/`, via dropbox-proxy) → `dl/cc/bf.xlsx`; offices geocoded by the Census geocoder, else city centre. Per-town straight-line 60 mi counts; Tenant Sector Diversity = both sectors 100 / one 50 / none 0. |
| `t1drive.py` → `t1write.py` | Number of Tier 1 … within 15 minute drive | OSRM public table API (free-flow drive time, 1 req/s). Res view counts office-T1 towns, Office view counts res-T1 towns; targets from the criterion row. Recompute composites FIRST so tiers are current. |

After any of these: run the canonical recompute (`_recomputeAllComposites` in market-research.js,
or `scripts/lodes_office_demand.py --recompute`, both chunked).

-- Property Financials redesign (2026-12-21)
-- Normalized monthly snapshots of the hand-built property files (stacking plan
-- from the latest investor report, ongoing-UW forecast, accounting Cash Flow
-- workbook). Each kind has a fixed JSON shape documented in
-- scripts/property_sync/README.md. The page shows the newest row per
-- (property_id, kind); older rows are history.

create table if not exists property_snapshots (
  id            uuid primary key default gen_random_uuid(),
  property_id   text not null,
  kind          text not null check (kind in ('stacking','forecast','cash')),
  as_of         date not null,
  period_label  text,
  source_file   text,
  source_modified timestamptz,
  data          jsonb not null,
  notes         text,
  synced_at     timestamptz not null default now(),
  synced_by     text default 'monthly-sync'
);
create unique index if not exists uq_property_snapshots on property_snapshots(property_id, kind, as_of);
create index if not exists idx_property_snapshots_latest on property_snapshots(property_id, kind, as_of desc);

-- One row per monthly run (and per property inside summary).
create table if not exists property_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  run_at      timestamptz not null default now(),
  target_month text,             -- 'YYYY-MM' = the month we expect to be closed
  pass        text,              -- 'first' (15th) | 'recheck' (20th) | 'manual'
  status      text,              -- ok | partial | failed
  summary     jsonb
);

alter table property_snapshots enable row level security;
alter table property_sync_runs enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename='property_snapshots' and policyname='open_all') then
    create policy open_all on property_snapshots for all using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='property_sync_runs' and policyname='open_all') then
    create policy open_all on property_sync_runs for all using (true) with check (true);
  end if;
end $$;

-- 1 & 25 Deforest Ave joins the Property Financials page.
insert into properties (id, property_name, city, state, square_footage, property_type)
values ('prop_deforest', '1 & 25 Deforest Ave', 'Summit', 'NJ', 287400, 'Office')
on conflict (id) do nothing;

-- Which file fed each budget year / actuals month (so reruns only reload when
-- the source changed, and the page can show "Actuals through Nov 2026 · from <file>").
create table if not exists property_sync_sources (
  property_id text not null, kind text not null, year int not null, month int not null default 0,
  source_file text, source_mtime timestamptz, loaded_at timestamptz default now(), rows int,
  primary key (property_id, kind, year, month));
alter table property_sync_sources enable row level security;
-- (open_all policy as above)

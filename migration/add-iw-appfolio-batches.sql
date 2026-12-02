-- Investor Waterfalls: AppFolio Investment Manager distribution batches (2026-12-02)
-- Source: AppFolio IM (app.appfolioim.com/1mprop) → Distributions → Distribution Batches → export CSV.
-- Columns in the export: Date, Effective Date, Investment, Period, Description, Source, Type, Amount.
-- One row per batch. A batch total = investor distributions + FM's fee (AMF) for that investment and period,
-- so it reconciles against the ledger's distribution + return_of_capital + capital_event + amf_paid rows.

alter table iw_vehicles add column if not exists appfolio_names text[] not null default '{}';

create table if not exists iw_appfolio_batches (
  id uuid primary key default gen_random_uuid(),
  batch_date date not null,
  effective_date date,
  investment text not null,          -- AppFolio investment name (mapped via iw_vehicles.appfolio_names)
  period date not null,              -- first of the month from "Nov 2026"
  description text not null default '',
  source_type text,                  -- e.g. Cash Flow
  dist_types text,                   -- e.g. "Fee, Upside" (multi-line cell in the export)
  amount numeric not null,
  ignored boolean not null default false,   -- not one of our tracked vehicles
  import_file text,
  imported_by text,
  imported_at timestamptz not null default now()
);
create unique index if not exists uq_iw_appfolio_batch
  on iw_appfolio_batches(batch_date, investment, description, amount);
create index if not exists idx_iw_appfolio_period on iw_appfolio_batches(period);

alter table iw_appfolio_batches enable row level security;
do $$ begin
  create policy iw_appfolio_batches_all on iw_appfolio_batches for all using (true) with check (true);
exception when duplicate_object then null; end $$;

-- AppFolio investment names for vehicles already in the module
update iw_vehicles set appfolio_names = array['61 South Paramus'] where slug = '61-s-paramus';
update iw_vehicles set appfolio_names = array['Paramus Plaza'] where slug = 'paramus-plaza';
update iw_vehicles set appfolio_names = array['FM Kemble JV LLC'] where slug = 'fm-kemble-jv';
update iw_vehicles set appfolio_names = array['FM Kemble JV I LLC'] where slug = 'fm-kemble-jv-i';
update iw_vehicles set appfolio_names = array['FM Kemble JV II LLC'] where slug = 'fm-kemble-jv-ii';
update iw_vehicles set appfolio_names = array['FM Kemble Crown JV LLC'] where slug = 'fm-kemble-crown';
update iw_vehicles set appfolio_names = array['FM Kemble JV LP'] where slug = 'fm-kemble-jv-lp';
update iw_vehicles set appfolio_names = array['River Centre - Red Bank, NJ'] where slug = 'red-bank-river-centre';

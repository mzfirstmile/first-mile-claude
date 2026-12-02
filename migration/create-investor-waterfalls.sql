-- Investor Waterfalls module (2026-12-02)
-- Tracks every vehicle First Mile pays investors from (equity JVs with pref/promote waterfalls,
-- preferred-equity funds, investor loans), the investors in each, and every payment / fee.
-- Sources: First Mile Monthly Distro Checklist.xlsx, FMC Loan Tracking.xlsx, FM Pref Fund II / IV
-- statements, Red Bank Investor Distros Statement, FM Capital Distros & AMF Schedule, operating agreements.

create table if not exists iw_vehicles (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  kind text not null check (kind in ('equity_jv','pref_equity','loan','fund_model')),
  status text not null default 'active' check (status in ('active','suspended','realized','prospective')),
  entity_name text,                 -- investor-facing entity (e.g. FM Paramus JV LLC)
  gp_entity text,                   -- FM entity collecting AMF / promote
  property_name text,
  property_id text,                 -- properties.id (Airtable rec id) when linked
  currency text not null default 'USD',
  closing_date date,
  end_date date,                    -- projected sale date / maturity
  equity numeric,                   -- total equity raised or loan principal (in currency)
  amf_pct numeric,                  -- asset management fee, annual % of equity
  amf_basis text,
  pref_tiers jsonb not null default '[]'::jsonb,  -- [{hurdle:0.06,gp:0},{hurdle:0.08,gp:0.25}]
  promote_thereafter numeric,       -- GP share after the last hurdle
  third_party_name text,            -- fee split partner (e.g. Ring Consulting)
  third_party_pct numeric,          -- share of AMF on the partner's raise
  third_party_raise numeric,
  third_party_monthly numeric,
  interest_rate numeric,            -- loans / pref funds
  day_count text,                   -- 'act/365' | 'act/360' | '30/360'
  payment_frequency text,           -- monthly | quarterly
  payment_day int,                  -- day of month cash moves
  investor_group text,
  source_account text,              -- paying bank account (name + last 4 only)
  agreement_ref text,               -- operating agreement / loan agreement file + sections
  agreement_terms jsonb not null default '{}'::jsonb,
  source_file text,
  notes text,
  sort int default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists iw_investors (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,        -- legal investing entity
  contact_name text,
  email text,
  country text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists iw_positions (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references iw_vehicles(id) on delete cascade,
  investor_id uuid not null references iw_investors(id) on delete restrict,
  commitment numeric not null,      -- in vehicle currency
  currency text not null default 'USD',
  usd_amount numeric,               -- USD received (FX vehicles)
  fx_rate numeric,
  ownership_pct numeric,            -- 0-100
  rate numeric,                     -- investor-specific coupon (pref funds / loans)
  wire_date date,
  exit_date date,
  status text not null default 'active' check (status in ('active','exited','replaced')),
  notes text,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_iw_positions on iw_positions(vehicle_id, investor_id, coalesce(wire_date,'1900-01-01'::date));

-- One row per cash movement or fee. Amounts are POSITIVE; the entry_type gives the direction.
create table if not exists iw_ledger (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references iw_vehicles(id) on delete cascade,
  investor_id uuid references iw_investors(id) on delete set null,   -- null = vehicle level
  period date not null,             -- month / quarter the payment is for
  paid_date date,
  entry_type text not null check (entry_type in (
    'contribution','return_of_capital','distribution','amf_paid','third_party_paid',
    'interest_paid','principal_paydown','capital_event')),
  amount numeric not null,
  currency text not null default 'USD',
  fx_rate numeric,                  -- JPY per USD when currency <> USD
  usd_amount numeric,
  status text not null default 'actual' check (status in ('actual','scheduled')),
  source text,                      -- import file / 'manual'
  note text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists idx_iw_ledger_vehicle on iw_ledger(vehicle_id, period);
create index if not exists idx_iw_ledger_investor on iw_ledger(investor_id) where investor_id is not null;
create index if not exists idx_iw_positions_vehicle on iw_positions(vehicle_id);

-- RLS: same open anon policy as the other dashboard tables (the app authenticates via MSAL, not Supabase auth).
alter table iw_vehicles enable row level security;
alter table iw_investors enable row level security;
alter table iw_positions enable row level security;
alter table iw_ledger enable row level security;
do $$ begin
  create policy iw_vehicles_all on iw_vehicles for all using (true) with check (true);
  create policy iw_investors_all on iw_investors for all using (true) with check (true);
  create policy iw_positions_all on iw_positions for all using (true) with check (true);
  create policy iw_ledger_all on iw_ledger for all using (true) with check (true);
exception when duplicate_object then null; end $$;

-- Module access: Executive + Accounting teams only (admins always). Default OFF for everyone else.
alter table app_users add column if not exists access_investor_waterfalls boolean not null default false;
alter table app_team_permissions add column if not exists access_investor_waterfalls boolean not null default false;
update app_team_permissions set access_investor_waterfalls = (team in ('Executive','Accounting')) where team is not null;
update app_users set access_investor_waterfalls = true
 where coalesce(is_admin,false) = false
   and exists (select 1 from unnest(string_to_array(coalesce(team,''), ',')) t where trim(t) in ('Executive','Accounting'));

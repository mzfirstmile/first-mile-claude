-- Deal Tracking & Pipeline (2026-12-10): shortlist a deal into the pipeline and move it through stages.
-- pipeline_stage NULL = not in the pipeline.
alter table deal_tracking add column if not exists pipeline_stage text;
alter table deal_tracking add column if not exists pipeline_added_at timestamptz;
alter table deal_tracking add column if not exists pipeline_added_by text;
alter table deal_tracking add column if not exists pipeline_owner text;
alter table deal_tracking add column if not exists pipeline_next_step text;
alter table deal_tracking add column if not exists pipeline_updated_at timestamptz;
alter table deal_tracking drop constraint if exists deal_tracking_pipeline_stage_check;
alter table deal_tracking add constraint deal_tracking_pipeline_stage_check
  check (pipeline_stage is null or pipeline_stage in ('shortlist','underwriting','loi','diligence','closing','closed','dead'));
create index if not exists idx_deal_tracking_pipeline on deal_tracking (pipeline_stage) where pipeline_stage is not null;

-- Backs the generate_sales_report Workflow (step 13, src/reports.ts).
-- One row per Workflow instance, keyed by its own run_id (the
-- Workflow's instanceId, a stable id Cloudflare assigns on create) -
-- this is what lets get_report_status/approve_report check a run
-- actually belongs to the caller's company before trusting it, the
-- same principle as step 12's imports table applied to a Workflow
-- run instead of a queue message.
create table sales_reports (
  org_id text not null,
  run_id text not null,
  requested_by text not null,
  report_year integer not null,
  summary jsonb,
  approved boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (org_id, run_id)
);

alter table sales_reports enable row level security;
alter table sales_reports force row level security;
create policy tenant_isolation on sales_reports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

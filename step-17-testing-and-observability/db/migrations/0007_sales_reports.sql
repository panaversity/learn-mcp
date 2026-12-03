-- Step 13: durable year-end reports, as data
--
-- One row per Workflow run. The Workflow instance keeps the step results; this
-- table keeps what the tools must answer with even after an instance is
-- cleaned up: the current status, the finished report, who approved it and why
-- it stopped.
--
-- The status column is the run's lifecycle:
--
--   queued → running → awaiting_approval → published
--                                      ↘ refused (authority was lost)
--                                      ↘ expired (no approval in time)
--   any step failure                   → failed
--
-- `report_id` is the Workflow instance id the tool generated. It is opaque to
-- the model, and the status and approval tools only ever look it up inside the
-- caller's company.
--
-- Row-level security is forced exactly as in steps 6 and 12: the company comes
-- from the transaction setting the tenant helper writes from the verified
-- token, so a Workflow step and a tool call see the same boundary.

create table if not exists public.reports (
  org_id text not null,
  report_id text not null,
  -- Who started the run. The publish step re-checks that this user is still a
  -- member before the report becomes visible.
  created_by text not null,
  report_year integer not null check (report_year between 2000 and 2100),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- The Workflow step currently running, in words a person can follow.
  current_step text,
  -- The finished report: totals, months, top products and customers.
  summary jsonb,
  -- The admin whose approval published it (or was refused at publish time).
  approver_id text,
  -- Why the run stopped, in words a person can act on.
  refusal_reason text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (org_id, report_id)
);

-- "My latest report" and the company's report list both sort by time.
create index if not exists reports_by_user_created
  on public.reports (org_id, created_by, created_at desc);

alter table public.reports enable row level security;
alter table public.reports force row level security;
drop policy if exists tenant_isolation on public.reports;
create policy tenant_isolation on public.reports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update, delete on public.reports to public;

-- TRUNCATE is not policed by row-level security, so take it away, as in step 6.
revoke truncate on public.reports from public;

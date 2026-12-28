-- 0014: sales reports, built in the background by a Cloudflare Workflow (step 13).
--
-- start_sales_report records a report here, then starts a SalesReportWorkflow
-- run whose instance id is the report_id. The Workflow reads the period's
-- orders page by page, adds them up, saves the result here and waits for an
-- admin to approve it before publishing it.
--
-- This table, not the Workflow, is the source of truth for a report:
--   * Cloudflare keeps a finished run's details for a few days only (3 on the
--     Free plan); a report must outlive that.
--   * Reading status here goes through row-level security, so another
--     company's report is simply not found.
--
-- A Workflow step can run more than once (a retry, or a replay after a
-- restart), so every write the Workflow makes here is conditional on the
-- report's current status. A repeated write matches no row and changes nothing.

create table reports (
  org_id         text        not null check (org_id <> ''),
  report_id      uuid        not null,
  -- The user who started it (an id from the auth database). The report is
  -- theirs: a member sees only their own reports, an admin all of the company's.
  started_by     text        not null check (started_by <> ''),
  -- The request that started it, to follow the run through the logs.
  request_id     text        not null,
  period_from    date        not null,
  period_to      date        not null,
  --   running:           the Workflow is reading and adding up orders
  --   awaiting_approval: the result is saved and waits for an admin
  --   published:         approved and published to the company
  --   refused:           stopped because someone lost the right to go on
  --   expired:           nobody approved it in time
  --   failed:            a step kept failing after all its retries
  status         text        not null default 'running'
                 check (status in ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- Where the run is, for get_report_status: queued, checking, reading,
  -- computing, saving, awaiting_approval, publishing or done.
  stage          text        not null default 'queued'
                 check (stage in ('queued', 'checking', 'reading', 'computing', 'saving', 'awaiting_approval', 'publishing', 'done')),
  pages_read     integer     not null default 0 check (pages_read between 0 and 200),
  -- The finished report (totals by month, top products and customers). Small:
  -- a year of months plus two top-20 lists.
  result         jsonb,
  status_reason  text        check (length(status_reason) <= 500),
  approved_by    text,
  approved_at    timestamptz,
  published_at   timestamptz,
  created_at     timestamptz not null default now(),
  finished_at    timestamptz,
  primary key (org_id, report_id),
  -- At most a year (it ends before the same date a year later), never backwards.
  check (period_to >= period_from and period_to < period_from + interval '1 year'),
  -- A report waiting for approval or published always has its result.
  check (status not in ('awaiting_approval', 'published') or result is not null),
  check ((status = 'published') = (published_at is not null))
);

-- "My recent reports", newest first.
create index reports_started_by_idx on reports (org_id, started_by, created_at desc);

-- One report being computed per user at a time, enforced by the database
-- itself, so two quick calls to start_sales_report can't both start one.
create unique index reports_one_running_per_user on reports (org_id, started_by) where status = 'running';

-- The same forced row-level security as every business table (0006).
alter table reports enable row level security;
alter table reports force  row level security;
create policy tenant_isolation on reports for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The connector may record reports and move them along. A report is never
-- deleted by the server: it is the company's record. No TRUNCATE for anyone.
grant select, insert, update on reports to stockroom_app;
revoke truncate on reports from current_user;

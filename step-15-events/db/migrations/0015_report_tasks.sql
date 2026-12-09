-- 0015: sales reports as MCP tasks (step 14).
--
-- generate_sales_report runs a report as an MCP task (the Tasks extension).
-- This adds what a task needs from the reports table:
--
--   * cancelled: a new status, for a report stopped with tasks/cancel, or one
--     the user declined to confirm, or whose user was removed while it waited.
--   * awaiting_confirmation: a new stage. A report covering more than a year
--     of orders waits for the user to confirm its size first (the task is
--     "input_required"); input_request holds the open question.
--   * Longer periods: up to 24 months (before, at most a year). Anything over
--     12 months needs that confirmation.
--   * pages_total and orders_total: how big the report is, counted before it
--     starts reading, so progress can say "page 3 of 7".
--   * updated_at: when the report last changed, for a task's lastUpdatedAt.
--
-- The constraint names are the ones Postgres gave the inline checks in 0014.

alter table reports drop constraint reports_check;
alter table reports add constraint reports_period_check
  check (period_to >= period_from and period_to < period_from + interval '2 years');

alter table reports drop constraint reports_status_check;
alter table reports add constraint reports_status_check
  check (status in ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

alter table reports drop constraint reports_stage_check;
alter table reports add constraint reports_stage_check
  check (stage in ('queued', 'checking', 'awaiting_confirmation', 'reading', 'computing', 'saving', 'awaiting_approval', 'publishing', 'done'));

alter table reports
  add column pages_total   integer check (pages_total >= 0),
  add column orders_total  integer check (orders_total >= 0),
  -- The question the report waits on, while stage = 'awaiting_confirmation':
  -- {"key": ..., "months": ..., "orders": ..., "pages": ...}. Null otherwise.
  add column input_request jsonb,
  add column updated_at    timestamptz not null default now();

-- An open question only while waiting for one.
alter table reports add constraint reports_input_request_check
  check ((stage = 'awaiting_confirmation') = (input_request is not null));

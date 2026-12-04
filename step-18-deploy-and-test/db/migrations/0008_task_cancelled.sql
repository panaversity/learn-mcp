-- Step 14: allow a report to be cancelled, so a task can be cancelled.
alter table public.reports
  drop constraint if exists reports_status_check;
alter table public.reports
  add constraint reports_status_check
  check (status in ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

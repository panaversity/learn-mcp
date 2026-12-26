-- A report can cover a period (not only one year), can pause for the user's
-- confirmation, can be cancelled from its task, and records its progress so
-- tasks/get and get_report_status can show it. Additive: step 13's code keeps
-- working against the same table.
ALTER TABLE public.sales_reports
  ADD COLUMN IF NOT EXISTS period_start text,
  ADD COLUMN IF NOT EXISTS period_end text,
  ADD COLUMN IF NOT EXISTS pages_read integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS orders_read integer NOT NULL DEFAULT 0;

ALTER TABLE public.sales_reports
  ADD CONSTRAINT sales_reports_period_order_check
  CHECK (period_start IS NULL OR period_end IS NULL OR period_start <= period_end);

ALTER TABLE public.sales_reports DROP CONSTRAINT IF EXISTS sales_reports_status_check;
ALTER TABLE public.sales_reports ADD CONSTRAINT sales_reports_status_check
  CHECK (status IN (
    'running',
    'awaiting_confirmation',
    'awaiting_approval',
    'published',
    'refused',
    'expired',
    'cancelled'
  ));

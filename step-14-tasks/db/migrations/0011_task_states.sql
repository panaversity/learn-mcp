-- Step 14: MCP Tasks lifecycle states. `reports.status` is the durable task state; add 'cancelled'.
-- Task states: queued/working -> (input_required) -> completed/published|refused (completed) | failed | cancelled.
-- 'input_required' is tracked in `current_step` (the only pause is confirm-large-report); it does not change `status`.
-- Terminal task states never change. Idempotent. NOT applied here (no remote migration in this step).

ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE public.reports
    ADD CONSTRAINT reports_status_check
    CHECK (status IN ('queued', 'draft', 'published', 'refused', 'failed', 'cancelled'));

-- cancellation marker kept separate from business status
COMMENT ON COLUMN public.reports.status IS 'task+business state: queued|draft|published|refused|failed|cancelled';
COMMENT ON COLUMN public.reports.current_step IS 'last durable step; ''input_required'' => task input_required (confirm-large-report); ''cancelled'' => cancelled';

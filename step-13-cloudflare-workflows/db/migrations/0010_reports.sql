-- Step 13: durable sales-report runs. One row per Workflow instance, owned by the company (org_id) and the user
-- who started it (user_id = "owned by the user"). Every business row carries org_id; row-level security FORCED;
-- USING + WITH CHECK on current_setting('app.tenant_id', true); connector role read/write only; no TRUNCATE.
--
-- Written by the MCP tools (start_sales_report) and by the generate_sales_report Workflow steps; updates are
-- idempotent (UPSERT keyed by (org_id, report_id); progress writes are harmless re-runs) because Workflows may
-- retry any step and replay after a crash.

CREATE TABLE IF NOT EXISTS public.reports (
    org_id              text NOT NULL,
    report_id           text NOT NULL,                 -- == Cloudflare Workflow instance id; stable idempotency key
    user_id             text NOT NULL,                 -- run's starter (owner); membership re-checked at run time
    workflow_instance_id text NOT NULL,
    status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'draft', 'published', 'refused', 'failed')),
    current_step        text,                          -- last durable step name, for get_report_status
    period_start        date NOT NULL,
    period_end          date NOT NULL,
    order_count         integer NOT NULL DEFAULT 0,
    line_count          integer NOT NULL DEFAULT 0,
    total_quantity      integer NOT NULL DEFAULT 0,
    total_revenue_cents bigint  NOT NULL DEFAULT 0,
    currency            text NOT NULL DEFAULT 'USD',
    totals_month        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- totals by month
    totals_product      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- totals by product
    totals_customer     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- totals by customer
    summary             jsonb NOT NULL DEFAULT '{}'::jsonb,   -- short bounded summary (what get_report_status returns)
    refused_reason      text,                          -- clear reason when status = 'refused'
    approved_by         text,                          -- admin user id who approved (re-checked in DB at publish)
    published_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, report_id)
);

CREATE INDEX IF NOT EXISTS reports_org_user ON public.reports (org_id, user_id);
CREATE INDEX IF NOT EXISTS reports_org_status ON public.reports (org_id, status);

-- least privilege: connector read/write only; no DDL; no TRUNCATE.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reports TO stockroom_connector;
REVOKE TRUNCATE ON public.reports FROM PUBLIC;
REVOKE TRUNCATE ON public.reports FROM stockroom_connector;
REVOKE TRUNCATE ON public.reports FROM CURRENT_USER;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_owner') THEN
        EXECUTE 'REVOKE TRUNCATE ON public.reports FROM stockroom_owner';
    END IF;
END
$$;

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS public_reports_tenant_isolation ON public.reports;
CREATE POLICY public_reports_tenant_isolation ON public.reports
    FOR ALL
    USING (org_id = current_setting('app.tenant_id', true))
    WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Audit trail for tool calls: who, which company, which tool, when and the
-- outcome. It never stores arguments, result text, secrets or personal data.
CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  called_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.audit_log;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.audit_log FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
--> statement-breakpoint
-- RLS does not apply to TRUNCATE, so revoke it from every role (Lesson 19.10).
REVOKE TRUNCATE ON TABLE public.audit_log FROM PUBLIC, stockroom_connector, CURRENT_USER;
--> statement-breakpoint
-- The server only appends; it can never read or rewrite another company's trail.
GRANT INSERT ON public.audit_log TO stockroom_connector;
--> statement-breakpoint
REVOKE ALL ON TABLE public.audit_log FROM PUBLIC;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_log_org_called_idx ON public.audit_log (org_id, called_at DESC);

-- add_policy_document replaces a company's passages (delete, then insert).
-- Forced RLS on policy_passages confines both to app.tenant_id, so the
-- connector needs DELETE as well as its existing SELECT and INSERT.
GRANT DELETE ON public.policy_passages TO stockroom_connector;

-- Let the server read its own company's audit trail (forced RLS still confines
-- every read to app.tenant_id). The connector keeps no UPDATE or DELETE.
GRANT SELECT ON public.audit_log TO stockroom_connector;

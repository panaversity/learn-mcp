-- Event outbox (the transactional outbox pattern). A business change and the
-- event it causes are written in the same transaction, so a rolled-back order
-- never announces anything and a committed one never loses its event. A Queue
-- publishes rows afterwards (sent_at records the ones already handed over).
-- Same tenant isolation as the other business tables: forced RLS and one
-- policy keyed on app.tenant_id.
CREATE TABLE public.event_outbox (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  event_id text NOT NULL CHECK (length(trim(event_id)) > 0),
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload jsonb NOT NULL,
  -- Who caused the event and which request did it, the step 7 tenant envelope.
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  request_id text NOT NULL CHECK (length(trim(request_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- The event ID is the idempotency key: a retried write cannot add a second row.
  PRIMARY KEY (org_id, event_id)
);

CREATE INDEX event_outbox_org_created_idx
  ON public.event_outbox (org_id, created_at DESC);

-- Finds rows a failed queue send left behind, without scanning sent history.
CREATE INDEX event_outbox_unsent_idx
  ON public.event_outbox (org_id, created_at)
  WHERE sent_at IS NULL;

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.event_outbox;
CREATE POLICY tenant_isolation ON public.event_outbox
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.event_outbox FROM PUBLIC, stockroom_connector;
-- No DELETE: the outbox doubles as the event log the fallback tool reads.
GRANT SELECT, INSERT, UPDATE ON TABLE public.event_outbox TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.event_outbox FROM PUBLIC, stockroom_connector;

-- The monthly target for sales.threshold_reached. Kept apart from
-- sales_threshold (a per-order "large order" amount) so neither meaning changes
-- for the existing settings tools; 10000 matches their default.
ALTER TABLE public.company_settings
  ADD COLUMN event_sales_threshold numeric(14,2) NOT NULL DEFAULT 10000
  CHECK (event_sales_threshold >= 0);

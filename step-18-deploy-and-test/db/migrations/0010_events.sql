-- Step 15: MCP Events. Transactional outbox + durable event log + webhook subscription registry.
-- org_id in every key; row-level security FORCED; connector read/write (no TRUNCATE, no schema change, NOBYPASSRLS).
-- Runs as OWNER. FORCE RLS means owner-side seeds must set_config('app.tenant_id', <org>, true).
-- Applied to EVERY tenant database (shared + each dedicated enterprise DB) -- see `npm run db:migrate:all`.

-- Transactional outbox: an event row is written in the SAME transaction as the change that caused it.
-- A row is never written if the order rolls back; once committed it is never lost. A separate drain step
-- (`drainOutbox`) publishes unpublished rows to the Queue (at-least-once), marks `published_at`, and a
-- re-drain is safe because consumers are idempotent. `attempts`/`last_error` are for operators, no row data in logs.
CREATE TABLE IF NOT EXISTS events_outbox (
    event_id     text NOT NULL,
    org_id       text NOT NULL,
    name         text NOT NULL CHECK (name IN ('order.created','sales.threshold_reached')),
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    data         jsonb NOT NULL,
    envelope     jsonb NOT NULL,                 -- { orgId, userId, requestId } tenant envelope (step 7)
    seq          bigserial NOT NULL,             -- insertion order (drain order; also stable ordering)
    published_at timestamptz,                    -- NULL => still to publish through the Queue
    attempts     integer NOT NULL DEFAULT 0,
    last_error   text,
    PRIMARY KEY (org_id, event_id)
);
CREATE INDEX IF NOT EXISTS events_outbox_unpublished ON events_outbox (seq) WHERE published_at IS NULL;

-- Durable event log: what `events/poll`, `events/stream`, webhook fan-out, and `list_recent_events` read.
-- `seq` (per-org monotonic via bigserial) is the opaque replay cursor. `event_id` is the dedup key.
CREATE TABLE IF NOT EXISTS events (
    event_id    text NOT NULL,
    org_id      text NOT NULL,
    name        text NOT NULL CHECK (name IN ('order.created','sales.threshold_reached')),
    occurred_at timestamptz NOT NULL,
    data        jsonb NOT NULL,
    envelope    jsonb NOT NULL,
    seq         bigserial NOT NULL,
    delivered_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, event_id)
);
CREATE INDEX IF NOT EXISTS events_org_name_seq ON events (org_id, name, seq);
CREATE INDEX IF NOT EXISTS events_org_seq ON events (org_id, seq);

-- Webhook subscription registry (MCP `events/subscribe`). Authoritative per-user copy also lives in the
-- `UserState` Durable Object (step 11); THIS table is the rebuildable company-wide index used for fan-out,
-- because Durable Objects cannot be enumerated. org-scoped RLS. Principal = (org_id, user_id).
CREATE TABLE IF NOT EXISTS event_subscriptions (
    id            text NOT NULL,                 -- server-derived deterministic id over (principal,url,name,arguments)
    org_id        text NOT NULL,
    user_id       text NOT NULL,
    name          text NOT NULL CHECK (name IN ('order.created','sales.threshold_reached')),
    arguments     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- canonical JSON; compared by equality
    callback_url  text NOT NULL,                 -- https only; SSRF-checked at subscribe AND delivery time
    secret        text NOT NULL,                 -- Standard Webhooks `whsec_` + base64(24..64 bytes); never logged
    cursor        text,                          -- last persisted watermark (client-owned; not used to drive delivery here)
    active        boolean NOT NULL DEFAULT true, -- false after sustained delivery failure; refresh reactivates
    refresh_before timestamptz,                  -- TTL grant; expired rows are ignored + reclaimed
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, id)
);
CREATE INDEX IF NOT EXISTS event_subscriptions_fanout ON event_subscriptions (org_id, name) WHERE active;

GRANT SELECT, INSERT, UPDATE, DELETE ON events_outbox, events, event_subscriptions TO stockroom_connector;
-- bigserial columns get their own sequences; the connector needs USAGE to insert rows.
GRANT USAGE, SELECT ON SEQUENCE events_outbox_seq_seq, events_seq_seq TO stockroom_connector;
REVOKE TRUNCATE ON events_outbox, events, event_subscriptions FROM PUBLIC;
REVOKE TRUNCATE ON events_outbox, events, event_subscriptions FROM stockroom_connector;
REVOKE TRUNCATE ON events_outbox, events, event_subscriptions FROM CURRENT_USER;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.events_outbox','public.events','public.event_subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t,'.','_')||'_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', replace(t,'.','_')||'_tenant_isolation', t);
  END LOOP;
END $$;

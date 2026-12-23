-- 0016: business events and their outbox (step 15).
--
-- ADDITIVE ONLY: steps 04 to 14 run on the same Production branch, so this
-- migration adds tables, a column and a function, and changes nothing they use.
--
-- The transactional outbox. An event is written to `events` in the SAME
-- transaction as the change that caused it (an order and its lines). So:
--   * a rolled-back order never leaves an event behind, and
--   * a committed order always has its event, even if the Worker dies right
--     after COMMIT, before the event reaches the queue. The sweep (a cron in
--     the Worker) finds rows with published_at still null and queues them again.
-- Clients that poll (events/poll, list_recent_events) read this table directly.

create table events (
  org_id        text        not null check (org_id <> ''),
  -- The poll cursor. Per company, events are only written while holding that
  -- company's order lock (create_order's pg_advisory_xact_lock), so a
  -- company's events commit in seq order and a poller never skips one.
  seq           bigint      generated always as identity,
  -- The event's ID on the wire. Made once here and never changed, so a client
  -- that receives the same event twice (a retry) can ignore the copy.
  event_id      uuid        not null default gen_random_uuid(),
  name          text        not null check (name in ('order.created', 'sales.threshold_reached')),
  -- The payload, already checked against the event's schema (src/events/definitions.ts).
  data          jsonb       not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 4096),
  occurred_at   timestamptz not null default now(),
  -- Who caused it and in which request: the tenant envelope, for the audit trail
  -- and the logs. Never sent to clients.
  user_id       text        not null check (user_id <> ''),
  request_id    text        not null,
  -- Set by the queue consumer once every webhook subscriber was handled.
  -- Null means "not yet": the sweep re-queues it.
  published_at  timestamptz,
  -- The company first in every key, like every business table (0006).
  primary key (org_id, seq),
  unique (org_id, event_id)
);
-- What the sweep looks for: a company's events not yet published.
create index events_unpublished on events (org_id, seq) where published_at is null;

-- sales.threshold_reached is sent ONCE per company, month and target. The
-- primary key is that rule: the order that crosses the target inserts a row
-- here (on conflict do nothing) in its own transaction, and only if the insert
-- happened does it write the event. Two orders crossing at the same moment
-- can't both send one.
create table threshold_events (
  org_id     text          not null,
  month      text          not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  threshold  numeric(12,2) not null check (threshold > 0),
  event_id   uuid          not null,
  primary key (org_id, month, threshold),
  foreign key (org_id, event_id) references events (org_id, event_id)
);

-- The monthly sales target for sales.threshold_reached. Null (the default)
-- means no target, so no event. A new column rather than reusing
-- sales_threshold, which already means "an order this big is a large sale".
alter table company_settings
  add column monthly_sales_target numeric(12,2) check (monthly_sales_target > 0 and monthly_sales_target <= 100000000);

-- The same forced row-level security as every business table (0006).
alter table events enable row level security;
alter table events force  row level security;
create policy tenant_isolation on events for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table threshold_events enable row level security;
alter table threshold_events force  row level security;
create policy tenant_isolation on threshold_events for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The connector writes events and marks them published, and nothing else:
-- an event is history, so no DELETE, and only published_at may change.
grant select, insert on events to stockroom_app;
grant update (published_at) on events to stockroom_app;
grant select, insert on threshold_events to stockroom_app;
revoke truncate on events, threshold_events from current_user;

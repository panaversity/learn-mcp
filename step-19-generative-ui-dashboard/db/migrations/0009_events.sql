-- Step 15: events, as data.
--
-- One table, because an event is one notice: which company, what happened,
-- when, and a small payload of ids and numbers. The event id is the
-- idempotency key: the same event delivered twice (queue retry, or a client
-- that receives it twice) finds its row already there and does nothing.
--
-- Row-level security as in step 6: forced, company from the transaction
-- setting, so one company never reads another's events.

create table if not exists public.events (
  org_id text not null,
  event_id text not null,
  name text not null
    check (name in ('order.created', 'sales.threshold_reached')),
  payload jsonb not null default '{}'::jsonb,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (event_id)
);

create index if not exists events_by_company_created
  on public.events (org_id, created_at desc);

alter table public.events enable row level security;
alter table public.events force row level security;
drop policy if exists tenant_isolation on public.events;
create policy tenant_isolation on public.events
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update, delete on public.events to public;
revoke truncate on public.events from public;

-- Bulk CSV order imports (step 12). One row per import job, so
-- `get_import_status` can report progress without re-reading the
-- queue - the queue itself holds no durable history once a message is
-- acked. import_id is scoped per company like every other id in this
-- course (bigint identity under (org_id, import_id)), not a bare
-- serial, so one company's import numbering never collides with
-- another's.
create table imports (
  org_id text not null,
  import_id bigint generated always as identity,
  user_id text not null,
  total_rows integer not null,
  created_at timestamptz not null default now(),
  primary key (org_id, import_id)
);

alter table imports enable row level security;
alter table imports force row level security;
create policy tenant_isolation on imports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- One row per CSV row the import has finished with, written only by
-- the queue consumer (src/imports.ts's recordRowResult), never by the
-- producer tool. The primary key is what makes retries safe:
-- Cloudflare Queues delivers at least once, so the same
-- (org_id, import_id, row_number) can be processed more than once if a
-- message is redelivered. `insert ... on conflict do nothing` means a
-- redelivered row that already has a result here is a no-op - not a
-- second order.
create table import_row_results (
  org_id text not null,
  import_id bigint not null,
  row_number integer not null,
  status text not null check (status in ('done', 'failed')),
  order_id bigint,
  error text,
  created_at timestamptz not null default now(),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references imports (org_id, import_id)
);

alter table import_row_results enable row level security;
alter table import_row_results force row level security;
create policy tenant_isolation on import_row_results
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

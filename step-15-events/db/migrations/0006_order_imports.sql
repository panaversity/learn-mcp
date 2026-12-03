-- Step 12: bulk order imports, as data
--
-- Two tables, because the work has two levels:
--
--   public.imports      one row per tool call: who started it, how many rows,
--                       how many messages, how far it got and why it stopped.
--   public.import_rows  one row per CSV line: claimed before it is written,
--                       then marked done (with the order it created) or failed
--                       (with the reason a person can act on).
--
-- The primary key of import_rows is (org_id, import_id, row_no). That key is the
-- idempotency rule: the consumer claims a row with `on conflict do nothing`, so
-- a message delivered twice finds its rows already there and writes no second
-- order. Queues deliver at least once; this table is how a retry stays harmless.
--
-- Both tables carry row-level security exactly as in step 6: forced, so even the
-- table owner is filtered, with the company coming from the transaction setting
-- the tenant helper writes from the verified token.

create table if not exists public.imports (
  org_id text not null,
  import_id text not null,
  -- The user who started it. The consumer re-checks this membership at run time.
  created_by text not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'finished', 'refused')),
  total_rows integer not null check (total_rows > 0),
  batch_count integer not null check (batch_count > 0),
  done_rows integer not null default 0 check (done_rows >= 0),
  failed_rows integer not null default 0 check (failed_rows >= 0),
  -- Set when the consumer stops: removed from the company, or a role that may
  -- not import. Kept in words the user can read.
  refusal_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (org_id, import_id)
);

-- "My latest import" is the status question a chat asks most.
create index if not exists imports_by_user_created
  on public.imports (org_id, created_by, created_at desc);

create table if not exists public.import_rows (
  org_id text not null,
  import_id text not null,
  row_no integer not null check (row_no > 0),
  status text not null check (status in ('running', 'done', 'failed')),
  -- The order this row created, when it succeeded: the link from spreadsheet
  -- line to business record.
  order_id text,
  -- Why it failed, in words a person can fix ("No customer with id ...").
  reason text,
  updated_at timestamptz not null default now(),
  primary key (org_id, import_id, row_no),
  foreign key (org_id, import_id)
    references public.imports (org_id, import_id) on delete cascade
);

alter table public.imports enable row level security;
alter table public.imports force row level security;
drop policy if exists tenant_isolation on public.imports;
create policy tenant_isolation on public.imports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.import_rows enable row level security;
alter table public.import_rows force row level security;
drop policy if exists tenant_isolation on public.import_rows;
create policy tenant_isolation on public.import_rows
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update, delete on public.imports to public;
grant select, insert, update, delete on public.import_rows to public;

-- TRUNCATE is not policed by row-level security, so take it away, as in step 6.
revoke truncate on public.imports from public;
revoke truncate on public.import_rows from public;

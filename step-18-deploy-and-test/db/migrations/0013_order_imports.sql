-- 0013: bulk order imports through a queue (step 12).
--
-- bulk_import_orders records an import here, then puts its rows on a queue in
-- messages of up to 50 rows. The Worker's queue consumer writes each message's
-- orders and records what happened to every row. get_import_status reads it back.
--
-- A queue delivers each message AT LEAST once, so a message can arrive twice.
-- Two keys make a repeat harmless:
--   * import_rows: one row per CSV row, keyed by (company, import, row number).
--     A row already recorded is skipped, so it is never imported twice.
--   * orders: (company, import, order_ref) is unique, so even if a check were
--     missed, the database itself refuses a second copy of the same order.

create table imports (
  org_id         text        not null check (org_id <> ''),
  import_id      uuid        not null,
  -- The user who started it (an id from the auth database). The consumer
  -- re-checks this user's membership and role before every message.
  started_by     text        not null check (started_by <> ''),
  -- The request that started it, to follow the import through the logs.
  request_id     text        not null,
  file_name      text        check (length(file_name) <= 100),
  rows_total     integer     not null check (rows_total between 1 and 1000),
  --   running:  rows are being imported
  --   finished: every row is recorded as imported or failed
  --   refused:  stopped before the end, because the user who started it may no
  --             longer import (removed from the company, or no longer an admin)
  --   failed:   stopped because the server couldn't queue all its rows
  status         text        not null default 'running' check (status in ('running', 'finished', 'refused', 'failed')),
  status_reason  text        check (length(status_reason) <= 500),
  created_at     timestamptz not null default now(),
  finished_at    timestamptz,
  primary key (org_id, import_id)
);

create table import_rows (
  org_id         text        not null,
  import_id      uuid        not null,
  -- The row's number in the CSV, counting the first data row (after the header) as 1.
  row_number     integer     not null check (row_number between 1 and 1000),
  status         text        not null check (status in ('imported', 'failed')),
  -- The order the row became part of, when imported.
  order_number   text,
  -- Why it failed, in words the user can act on.
  reason         text        check (length(reason) <= 300),
  processed_at   timestamptz not null default now(),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references imports (org_id, import_id) on delete cascade,
  check ((status = 'imported') = (order_number is not null))
);

-- Where an order came from, when an import created it. Null for every other order.
alter table orders add column import_id uuid, add column import_ref text;
alter table orders add constraint orders_import_ref_check check ((import_id is null) = (import_ref is null));
create unique index orders_org_id_import_key on orders (org_id, import_id, import_ref) where import_id is not null;

-- The same forced row-level security as every business table (0006).
alter table imports enable row level security;
alter table imports force  row level security;
create policy tenant_isolation on imports for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table import_rows enable row level security;
alter table import_rows force  row level security;
create policy tenant_isolation on import_rows for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The connector may record imports and update their status, and record rows.
-- A recorded row is never changed or deleted: it is the import's history.
-- No DELETE on either table and, as in 0006, no TRUNCATE for anyone.
grant select, insert, update on imports to stockroom_app;
grant select, insert on import_rows to stockroom_app;
revoke truncate on imports, import_rows from current_user;

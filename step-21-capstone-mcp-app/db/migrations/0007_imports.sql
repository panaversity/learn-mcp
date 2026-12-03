-- A bulk stock-count import's own progress tracking - the producer
-- (bulk_import_stock_count) inserts the imports row before anything
-- reaches the queue, and the consumer (queue(), src/index.ts) records
-- one result row per CSV row, same mechanism as the sales server's
-- own order imports (step 12).
create table imports (
  org_id text not null,
  import_id uuid not null default gen_random_uuid(),
  user_id text not null,
  total_rows integer not null,
  created_at timestamptz not null default now(),
  primary key (org_id, import_id)
);

create table import_row_results (
  org_id text not null,
  import_id uuid not null,
  row_number integer not null,
  status text not null check (status in ('done', 'failed')),
  movement_id text,
  error text,
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references imports (org_id, import_id)
);

alter table imports enable row level security;
alter table imports force row level security;
create policy tenant_isolation on imports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table import_row_results enable row level security;
alter table import_row_results force row level security;
create policy tenant_isolation on import_row_results
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

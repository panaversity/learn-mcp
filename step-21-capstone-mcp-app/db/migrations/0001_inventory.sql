-- Step 21: Stockroom Inventory.
--
-- The capstone's business database, in Neon Postgres. Five tables hold the
-- stockroom, and every one of them carries `org_id`: the company it belongs to.
--
-- The schema is in third normal form:
--   suppliers            one row per supplier, its terms and lead time
--   products             one row per product, its catalogue facts and reorder rule
--   stock_movements      the ledger; stock on hand is the sum of its rows
--   purchase_orders      one row per order to a supplier, with its status
--   purchase_order_lines one row per product on that order, with the cost at the
--                        time of order (a copy on purpose: a later price change
--                        must not rewrite history)
--
-- Stock is never a column that gets incremented. It is derived from the ledger,
-- so "why are there 3 left?" always has an answer: the movements themselves.
--
-- Every table has row-level security ENABLED and FORCED, with one policy that
-- compares org_id to the company set for the transaction by `forTenant`
-- (src/db.ts). FORCE means even the table owner is subject to it. With no
-- company set, current_setting(..., true) is null, the comparison is null, and
-- the query sees nothing: it fails closed.

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  name text not null,
  email text not null default '',
  lead_time_days integer not null default 3 check (lead_time_days between 0 and 365),
  terms text not null default '',
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  sku text not null,
  name text not null,
  category text not null default 'general',
  unit text not null default 'each',
  -- numeric, not float: money must add up to the cent.
  cost numeric(10, 2) not null default 0 check (cost >= 0),
  price numeric(10, 2) not null default 0 check (price >= 0),
  -- The reorder rule lives on the product: at or below `reorder_point`, the
  -- stockroom should order enough to reach `target_stock`.
  reorder_point integer not null default 0 check (reorder_point >= 0),
  target_stock integer not null default 0 check (target_stock >= 0),
  supplier_id uuid references public.suppliers (id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, sku)
);

create table if not exists public.stock_movements (
  id bigserial primary key,
  org_id text not null,
  product_id uuid not null references public.products (id),
  kind text not null check (kind in ('received', 'sold', 'adjusted', 'damaged', 'returned')),
  -- Positive adds stock, negative removes it. Zero is not a movement.
  quantity integer not null check (quantity <> 0),
  note text not null default '',
  created_by text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  supplier_id uuid not null references public.suppliers (id),
  status text not null default 'pending_approval'
    check (status in ('draft', 'pending_approval', 'approved', 'sent', 'received', 'cancelled')),
  note text not null default '',
  total numeric(12, 2) not null default 0 check (total >= 0),
  created_by text not null,
  approved_by text,
  approved_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.purchase_order_lines (
  id bigserial primary key,
  org_id text not null,
  po_id uuid not null references public.purchase_orders (id) on delete cascade,
  product_id uuid not null references public.products (id),
  quantity integer not null check (quantity between 1 and 100000),
  unit_cost numeric(10, 2) not null check (unit_cost >= 0)
);

-- Step 21 extra (skills): the per-company playbook. Reorder rules and approvers
-- are the company's own policy, so they live beside its data, not in a prompt.
create table if not exists public.company_playbooks (
  org_id text primary key,
  reorder_rules text not null default '',
  approvers text not null default '',
  receiving_notes text not null default '',
  updated_by text,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

-- Indexes for the reads the tools make: stock by product, orders newest first,
-- and a product's ledger.
create index if not exists products_org_name_idx on public.products (org_id, name);
create index if not exists stock_movements_org_product_idx
  on public.stock_movements (org_id, product_id, created_at desc);
create index if not exists purchase_orders_org_created_idx
  on public.purchase_orders (org_id, created_at desc);
create index if not exists purchase_order_lines_org_po_idx
  on public.purchase_order_lines (org_id, po_id);

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.suppliers enable row level security;
alter table public.suppliers force row level security;
alter table public.products enable row level security;
alter table public.products force row level security;
alter table public.stock_movements enable row level security;
alter table public.stock_movements force row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_orders force row level security;
alter table public.purchase_order_lines enable row level security;
alter table public.purchase_order_lines force row level security;
alter table public.company_playbooks enable row level security;
alter table public.company_playbooks force row level security;

create policy tenant_isolation on public.suppliers using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on public.products using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on public.stock_movements using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on public.purchase_orders using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on public.purchase_order_lines using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));
create policy tenant_isolation on public.company_playbooks using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true));

-- A view is a read path too. `security_invoker = true` makes it run with the
-- caller's rights, so the policies above still apply; without it, a view runs as
-- its owner and would hand every company every row.
create or replace view public.vw_product_stock with (security_invoker = true) as
select p.org_id,
       p.id as product_id,
       p.sku,
       p.name,
       p.category,
       p.unit,
       p.reorder_point,
       p.target_stock,
       p.cost,
       p.price,
       p.supplier_id,
       coalesce(sum(m.quantity), 0)::integer as on_hand
  from public.products p
  left join public.stock_movements m
    on m.product_id = p.id and m.org_id = p.org_id
 group by p.org_id, p.id;

-- TRUNCATE is not covered by row-level security; taking it away from the
-- application role closes that gap.
revoke truncate on public.suppliers, public.products, public.stock_movements,
  public.purchase_orders, public.purchase_order_lines, public.company_playbooks
  from public;

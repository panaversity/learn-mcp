-- Stock on hand is never a stored counter - it's always
-- sum(quantity_delta) over a company's own movements, so a count
-- (positive), a sale or consumption (negative) and a purchase-order
-- receipt (positive) are all just rows in one ledger, never three
-- separate code paths that could drift from each other.
create table stock_movements (
  org_id text not null,
  movement_id bigint generated always as identity,
  product_id bigint not null,
  quantity_delta integer not null,
  reason text not null check (reason in ('count', 'sale', 'receipt', 'adjustment')),
  created_at timestamptz not null default now(),
  primary key (org_id, movement_id),
  foreign key (org_id, product_id) references products (org_id, product_id)
);

create table purchase_orders (
  org_id text not null,
  po_id bigint generated always as identity,
  supplier_id bigint not null,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'received', 'cancelled')),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (org_id, po_id),
  foreign key (org_id, supplier_id) references suppliers (org_id, supplier_id)
);

create table purchase_order_items (
  org_id text not null,
  po_id bigint not null,
  line_no integer not null,
  product_id bigint not null,
  quantity integer not null check (quantity > 0),
  unit_cost numeric(12, 2) not null,
  primary key (org_id, po_id, line_no),
  foreign key (org_id, po_id) references purchase_orders (org_id, po_id),
  foreign key (org_id, product_id) references products (org_id, product_id)
);

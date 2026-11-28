-- 0002: the normalized sales schema (1NF, 2NF and 3NF), with the demo year
-- loaded into it.
--
-- Each table describes one kind of thing and nothing else:
--   customers   who buys            (one row per company + customer)
--   categories  how products group  (one row per company + category)
--   products    what we sell        (name, category, current list price)
--   orders      when and by whom    (one row per company + order)
--   order_items what was on an order (quantity and the price charged then)
--
-- Every table's key starts with org_id (the company from step 04), and every
-- foreign key carries org_id too, so no row can point at another company's row.

create table public.customers (
  org_id text not null,
  customer_id text not null,
  name text not null,
  email text not null,
  city text not null,
  primary key (org_id, customer_id),
  unique (org_id, email)
);

create table public.categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  primary key (org_id, category_id),
  unique (org_id, name)
);

create table public.products (
  org_id text not null,
  product_id text not null,
  name text not null,
  category_id text not null,
  -- The price we charge today. The price a customer actually paid is copied
  -- onto order_items, on purpose: renaming or repricing a product must never
  -- rewrite an old invoice.
  list_price numeric(10, 2) not null check (list_price >= 0),
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references public.categories (org_id, category_id)
);

create table public.orders (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_id text not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references public.customers (org_id, customer_id)
);

create table public.order_items (
  org_id text not null,
  order_id text not null,
  -- 2NF: the key is the whole order line, and nothing less.
  line_no integer not null check (line_no > 0),
  product_id text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(10, 2) not null check (unit_price >= 0),
  primary key (org_id, order_id, line_no),
  foreign key (org_id, order_id) references public.orders (org_id, order_id) on delete cascade,
  foreign key (org_id, product_id) references public.products (org_id, product_id)
);

create index order_items_by_product on public.order_items (org_id, product_id);
create index orders_by_customer on public.orders (org_id, customer_id);
create index orders_by_date on public.orders (org_id, order_date);

-- ---------------------------------------------------------------------------
-- The same year of sales, now loaded where each fact lives once.
--
-- Two things differ from the spreadsheet on purpose:
--   * Karachi Foods has one city ("Karachi"). The spreadsheet's second
--     spelling, "Karachi, Sindh", disappears because the city is a fact about
--     the customer, not about the order.
--   * The rows that held two products in one cell (O1004, O1005, O1010) are
--     split into two order lines each, at each product's real price. The
--     spreadsheet charged the whole cell one price, so its revenue was wrong.
-- ---------------------------------------------------------------------------

insert into public.customers (org_id, customer_id, name, email, city) values
  ('demo', 'C001', 'Karachi Foods',    'ayesha@karachifoods.pk',  'Karachi'),
  ('demo', 'C002', 'Lahore Mart',      'bilal@lahoremart.pk',     'Lahore'),
  ('demo', 'C003', 'Islamabad Traders', 'sana@isbtraders.pk',     'Islamabad'),
  ('demo', 'C004', 'Multan Hardware',  'usman@multanhardware.pk', 'Multan'),
  ('demo', 'C005', 'Faisalabad Depot', 'hina@fsddepot.pk',        'Faisalabad')
on conflict do nothing;

insert into public.categories (org_id, category_id, name) values
  ('demo', 'CAT-01', 'Tools'),
  ('demo', 'CAT-02', 'Electronics'),
  ('demo', 'CAT-03', 'Safety')
on conflict do nothing;

insert into public.products (org_id, product_id, name, category_id, list_price) values
  ('demo', 'P001', 'Cordless Drill', 'CAT-01', 85.00),
  ('demo', 'P002', 'Hammer',         'CAT-01', 12.00),
  ('demo', 'P003', 'Wrench Set',     'CAT-01', 34.50),
  ('demo', 'P004', 'Wireless Mouse', 'CAT-02', 19.00),
  ('demo', 'P005', 'USB-C Hub',      'CAT-02', 42.00),
  ('demo', 'P006', 'HDMI Cable',     'CAT-02',  9.50),
  ('demo', 'P007', 'Safety Helmet',  'CAT-03', 15.00),
  ('demo', 'P008', 'Work Gloves',    'CAT-03',  4.25),
  -- Two products nobody has ordered yet, so slow_movers has something to say.
  ('demo', 'P009', 'Aluminium Ladder', 'CAT-01', 120.00),
  ('demo', 'P010', 'First Aid Kit',  'CAT-03', 22.00)
on conflict do nothing;

insert into public.orders (org_id, order_id, order_date, customer_id) values
  ('demo', 'O1001', '2026-03-04', 'C001'),
  ('demo', 'O1002', '2026-03-18', 'C002'),
  ('demo', 'O1003', '2026-04-02', 'C003'),
  ('demo', 'O1004', '2026-04-15', 'C002'),
  ('demo', 'O1005', '2026-05-06', 'C004'),
  ('demo', 'O1006', '2026-05-21', 'C001'),
  ('demo', 'O1007', '2026-06-09', 'C005'),
  ('demo', 'O1008', '2026-06-27', 'C003'),
  ('demo', 'O1009', '2026-07-14', 'C002'),
  ('demo', 'O1010', '2026-08-03', 'C001'),
  ('demo', 'O1011', '2026-08-19', 'C004'),
  ('demo', 'O1012', '2026-09-08', 'C005'),
  ('demo', 'O1013', '2026-09-25', 'C003'),
  ('demo', 'O1014', '2026-10-11', 'C001'),
  ('demo', 'O1015', '2026-10-29', 'C002'),
  ('demo', 'O1016', '2026-11-12', 'C004'),
  ('demo', 'O1017', '2026-11-24', 'C005')
on conflict do nothing;

insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) values
  ('demo', 'O1001', 1, 'P001',  2, 85.00),
  ('demo', 'O1001', 2, 'P007', 10, 15.00),
  ('demo', 'O1002', 1, 'P004',  8, 18.00),
  ('demo', 'O1002', 2, 'P006', 12,  9.50),
  ('demo', 'O1003', 1, 'P003',  5, 34.50),
  -- O1004 held "Wireless Mouse, USB-C Hub" in one cell; now each product is a line.
  ('demo', 'O1004', 1, 'P004',  1, 18.00),
  ('demo', 'O1004', 2, 'P005',  1, 42.00),
  ('demo', 'O1005', 1, 'P002', 20, 12.00),
  -- Same 1NF repair: two products, two lines.
  ('demo', 'O1005', 2, 'P008',  6,  4.25),
  ('demo', 'O1005', 3, 'P007',  6, 15.00),
  ('demo', 'O1006', 1, 'P005',  3, 42.00),
  ('demo', 'O1007', 1, 'P001',  1, 85.00),
  ('demo', 'O1007', 2, 'P007',  4, 15.00),
  -- The price charged is kept here as it was, even though the catalogue is now 19.00.
  ('demo', 'O1008', 1, 'P004', 10, 19.00),
  ('demo', 'O1008', 2, 'P006', 10,  9.50),
  ('demo', 'O1009', 1, 'P003',  6, 34.50),
  ('demo', 'O1010', 1, 'P001',  2, 85.00),
  ('demo', 'O1010', 2, 'P002',  2, 12.00),
  ('demo', 'O1011', 1, 'P008', 30,  4.25),
  ('demo', 'O1011', 2, 'P006',  8,  9.50),
  ('demo', 'O1012', 1, 'P005',  2, 42.00),
  ('demo', 'O1013', 1, 'P001',  3, 85.00),
  ('demo', 'O1013', 2, 'P007', 12, 15.00),
  ('demo', 'O1014', 1, 'P003',  4, 34.50),
  ('demo', 'O1014', 2, 'P004',  6, 19.00),
  ('demo', 'O1015', 1, 'P002', 25, 12.00),
  ('demo', 'O1016', 1, 'P001',  2, 85.00),
  ('demo', 'O1016', 2, 'P008', 12,  4.25),
  ('demo', 'O1017', 1, 'P005',  1, 42.00)
on conflict do nothing;

-- Step 05: Normalized 3NF sales schema
-- Creates customers, categories, products, orders and order_items, each owned
-- by org_id (the company from step 4). Every key is scoped by org_id, so one
-- company can never point at another company's row, and the same product name
-- or email may exist in two companies.
--
-- unit_price on order_items is a copy on purpose: the price at the time of sale
-- must not change when the catalogue price does.

-- --------------------------------------------------------
-- Categories: one row per category, per company
-- --------------------------------------------------------
create table if not exists public.categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  primary key (org_id, category_id),
  unique (org_id, name)
);

-- --------------------------------------------------------
-- Products: one row per product, per company, in one category
-- --------------------------------------------------------
create table if not exists public.products (
  org_id text not null,
  product_id text not null,
  name text not null,
  category_id text not null,
  list_price numeric(10, 2) not null check (list_price > 0),
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references public.categories (org_id, category_id)
);

-- --------------------------------------------------------
-- Customers: one row per customer, per company
-- Email is unique inside a company, not across companies: two companies can
-- both buy from the same person.
-- --------------------------------------------------------
create table if not exists public.customers (
  org_id text not null,
  customer_id text not null,
  name text not null,
  email text not null,
  city text not null,
  primary key (org_id, customer_id),
  unique (org_id, email)
);

-- --------------------------------------------------------
-- Orders: one row per order, per company, for one customer
-- --------------------------------------------------------
create table if not exists public.orders (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_id text not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references public.customers (org_id, customer_id)
);

-- --------------------------------------------------------
-- Order items: the lines of an order, one row per product
-- --------------------------------------------------------
create table if not exists public.order_items (
  org_id text not null,
  order_id text not null,
  line_no integer not null,
  product_id text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(10, 2) not null check (unit_price > 0),
  primary key (org_id, order_id, line_no),
  foreign key (org_id, product_id) references public.products (org_id, product_id),
  foreign key (org_id, order_id) references public.orders (org_id, order_id)
);

-- --------------------------------------------------------
-- Migration tracker (the runner also creates this; keep it explicit)
-- --------------------------------------------------------
create table if not exists public.schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);

-- --------------------------------------------------------
-- Demo data for org 'demo'
-- The catalogue is explicit: 11 products, 2 of them never sold, so the
-- "slow movers" question has something to report.
-- --------------------------------------------------------

insert into public.categories (org_id, category_id, name) values
  ('demo', 'tools', 'Tools'),
  ('demo', 'electronics', 'Electronics'),
  ('demo', 'appliances', 'Appliances')
on conflict do nothing;

insert into public.products (org_id, product_id, name, category_id, list_price) values
  ('demo', 'drill-1', 'Cordless Drill', 'tools', 85.00),
  ('demo', 'bit-1', 'Drill Bit', 'tools', 25.00),
  ('demo', 'blade-1', 'Saw Blade', 'tools', 15.00),
  ('demo', 'grinder-1', 'Angle Grinder', 'tools', 95.00),
  ('demo', 'mouse-1', 'Wireless Mouse', 'electronics', 42.00),
  ('demo', 'hub-1', 'USB-C Hub', 'electronics', 42.00),
  ('demo', 'keyboard-1', 'Mechanical Keyboard', 'electronics', 120.00),
  ('demo', 'blender-1', 'Blender', 'appliances', 60.00),
  ('demo', 'fan-1', 'Fan', 'appliances', 70.00),
  ('demo', 'heater-1', 'Heater', 'appliances', 70.00),
  ('demo', 'purifier-1', 'Air Purifier', 'appliances', 180.00)
on conflict do nothing;

-- Customers: one row per name, with the city spelled once ('Karachi, Sindh'
-- becomes 'Karachi'), which is the duplicate the flat table could not remove.
insert into public.customers (org_id, customer_id, name, email, city)
select 'demo',
       'cust-' || lpad((row_number() over (order by customer_name))::text, 2, '0'),
       customer_name,
       lower(replace(customer_name, ' ', '')) || '@stockroom.example',
       min(case when customer_city like 'Karachi%' then 'Karachi' else customer_city end)
  from staging.flat_sales
 where org_id = 'demo'
 group by customer_name
on conflict do nothing;

-- Orders: one row per flat order, with the customer it belongs to.
insert into public.orders (org_id, order_id, order_date, customer_id)
select f.org_id,
       f.order_id,
       min(f.order_date),
       c.customer_id
  from staging.flat_sales f
  join public.customers c
    on c.org_id = f.org_id and c.name = f.customer_name
 where f.org_id = 'demo'
 group by f.org_id, f.order_id, c.customer_id
on conflict do nothing;

-- Order items: split each comma-separated product cell into one line per
-- product, priced from the catalogue (so the price drift on the spreadsheet
-- disappears, and revenue is counted from the catalogue price of the day).
insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
select f.org_id,
       f.order_id,
       (row_number() over (partition by f.org_id, f.order_id order by p.product_id))::int - 1,
       p.product_id,
       f.quantity,
       p.list_price
  from staging.flat_sales f
  cross join lateral unnest(string_to_array(f.products, ', ')) as parts(name)
  join public.products p
    on p.org_id = f.org_id and p.name = btrim(parts.name)
 where f.org_id = 'demo'
on conflict do nothing;

-- --------------------------------------------------------
-- Revenue views (convenience for people reading the database)
-- --------------------------------------------------------
create or replace view public.vw_order_revenue as
select o.org_id,
       o.order_id,
       round(sum(i.quantity * i.unit_price), 2) as total_revenue
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 group by o.org_id, o.order_id;

create or replace view public.vw_monthly_revenue as
select o.org_id,
       to_char(o.order_date, 'YYYY-MM') as month,
       round(sum(i.quantity * i.unit_price), 2) as revenue
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 group by o.org_id, month;

grant select on public.categories to public;
grant select on public.products to public;
grant select on public.customers to public;
grant select on public.orders to public;
grant select on public.order_items to public;
grant select on public.vw_order_revenue to public;
grant select on public.vw_monthly_revenue to public;

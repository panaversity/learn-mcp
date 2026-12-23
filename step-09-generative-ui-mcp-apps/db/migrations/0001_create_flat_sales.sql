-- 0001: the spreadsheet, loaded as it is.
--
-- Stockroom's client, a small electronics-accessories distributor in Texas,
-- has kept a year of sales (1 Dec 2025 to 30 Nov 2026) in one spreadsheet:
-- one row per order line, with the customer's name, email and city and the
-- product's name, category and price typed out again on every row.
--
-- We load it unchanged into a separate `staging` schema, so its problems are
-- there to study. Prompt 5 normalizes it, one normal form at a time, into
-- proper tables in the `public` schema. Nothing in the app reads from staging.

create schema staging;

create table staging.flat_sales (
  -- The spreadsheet's row number. The only rule this sheet really has.
  row_id           integer generated always as identity primary key,
  order_number     text          not null,
  order_date       date          not null,
  customer_name    text          not null,
  customer_email   text,
  customer_city    text,
  product_name     text,
  product_category text,
  unit_price       numeric(10,2),
  quantity         integer
);

comment on table staging.flat_sales is
  'The client''s original sales spreadsheet, one row per order line, unnormalized on purpose (step 05).';

-- A year of orders. The numbers are made by arithmetic on the order number,
-- not random(), so every Neon branch gets exactly the same rows.
with customers (n, name, email, city) as (
  values
    ( 1, 'Harbor Street Mart',       'buying@harborstreetmart.example',     'Austin'),
    ( 2, 'Lakeside Gadgets',         'orders@lakesidegadgets.example',      'Dallas'),
    ( 3, 'Pecan Valley Electronics', 'hello@pecanvalley.example',           'San Antonio'),
    ( 4, 'Gulf Coast Mobile',        'purchasing@gulfcoastmobile.example',  'Houston'),
    ( 5, 'Sunset Phone Repair',      'shop@sunsetphonerepair.example',      'El Paso'),
    ( 6, 'Hill Country Supply',      'orders@hillcountrysupply.example',    'Fredericksburg'),
    ( 7, 'Bayou Tech Corner',        'info@bayoutechcorner.example',        'Beaumont'),
    ( 8, 'Prairie Wireless',         'sales@prairiewireless.example',       'Lubbock'),
    ( 9, 'Riverwalk Gifts',          'orders@riverwalkgifts.example',       'San Antonio'),
    (10, 'Metro Campus Store',       'store@metrocampus.example',           'Houston'),
    (11, 'Red River Outfitters',     'buy@redriveroutfitters.example',      'Wichita Falls'),
    (12, 'Lone Star Pharmacy',       'frontdesk@lonestarpharmacy.example',  'Waco')
),
products (n, name, category, price) as (
  values
    ( 1, 'USB-C Cable 1m',          'Cables',      6.50),
    ( 2, 'Lightning Cable 1m',      'Cables',      7.00),
    ( 3, 'HDMI Cable 2m',           'Cables',      9.75),
    ( 4, 'Wall Charger 20W',        'Power',      14.00),
    ( 5, 'Power Bank 10000mAh',     'Power',      24.50),
    ( 6, 'Car Charger Dual USB',    'Power',      11.25),
    ( 7, 'Wired Earbuds',           'Audio',      12.00),
    ( 8, 'Bluetooth Speaker',       'Audio',      39.00),
    ( 9, 'Wireless Headphones',     'Audio',      59.00),
    (10, 'Phone Case',              'Accessories', 8.50),
    (11, 'Screen Protector',        'Accessories', 4.25),
    (12, 'Phone Stand',             'Accessories',10.00),
    (13, 'USB Drive 64GB',          'Storage',     9.00),
    (14, 'microSD Card 128GB',      'Storage',    18.50),
    (15, 'Portable SSD 1TB',        'Storage',    89.00)
),
orders as (
  select
    i,
    'SO-' || lpad(i::text, 5, '0')         as order_number,
    date '2025-12-01' + (i - 1) * 365 / 360 as order_date,   -- about one order a day
    1 + (i * 7) % 12                        as customer_n,
    1 + (i * 5) % 4                         as line_count       -- 1 to 4 lines
  from generate_series(1, 360) as i
),
lines as (
  select
    o.*,
    j                        as line_no,
    1 + (o.i * 3 + j * 7) % 15 as product_n,                    -- never the same product twice in an order
    1 + (o.i + j * 3) % 10     as quantity
  from orders o
  cross join lateral generate_series(1, o.line_count) as j
)
insert into staging.flat_sales
  (order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
select
  l.order_number,
  l.order_date,
  c.name,
  c.email,
  -- Harbor Street Mart moved to Round Rock in June. Whoever typed the later
  -- orders used the new city; nobody went back to fix the old rows.
  case when c.n = 1 and l.order_date >= date '2026-06-01' then 'Round Rock' else c.city end,
  p.name,
  p.category,
  -- The power bank's price went up on 1 July.
  case when p.n = 5 and l.order_date >= date '2026-07-01' then 26.00 else p.price end,
  l.quantity
from lines l
join customers c on c.n = l.customer_n
join products  p on p.n = l.product_n
order by l.i, l.line_no;

-- Rows typed in by hand at the end of the sheet.
insert into staging.flat_sales
  (order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, unit_price, quantity)
values
  -- The only barcode scanner ever sold, and the only "Store Equipment" sale.
  ('SO-00361', '2026-11-20', 'Sunset Phone Repair', 'shop@sunsetphonerepair.example', 'El Paso',
   'Barcode Scanner', 'Store Equipment', 129.00, 1),
  -- Several products squeezed into one cell, with their prices added together.
  ('SO-00362', '2026-02-14', 'Lakeside Gadgets', 'orders@lakesidegadgets.example', 'Dallas',
   'USB-C Cable 1m, Wall Charger 20W', 'Cables, Power', 20.50, 5),
  ('SO-00363', '2026-05-03', 'Riverwalk Gifts', 'orders@riverwalkgifts.example', 'San Antonio',
   'Phone Case, Screen Protector, Phone Stand', 'Accessories', 22.75, 3),
  ('SO-00364', '2026-09-22', 'Metro Campus Store', 'store@metrocampus.example', 'Houston',
   'Wired Earbuds, USB Drive 64GB', 'Audio, Storage', 21.00, 10);

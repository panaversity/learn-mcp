-- 0001: the messy spreadsheet, loaded as it arrived.
--
-- Stockroom's customers send a year of sales as a flat spreadsheet: one row per
-- order line, with the customer's name, email and city and the product's name,
-- category and price repeated on every row. This migration reproduces that
-- shape in a `staging` schema, so the anomalies are real and can be queried
-- before we fix them.
--
-- The rows belong to one demo company (`org_id = 'demo'`). Every business row
-- in this step carries org_id, because the server serves many companies.

create schema if not exists staging;

create table staging.flat_sales (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  -- The 1NF break: a few rows put two products in one cell.
  products text not null,
  category text not null,
  unit_price numeric(10, 2) not null,
  quantity integer not null check (quantity > 0)
);

-- A year of sales: 17 orders, 5 customers, 8 products.
-- Three kinds of anomaly are hidden in here on purpose:
--   * Karachi Foods is spelled with two different cities ("Karachi" and
--     "Karachi, Sindh"), so the same customer groups as two customers.
--   * Wireless Mouse sold at 18.00 and later at 19.00, so one product has two
--     prices depending on which row you read.
--   * Orders O1004, O1005 and O1010 put two products in one `products` cell, so
--     the price and quantity cannot say which product they belong to.
insert into staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, products, category, unit_price, quantity)
values
  ('demo', 'O1001', '2026-03-04', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi',    'Cordless Drill',              'Tools',       85.00, 2),
  ('demo', 'O1001', '2026-03-04', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi',    'Safety Helmet',               'Safety',      15.00, 10),
  ('demo', 'O1002', '2026-03-18', 'Lahore Mart',      'bilal@lahoremart.pk',       'Lahore',     'Wireless Mouse',              'Electronics', 18.00, 8),
  ('demo', 'O1002', '2026-03-18', 'Lahore Mart',      'bilal@lahoremart.pk',       'Lahore',     'HDMI Cable',                  'Electronics',  9.50, 12),
  ('demo', 'O1003', '2026-04-02', 'Islamabad Traders', 'sana@isbtraders.pk',       'Islamabad',  'Wrench Set',                  'Tools',       34.50, 5),
  ('demo', 'O1004', '2026-04-15', 'Lahore Mart',      'bilal@lahoremart.pk',       'Lahore',     'Wireless Mouse, USB-C Hub',   'Electronics', 42.00, 1),
  ('demo', 'O1005', '2026-05-06', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'Hammer',                      'Tools',       12.00, 20),
  ('demo', 'O1005', '2026-05-06', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'Work Gloves, Safety Helmet',  'Safety',      15.00, 6),
  ('demo', 'O1006', '2026-05-21', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi, Sindh', 'USB-C Hub',               'Electronics', 42.00, 3),
  ('demo', 'O1007', '2026-06-09', 'Faisalabad Depot', 'hina@fsddepot.pk',          'Faisalabad', 'Cordless Drill',              'Tools',       85.00, 1),
  ('demo', 'O1007', '2026-06-09', 'Faisalabad Depot', 'hina@fsddepot.pk',          'Faisalabad', 'Safety Helmet',               'Safety',      15.00, 4),
  ('demo', 'O1008', '2026-06-27', 'Islamabad Traders', 'sana@isbtraders.pk',       'Islamabad',  'Wireless Mouse',              'Electronics', 19.00, 10),
  ('demo', 'O1008', '2026-06-27', 'Islamabad Traders', 'sana@isbtraders.pk',       'Islamabad',  'HDMI Cable',                  'Electronics',  9.50, 10),
  ('demo', 'O1009', '2026-07-14', 'Lahore Mart',      'bilal@lahoremart.pk',       'Lahore',     'Wrench Set',                  'Tools',       34.50, 6),
  ('demo', 'O1010', '2026-08-03', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi',    'Cordless Drill, Hammer',      'Tools',       85.00, 2),
  ('demo', 'O1011', '2026-08-19', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'Work Gloves',                 'Safety',       4.25, 30),
  ('demo', 'O1011', '2026-08-19', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'HDMI Cable',                  'Electronics',  9.50, 8),
  ('demo', 'O1012', '2026-09-08', 'Faisalabad Depot', 'hina@fsddepot.pk',          'Faisalabad', 'USB-C Hub',                   'Electronics', 42.00, 2),
  ('demo', 'O1013', '2026-09-25', 'Islamabad Traders', 'sana@isbtraders.pk',       'Islamabad',  'Cordless Drill',              'Tools',       85.00, 3),
  ('demo', 'O1013', '2026-09-25', 'Islamabad Traders', 'sana@isbtraders.pk',       'Islamabad',  'Safety Helmet',               'Safety',      15.00, 12),
  ('demo', 'O1014', '2026-10-11', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi, Sindh', 'Wrench Set',              'Tools',       34.50, 4),
  ('demo', 'O1014', '2026-10-11', 'Karachi Foods',    'ayesha@karachifoods.pk',    'Karachi, Sindh', 'Wireless Mouse',          'Electronics', 19.00, 6),
  ('demo', 'O1015', '2026-10-29', 'Lahore Mart',      'bilal@lahoremart.pk',       'Lahore',     'Hammer',                      'Tools',       12.00, 25),
  ('demo', 'O1016', '2026-11-12', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'Cordless Drill',              'Tools',       85.00, 2),
  ('demo', 'O1016', '2026-11-12', 'Multan Hardware',  'usman@multanhardware.pk',   'Multan',     'Work Gloves',                 'Safety',       4.25, 12),
  ('demo', 'O1017', '2026-11-24', 'Faisalabad Depot', 'hina@fsddepot.pk',          'Faisalabad', 'USB-C Hub',                   'Electronics', 42.00, 1);

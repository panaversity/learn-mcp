-- Step 05: Flat sales spreadsheet data (1NF)
-- Loads a year of Stockroom sales as customers send it: a flat spreadsheet in
-- staging.flat_sales. One row per order, repeating the customer and product
-- facts on every row, with two products squeezed into one cell on some orders.
-- That repetition is the 1NF problem migration 2 fixes.

create schema if not exists staging;

create table if not exists staging.flat_sales (
  org_id text not null default 'demo',
  order_id text not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  -- The 1NF break: a few rows put two products in one cell.
  products text not null,
  category text not null,
  unit_price numeric(10, 2) not null,
  quantity integer not null check (quantity > 0),
  primary key (org_id, order_id)
);

-- --------------------------------------------------------
-- Demo data: a year of sales (26 order rows) for org 'demo'
-- Deliberate anomalies kept for the comparison tool:
--   * Karachi Foods is stored with two city spellings ('Karachi' and
--     'Karachi, Sindh') and with two email spellings.
--   * Some cells hold two products, and some category cells hold two
--     categories.
--   * Cordless Drill is sold at 85.00 and once at 92.00 (price drift).
-- --------------------------------------------------------

insert into staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, products, category, unit_price, quantity)
values
  ('demo', 'O1001', date '2024-01-08', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi', 'Cordless Drill', 'Tools', 85.00, 2),
  ('demo', 'O1004', date '2024-01-22', 'Lahore Mart', 'lahoremart@stockroom.example', 'Lahore', 'Wireless Mouse, USB-C Hub', 'Electronics, Electronics', 42.00, 1),
  ('demo', 'O1006', date '2024-02-05', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi, Sindh', 'USB-C Hub', 'Electronics', 42.00, 3),
  ('demo', 'O1002', date '2024-02-19', 'Islamabad Gadgets', 'islamabadgadgets@stockroom.example', 'Islamabad', 'Mechanical Keyboard', 'Electronics', 120.00, 1),
  ('demo', 'O1007', date '2024-03-04', 'Peshawar Tools', 'peshawartools@stockroom.example', 'Peshawar', 'Drill Bit, Saw Blade', 'Tools', 25.00, 2),
  ('demo', 'O1003', date '2024-03-18', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi', 'Cordless Drill, USB-C Hub', 'Tools, Electronics', 85.00, 1),
  ('demo', 'O1010', date '2024-04-02', 'Faisal Electronics', 'faisalelectronics@stockroom.example', 'Faisalabad', 'Blender', 'Appliances', 60.00, 1),
  ('demo', 'O1013', date '2024-04-16', 'Multan MegaMart', 'multanmegamart@stockroom.example', 'Multan', 'Fan, Heater', 'Appliances', 70.00, 2),
  ('demo', 'O1016', date '2024-05-06', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi', 'Cordless Drill', 'Tools', 85.00, 1),
  ('demo', 'O1019', date '2024-05-20', 'Lahore Mart', 'lahoremart@stockroom.example', 'Lahore', 'Wireless Mouse', 'Electronics', 42.00, 3),
  ('demo', 'O1022', date '2024-06-03', 'Islamabad Gadgets', 'islamabadgadgets@stockroom.example', 'Islamabad', 'Mechanical Keyboard', 'Electronics', 120.00, 2),
  ('demo', 'O1027', date '2024-06-17', 'Peshawar Tools', 'peshawartools@stockroom.example', 'Peshawar', 'Saw Blade', 'Tools', 15.00, 4),
  ('demo', 'O1030', date '2024-07-01', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi, Sindh', 'USB-C Hub', 'Electronics', 42.00, 1),
  ('demo', 'O1034', date '2024-07-15', 'Faisal Electronics', 'faisalelectronics@stockroom.example', 'Faisalabad', 'Blender', 'Appliances', 60.00, 2),
  ('demo', 'O1037', date '2024-08-05', 'Multan MegaMart', 'multanmegamart@stockroom.example', 'Multan', 'Fan', 'Appliances', 70.00, 1),
  ('demo', 'O1040', date '2024-08-19', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi', 'Cordless Drill, USB-C Hub', 'Tools, Electronics', 85.00, 1),
  ('demo', 'O1044', date '2024-09-02', 'Lahore Mart', 'lahoremart@stockroom.example', 'Lahore', 'Wireless Mouse, USB-C Hub', 'Electronics, Electronics', 42.00, 2),
  ('demo', 'O1049', date '2024-09-16', 'Islamabad Gadgets', 'islamabadgadgets@stockroom.example', 'Islamabad', 'Mechanical Keyboard', 'Electronics', 120.00, 1),
  ('demo', 'O1053', date '2024-10-07', 'Peshawar Tools', 'peshawartools@stockroom.example', 'Peshawar', 'Drill Bit', 'Tools', 25.00, 3),
  ('demo', 'O1058', date '2024-10-21', 'Karachi Foods', 'karachifoods@stockroom.example', 'Karachi', 'Cordless Drill', 'Tools', 92.00, 2),
  ('demo', 'O1061', date '2024-11-04', 'Lahore Mart', 'lahoremart@stockroom.example', 'Lahore', 'Wireless Mouse', 'Electronics', 42.00, 1),
  ('demo', 'O1066', date '2024-11-18', 'Islamabad Gadgets', 'islamabadgadgets@stockroom.example', 'Islamabad', 'Mechanical Keyboard', 'Electronics', 120.00, 2),
  ('demo', 'O1069', date '2024-12-02', 'Peshawar Tools', 'peshawartools@stockroom.example', 'Peshawar', 'Saw Blade, Drill Bit', 'Tools', 15.00, 1),
  ('demo', 'O1072', date '2024-12-09', 'Faisal Electronics', 'faisalelectronics@stockroom.example', 'Faisalabad', 'Blender, Fan', 'Appliances', 60.00, 1),
  ('demo', 'O1077', date '2024-12-16', 'Multan MegaMart', 'multanmegamart@stockroom.example', 'Multan', 'Heater', 'Appliances', 70.00, 2),
  ('demo', 'O1082', date '2024-12-23', 'Islamabad Gadgets', 'islamabadgadgets@stockroom.example', 'Islamabad', 'Cordless Drill', 'Tools', 85.00, 1)
on conflict do nothing;

-- Derived view: total revenue per order, as the spreadsheet reports it.
create or replace view staging.flat_order_totals as
select org_id, order_id,
  round(sum(unit_price * quantity)::numeric, 2) as total_revenue
from staging.flat_sales
group by org_id, order_id
order by org_id, order_id;

grant select on staging.flat_sales to public;
grant select on staging.flat_order_totals to public;

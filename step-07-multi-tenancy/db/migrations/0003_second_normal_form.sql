-- 0003: second normal form (2NF).
--
-- The rule: 1NF, and every column that isn't part of the key depends on the
-- WHOLE key, not just part of it. (It only matters when the key has more than
-- one column, like ours.)
--
-- What breaks it in staging.sales_1nf, whose key is (order_number, product_name):
--   * order_date, customer_name, customer_email, customer_city depend on
--     order_number alone: every line of an order repeats them.
--   * product_category depends on product_name alone: every sale of a product
--     repeats it.
--   * Only unit_price and quantity depend on both: they describe this product
--     on this order. They stay with the line.
--
-- The fix: three tables, one per thing the columns describe.

-- One row per order. If two lines of one order disagreed about the date or
-- customer, `select distinct` would give two rows for that order and the
-- primary key would stop this migration. It doesn't: each order is consistent.
create table staging.orders_2nf (
  order_number   text primary key,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null
);

insert into staging.orders_2nf
select distinct order_number, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

-- One row per product. Its list price is what it sells for today: the price
-- on its most recent sale (the power bank went up in July).
create table staging.products_2nf (
  product_name     text          primary key,
  product_category text          not null,
  list_price       numeric(10,2) not null
);

insert into staging.products_2nf
select distinct on (product_name) product_name, product_category, unit_price
from staging.sales_1nf
order by product_name, order_date desc;

-- One row per order line: only the facts that need both halves of the key.
create table staging.order_lines_2nf (
  order_number text          not null references staging.orders_2nf,
  product_name text          not null references staging.products_2nf,
  unit_price   numeric(10,2) not null,
  quantity     integer       not null,
  primary key (order_number, product_name)
);

insert into staging.order_lines_2nf
select order_number, product_name, unit_price, quantity
from staging.sales_1nf;

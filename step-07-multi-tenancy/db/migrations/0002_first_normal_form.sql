-- 0002: first normal form (1NF).
--
-- The rule: every cell holds one value, and every row can be told apart by a key.
--
-- What breaks it in staging.flat_sales:
--   * product_name and product_category: three rows hold a list in one cell,
--     such as 'Phone Case, Screen Protector, Phone Stand'. You can't count,
--     join or price those products without picking the cell apart.
--   * unit_price on those rows is the products' prices added together, so it
--     isn't the price of anything.
--   * The only key is row_id, the sheet's row number. It says nothing about
--     the sale, so the same line typed twice would go unnoticed.
--
-- The fix: one product per row, and a key made of facts: an order contains a
-- product at most once, so (order_number, product_name) identifies a line.

create table staging.sales_1nf (
  order_number     text          not null,
  order_date       date          not null,
  customer_name    text          not null,
  customer_email   text          not null,
  customer_city    text          not null,
  product_name     text          not null,
  product_category text          not null,
  unit_price       numeric(10,2) not null,
  quantity         integer       not null,
  primary key (order_number, product_name)
);

-- Rows with a single product are already atomic: copy them as they are.
insert into staging.sales_1nf
select order_number, order_date, customer_name, customer_email, customer_city,
       product_name, product_category, unit_price, quantity
from staging.flat_sales
where product_name not like '%,%';

-- Rows with several products become one row per product. Each product's own
-- category and price come from its single-product rows (the nearest sale in
-- time, in case the price changed); the quantity applies to each product.
insert into staging.sales_1nf
select f.order_number, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       p.product_name, p.product_category, p.unit_price, f.quantity
from staging.flat_sales f
cross join lateral unnest(string_to_array(f.product_name, ', ')) as part(name)
cross join lateral (
  select s.product_name, s.product_category, s.unit_price
  from staging.flat_sales s
  where s.product_name = part.name
  order by abs(s.order_date - f.order_date)
  limit 1
) p
where f.product_name like '%,%';

-- Check our own work: the split prices must add up to each list cell's price,
-- and the sheet's total sales must not change.
do $$
begin
  if exists (
    select 1
    from staging.flat_sales f
    where f.product_name like '%,%'
      and f.unit_price <> (select sum(unit_price) from staging.sales_1nf o where o.order_number = f.order_number)
  ) then
    raise exception '1NF: a split cell''s prices do not add up to the original cell';
  end if;
  if (select sum(unit_price * quantity) from staging.sales_1nf)
     <> (select sum(unit_price * quantity) from staging.flat_sales) then
    raise exception '1NF: total sales changed while splitting cells';
  end if;
end $$;

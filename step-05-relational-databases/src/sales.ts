/**
 * Step 05: the questions the server can answer, as fixed SQL.
 *
 * The model never writes SQL. It picks one of these named questions, and this
 * file runs a query a human reviewed, with the signed-in user's company as a
 * bound parameter. That keeps a prompt injection from turning into a query
 * that reads another company's sales, or drops a table.
 *
 * Every query takes `$1 = org_id` (always from the caller's token, never from
 * the model) and, where it makes sense, `$2 = limit`.
 */

export type QuestionName =
  | "monthly_revenue"
  | "top_products"
  | "top_customers"
  | "revenue_by_category"
  | "average_order_value"
  | "orders_by_city"
  | "best_month"
  | "repeat_customers"
  | "slow_movers"
  | "revenue_by_quarter";

type Question = {
  /** Written for the model: when this question is the right one. */
  description: string;
  /** Uses $1 = org_id and, if `usesLimit`, $2 = limit. */
  sql: string;
  usesLimit: boolean;
};

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    description:
      "Revenue and order count for every month that has sales, oldest first. Use it for a trend, or when the user asks how a month compares with the last.",
    usesLimit: false,
    sql: `select to_char(o.order_date, 'YYYY-MM') as month,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.orders o
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
 group by 1
 order by 1`,
  },
  top_products: {
    description:
      "Products ranked by revenue, with units sold and their category. Use it for 'what sells best' or 'where should we focus'.",
    usesLimit: true,
    sql: `select p.name as product,
       c.name as category,
       sum(i.quantity)::int as units_sold,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.order_items i
  join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
  join public.categories c on c.org_id = p.org_id and c.category_id = p.category_id
 where i.org_id = $1
 group by p.name, c.name
 order by revenue desc, units_sold desc
 limit $2`,
  },
  top_customers: {
    description:
      "Customers ranked by revenue, with how many orders they placed. Use it for 'who are our best customers'.",
    usesLimit: true,
    sql: `select cu.name as customer,
       cu.city,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.orders o
  join public.customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
 group by cu.name, cu.city
 order by revenue desc
 limit $2`,
  },
  revenue_by_category: {
    description:
      "Revenue, units and order count per product category. Use it when the user asks which part of the catalogue earns the most.",
    usesLimit: false,
    sql: `select c.name as category,
       sum(i.quantity)::int as units_sold,
       count(distinct i.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.order_items i
  join public.products p on p.org_id = i.org_id and p.product_id = i.product_id
  join public.categories c on c.org_id = p.org_id and c.category_id = p.category_id
 where i.org_id = $1
 group by c.name
 order by revenue desc`,
  },
  average_order_value: {
    description:
      "One number: the average value of an order in this company, with the order count it is based on.",
    usesLimit: false,
    sql: `select round(avg(order_total), 2)::float8 as average_order_value,
       count(*)::int as orders
  from (
    select i.order_id, sum(i.quantity * i.unit_price) as order_total
      from public.order_items i
     where i.org_id = $1
     group by i.order_id
  ) totals`,
  },
  orders_by_city: {
    description:
      "Orders, revenue and customer count per city. Use it for 'where are our customers' or to compare regions.",
    usesLimit: false,
    sql: `select cu.city,
       count(distinct cu.customer_id) as customers,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.customers cu
  join public.orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where cu.org_id = $1
 group by cu.city
 order by revenue desc`,
  },
  best_month: {
    description: "The single month with the highest revenue, with its order count.",
    usesLimit: false,
    sql: `select to_char(o.order_date, 'YYYY-MM') as month,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.orders o
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
 group by 1
 order by revenue desc
 limit 1`,
  },
  repeat_customers: {
    description:
      "Customers who placed more than one order, with their order count and revenue. Use it to talk about loyalty or follow-ups.",
    usesLimit: true,
    sql: `select cu.name as customer,
       cu.city,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.customers cu
  join public.orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where cu.org_id = $1
 group by cu.name, cu.city
 having count(distinct o.order_id) > 1
 order by revenue desc
 limit $2`,
  },
  slow_movers: {
    description:
      "Products in the catalogue that have never been sold in this company. Use it for stock questions or a 'what should we discount' conversation.",
    usesLimit: true,
    sql: `select p.name as product,
       c.name as category,
       p.list_price::float8 as list_price
  from public.products p
  join public.categories c on c.org_id = p.org_id and c.category_id = p.category_id
 where p.org_id = $1
   and not exists (
     select 1 from public.order_items i
      where i.org_id = p.org_id and i.product_id = p.product_id
   )
 order by p.name
 limit $2`,
  },
  revenue_by_quarter: {
    description: "Revenue and order count per calendar quarter. Use it for a year-at-a-glance view.",
    usesLimit: false,
    sql: `select to_char(o.order_date, 'YYYY-"Q"Q') as quarter,
       count(distinct o.order_id)::int as orders,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.orders o
  join public.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
 group by 1
 order by 1`,
  },
};

export const QUESTION_NAMES = Object.keys(QUESTIONS) as QuestionName[];

/** Bind the company (always) and the limit (where the question uses one). */
export function questionQuery(name: QuestionName, orgId: string, limit: number): {
  text: string;
  params: unknown[];
} {
  const question = QUESTIONS[name];
  return {
    text: question.sql,
    params: question.usesLimit ? [orgId, limit] : [orgId],
  };
}

/** Every table and column the model needs in order to explain the design. */
export const SCHEMA_COLUMNS_SQL = `select n.nspname as schema,
       c.relname as table_name,
       a.attname as column_name,
       format_type(a.atttypid, a.atttypmod) as data_type,
       a.attnotnull as not_null
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid
 where n.nspname in ('public', 'staging')
   and c.relkind = 'r'
   and a.attnum > 0
   and not a.attisdropped
 order by n.nspname, c.relname, a.attnum`;

export const SCHEMA_KEYS_SQL = `select conrelid::regclass::text as table_name,
       contype as kind,
       pg_get_constraintdef(oid) as definition
  from pg_constraint
 where connamespace in ('public'::regnamespace, 'staging'::regnamespace)
   and contype in ('p', 'f', 'u', 'c')
 order by 1, 2, 3`;

/**
 * The same company's year, measured twice: once from the flat spreadsheet and
 * once from the normalized tables. The differences are the anomalies the
 * design removes.
 */
export const FLAT_STATS_SQL = `select
    (select count(*) from staging.flat_sales where org_id = $1)::int as order_lines,
    (select count(distinct order_id) from staging.flat_sales where org_id = $1)::int as orders,
    (select count(distinct (customer_name, customer_city)) from staging.flat_sales where org_id = $1)::int as customer_spellings,
    (select count(distinct customer_name) from staging.flat_sales where org_id = $1)::int as customer_names,
    (select count(*) from staging.flat_sales where org_id = $1 and products like '%,%')::int as multi_product_cells,
    (select count(*) from (
       select products
         from staging.flat_sales
        where org_id = $1
        group by products
       having count(distinct unit_price) > 1
     ) mixed_prices)::int as products_with_two_prices,
    (select coalesce(round(sum(unit_price * quantity), 2), 0)::float8
       from staging.flat_sales where org_id = $1) as revenue`;

export const NORMALIZED_STATS_SQL = `select
    (select count(*) from public.customers where org_id = $1)::int as customers,
    (select count(*) from public.products where org_id = $1)::int as products,
    (select count(*) from public.orders where org_id = $1)::int as orders,
    (select count(*) from public.order_items where org_id = $1)::int as order_lines,
    (select count(distinct (customer_id, city)) from public.customers where org_id = $1)::int as customer_cities,
    (select coalesce(round(sum(quantity * unit_price), 2), 0)::float8
       from public.order_items where org_id = $1) as revenue`;

/**
 * The demo company's rows, copied into the signed-in user's company so they
 * have something to ask about. `$1` is the caller's company, `$2` the demo one.
 * `on conflict do nothing` makes a second run harmless.
 *
 * Each statement builds its own parameter list: Postgres rejects a bind message
 * with more values than the statement has placeholders, so a statement that only
 * touches the caller's rows must not also be handed the demo company's id.
 */
export const SEED_STATEMENTS: { text: string; params: (orgId: string) => unknown[] }[] = [
  {
    // Clear the company's own copy first, so running this twice cannot double
    // the spreadsheet rows (the flat table has no key to conflict on).
    text: `delete from staging.flat_sales where org_id = $1`,
    params: (orgId) => [orgId],
  },
  {
    text: `insert into staging.flat_sales
             (org_id, order_id, order_date, customer_name, customer_email, customer_city, products, category, unit_price, quantity)
           select $1, order_id, order_date, customer_name, customer_email, customer_city, products, category, unit_price, quantity
             from staging.flat_sales where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
  {
    text: `insert into public.customers (org_id, customer_id, name, email, city)
           select $1, customer_id, name, email, city from public.customers where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
  {
    text: `insert into public.categories (org_id, category_id, name)
           select $1, category_id, name from public.categories where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
  {
    text: `insert into public.products (org_id, product_id, name, category_id, list_price)
           select $1, product_id, name, category_id, list_price from public.products where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
  {
    text: `insert into public.orders (org_id, order_id, order_date, customer_id)
           select $1, order_id, order_date, customer_id from public.orders where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
  {
    text: `insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
           select $1, order_id, line_no, product_id, quantity, unit_price from public.order_items where org_id = $2
           on conflict do nothing`,
    params: (orgId) => [orgId, DEMO_ORG_ID],
  },
];

/** The id the sample year was loaded under by db/migrations/0002_sales_3nf.sql. */
export const DEMO_ORG_ID = "demo";

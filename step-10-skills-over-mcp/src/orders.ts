/**
 * Step 06: the production queries, as fixed SQL.
 *
 * Same rule as step 05: the model never writes SQL. It picks a tool and passes
 * filters, and these reviewed queries run with the company as `$1`. On top of
 * that, every one of them runs inside `forTenant` (see db.ts), so row-level
 * security applies the same company boundary a second time.
 *
 * Nothing here returns a whole table: list tools page with a cursor, and summary
 * tools group and cap their rows, so a model's context never fills with
 * thousands of orders.
 */

export type Row = Record<string, unknown>;

/** ---------------------------------------------------------------------------
 * Cursor pagination
 *
 * A cursor is the sort key of the last row the caller saw, encoded so it is
 * opaque to the model: base64url of "order_date|order_id". The next page asks
 * for rows *after* that key, so a row inserted between two calls cannot shift
 * the page and make the caller miss or repeat a row (the bug offset paging has).
 * ------------------------------------------------------------------------- */

export type OrderCursor = { orderDate: string; orderId: string };

export function encodeCursor(cursor: OrderCursor): string {
  return btoa(`${cursor.orderDate}|${cursor.orderId}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** `null` means "not a cursor this server issued"; the tool reports that. */
export function decodeCursor(value: string): OrderCursor | null {
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(
      Math.ceil(value.length / 4) * 4,
      "=",
    );
    const decoded = atob(padded);
    const separator = decoded.indexOf("|");
    if (separator <= 0) return null;

    const orderDate = decoded.slice(0, separator);
    const orderId = decoded.slice(separator + 1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || orderId.length === 0) return null;

    return { orderDate, orderId };
  } catch {
    return null;
  }
}

/** ---------------------------------------------------------------------------
 * list_orders
 * ------------------------------------------------------------------------- */

export type OrderFilters = {
  from?: string;
  to?: string;
  customerId?: string;
  /** Only orders that contain this product. */
  productId?: string;
  cursor?: OrderCursor;
  limit: number;
};

/**
 * Newest orders first, one row per order with its line count and total.
 *
 * The optional filters are written as `($n::type is null or ...)`, so one
 * statement serves every combination without string building: an absent filter
 * is a bound null, never a piece of SQL. The last two parameters are the cursor,
 * compared as a tuple on the same (order_date, order_id) key the results are
 * sorted by.
 *
 * The catalogue price lives on the order line (`unit_price`), so the total is
 * what was charged, not what the price is today.
 */
export function listOrdersQuery(
  orgId: string,
  filters: OrderFilters,
): { text: string; params: unknown[] } {
  return {
    text: `select o.order_id,
       to_char(o.order_date, 'YYYY-MM-DD') as order_date,
       cu.name as customer,
       cu.city,
       count(i.line_no)::int as lines,
       coalesce(sum(i.quantity), 0)::int as units,
       coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 as total
  from public.orders o
  join public.customers cu
    on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  left join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
   and ($2::date is null or o.order_date >= $2::date)
   and ($3::date is null or o.order_date <= $3::date)
   and ($4::text is null or o.customer_id = $4::text)
   and ($5::text is null or exists (
         select 1
           from public.order_items x
          where x.org_id = o.org_id
            and x.order_id = o.order_id
            and x.product_id = $5::text
       ))
   and ($6::date is null or (o.order_date, o.order_id) < ($6::date, $7::text))
 group by o.order_id, o.order_date, cu.name, cu.city
 order by o.order_date desc, o.order_id desc
 limit $8`,
    params: [
      orgId,
      filters.from ?? null,
      filters.to ?? null,
      filters.customerId ?? null,
      filters.productId ?? null,
      filters.cursor?.orderDate ?? null,
      filters.cursor?.orderId ?? null,
      // One extra row tells the tool whether another page exists.
      filters.limit + 1,
    ],
  };
}

/** ---------------------------------------------------------------------------
 * get_sales_summary
 * ------------------------------------------------------------------------- */

export const SUMMARY_GROUPINGS = ["month", "product", "customer"] as const;
export type SummaryGrouping = (typeof SUMMARY_GROUPINGS)[number];

const DATE_FILTER = `and ($2::date is null or o.order_date >= $2::date)
   and ($3::date is null or o.order_date <= $3::date)`;

const SUMMARY_SQL: Record<SummaryGrouping, string> = {
  month: `select to_char(o.order_date, 'YYYY-MM') as month,
       count(distinct o.order_id)::int as orders,
       coalesce(sum(i.quantity), 0)::int as units_sold,
       coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 as revenue
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
   ${DATE_FILTER}
 group by 1
 order by 1`,

  product: `select p.name as product,
       c.name as category,
       count(distinct i.order_id)::int as orders,
       sum(i.quantity)::int as units_sold,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.order_items i
  join public.orders o
    on o.org_id = i.org_id and o.order_id = i.order_id
  join public.products p
    on p.org_id = i.org_id and p.product_id = i.product_id
  join public.categories c
    on c.org_id = p.org_id and c.category_id = p.category_id
 where i.org_id = $1
   ${DATE_FILTER}
 group by p.name, c.name
 order by revenue desc, p.name
 limit $4`,

  customer: `select cu.name as customer,
       cu.city,
       count(distinct o.order_id)::int as orders,
       coalesce(sum(i.quantity), 0)::int as units,
       round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
  from public.orders o
  join public.customers cu
    on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
   ${DATE_FILTER}
 group by cu.name, cu.city
 order by revenue desc, cu.name
 limit $4`,
};

/**
 * Totals by month (every month, for a trend), or the top products or customers
 * (capped by `limit`, because "the top 25" is the useful answer, not 500 rows).
 */
export function salesSummaryQuery(
  orgId: string,
  groupBy: SummaryGrouping,
  filters: { from?: string; to?: string; limit: number },
): { text: string; params: unknown[] } {
  const params: unknown[] = [orgId, filters.from ?? null, filters.to ?? null];
  if (groupBy !== "month") params.push(filters.limit);

  return { text: SUMMARY_SQL[groupBy], params };
}

/** ---------------------------------------------------------------------------
 * Lookups, so the model can find the ids create_order needs
 * ------------------------------------------------------------------------- */

export function listCustomersQuery(orgId: string, limit: number): { text: string; params: unknown[] } {
  return {
    text: `select cu.customer_id,
       cu.name,
       cu.city,
       count(o.order_id)::int as orders
  from public.customers cu
  left join public.orders o
    on o.org_id = cu.org_id and o.customer_id = cu.customer_id
 where cu.org_id = $1
 group by cu.customer_id, cu.name, cu.city
 order by cu.name
 limit $2`,
    params: [orgId, limit],
  };
}

export function listProductsQuery(orgId: string, limit: number): { text: string; params: unknown[] } {
  return {
    text: `select p.product_id,
       p.name as product,
       c.name as category,
       p.list_price::float8 as list_price
  from public.products p
  join public.categories c
    on c.org_id = p.org_id and c.category_id = p.category_id
 where p.org_id = $1
 order by p.name
 limit $2`,
    params: [orgId, limit],
  };
}

/** ---------------------------------------------------------------------------
 * create_order: three statements, one transaction
 * ------------------------------------------------------------------------- */

/** The customer must exist in this company. An empty result is the only failure. */
export const CUSTOMER_EXISTS_SQL = `select customer_id, name, city
  from public.customers
 where org_id = $1 and customer_id = $2`;

/**
 * The order id is generated by the database, not by the model, so a client
 * cannot pick an id that already belongs to another order.
 */
export const NEW_ORDER_ID_SQL = `select 'ord-' || replace(gen_random_uuid()::text, '-', '') as order_id`;

export const INSERT_ORDER_SQL = `insert into public.orders (org_id, order_id, order_date, customer_id)
values ($1, $2, coalesce($3::date, current_date), $4)
returning order_id, to_char(order_date, 'YYYY-MM-DD') as order_date`;

/**
 * The price comes from the catalogue row, never from the caller's input: the
 * insert selects `p.list_price`, so a model cannot invent a price. Copying it
 * onto the line keeps the invoice correct if the catalogue price changes later.
 *
 * An empty result means the product does not exist in this company, and the
 * transaction is rolled back by `forTenant`.
 */
export const INSERT_ORDER_LINE_SQL = `insert into public.order_items
       (org_id, order_id, line_no, product_id, quantity, unit_price)
select $1, $2, $3, p.product_id, $4, p.list_price
  from public.products p
 where p.org_id = $1 and p.product_id = $5
returning product_id, quantity, unit_price::float8 as unit_price`;

export const ORDER_TOTALS_SQL = `select count(*)::int as lines,
       coalesce(sum(quantity), 0)::int as units,
       coalesce(round(sum(quantity * unit_price), 2), 0)::float8 as total
  from public.order_items
 where org_id = $1 and order_id = $2`;

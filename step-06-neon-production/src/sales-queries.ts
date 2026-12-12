import { z } from "zod";

export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

export const isoDateSchema = z
  .string()
  .regex(ISO_DATE_REGEX, "Expected an ISO date in YYYY-MM-DD format.")
  .refine(isValidIsoDate, "Expected a valid calendar date in YYYY-MM-DD format.");

export const YEAR_SCHEMA = z.object({
  year: z.number().int().min(2000).max(2100).default(2025)
}).strict();

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "sales_by_category",
  "top_customers",
  "monthly_order_count",
  "average_order_value",
  "city_revenue",
  "repeat_customers",
  "units_sold",
  "catalog_price_vs_sale_price"
] as const;

export const businessQuestionSchema = z.enum(BUSINESS_QUESTIONS);
export type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

export const SUMMARY_GROUP_BYS = ["month", "product", "customer"] as const;
export const summaryGroupBySchema = z.enum(SUMMARY_GROUP_BYS);
export type SummaryGroupBy = z.infer<typeof summaryGroupBySchema>;

export const queryRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

export function jsonRows(rows: Record<string, unknown>[]): z.infer<typeof queryRowSchema>[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
    if (value instanceof Date) return [key, value.toISOString().slice(0, 10)];
    if (typeof value === "bigint") return [key, Number(value)];
    if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) return [key, Number(value)];
    return [key, value === null || typeof value === "string" || typeof value === "number" ? value : String(value)];
  })));
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function yearBounds(year: number): { fromDate: string; toDateExclusive: string } {
  return {
    fromDate: `${year}-01-01`,
    toDateExclusive: `${year + 1}-01-01`
  };
}

export function resolveSummaryRange(input: {
  year?: number;
  fromDate?: string;
  toDate?: string;
}): { fromDate: string | null; toDate: string | null; toDateExclusive: string | null; label: string } | { error: string } {
  if (input.fromDate && input.toDate && input.fromDate > input.toDate) {
    return { error: "Invalid date range: fromDate must be on or before toDate." };
  }
  if (input.fromDate || input.toDate) {
    const label = `${input.fromDate ?? "earliest"} to ${input.toDate ?? "latest"}`;
    return {
      fromDate: input.fromDate ?? null,
      toDate: input.toDate ?? null,
      toDateExclusive: null,
      label
    };
  }
  const year = input.year ?? 2025;
  const bounds = yearBounds(year);
  return {
    fromDate: bounds.fromDate,
    toDate: null,
    toDateExclusive: bounds.toDateExclusive,
    label: String(year)
  };
}

/**
 * Shared normalized summary queries reused by `answer_business_question` and
 * `get_sales_summary`. Parameters are always:
 *   $1: org_id (TEXT)
 *   $2: fromDate (DATE | NULL)
 *   $3: toDateExclusive (DATE | NULL) — used for whole-year queries (< next Jan 1)
 *   $4: toDateInclusive (DATE | NULL) — used when caller supplies an inclusive toDate
 *   $5: limit (INTEGER, for bounded breakdowns)
 */
const SUMMARY_DATE_FILTER = `
  o.org_id = $1
  AND ($2::date IS NULL OR o.ordered_at >= $2::date)
  AND ($3::date IS NULL OR o.ordered_at < $3::date)
  AND ($4::date IS NULL OR o.ordered_at <= $4::date)
`;

export function buildProductSummarySql(orderBy: "revenue" | "units_sold"): string {
  const orderClause = orderBy === "units_sold"
    ? "ORDER BY units_sold DESC, product"
    : "ORDER BY revenue DESC, units_sold DESC, product";
  return `
    SELECT p.product_id AS "productId",
           p.name AS product,
           sum(i.quantity)::bigint AS units_sold,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.orders o
    JOIN public.order_items i USING (org_id, order_id)
    JOIN public.products p USING (org_id, product_id)
    WHERE ${SUMMARY_DATE_FILTER}
    GROUP BY p.product_id, p.name
    ${orderClause}
    LIMIT $5`;
}

export const NORMALIZED_SUMMARY_SQL = {
  month: `
    SELECT to_char(date_trunc('month', o.ordered_at), 'YYYY-MM') AS month,
           count(DISTINCT o.order_id)::bigint AS orders,
           coalesce(sum(i.quantity), 0)::bigint AS units_sold,
           coalesce(sum(i.quantity * i.unit_price), 0)::numeric(14,2) AS revenue
    FROM public.orders o
    JOIN public.order_items i USING (org_id, order_id)
    WHERE ${SUMMARY_DATE_FILTER}
    GROUP BY date_trunc('month', o.ordered_at)
    ORDER BY month
    LIMIT $5`,
  product: buildProductSummarySql("revenue"),
  customer: `
    SELECT c.customer_id AS "customerId",
           c.full_name AS customer,
           count(DISTINCT o.order_id)::bigint AS orders,
           coalesce(sum(i.quantity), 0)::bigint AS units_sold,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.customers c
    JOIN public.orders o USING (org_id, customer_id)
    JOIN public.order_items i USING (org_id, order_id)
    WHERE c.org_id = $1 AND ${SUMMARY_DATE_FILTER}
    GROUP BY c.customer_id, c.full_name
    ORDER BY revenue DESC, customer
    LIMIT $5`,
  totals: `
    SELECT count(DISTINCT o.order_id)::bigint AS "orderCount",
           coalesce(sum(i.quantity), 0)::bigint AS "unitsSold",
           coalesce(sum(i.quantity * i.unit_price), 0)::numeric(14,2) AS "totalRevenue"
    FROM public.orders o
    JOIN public.order_items i USING (org_id, order_id)
    WHERE ${SUMMARY_DATE_FILTER}`
} as const;

export const SUMMARY_BACKED_QUESTIONS = {
  monthly_revenue: {
    sql: `SELECT month, revenue FROM (${NORMALIZED_SUMMARY_SQL.month}) summary`,
    limit: 12
  },
  top_products: {
    sql: `SELECT product, units_sold, revenue FROM (${buildProductSummarySql("units_sold")}) summary`,
    limit: 10
  },
  top_customers: {
    sql: `SELECT customer, orders, revenue FROM (${NORMALIZED_SUMMARY_SQL.customer}) summary`,
    limit: 10
  }
} as const;

export const YEAR_ONLY_BUSINESS_QUERIES = {
  sales_by_category: `
    SELECT c.name AS category, sum(i.quantity)::bigint AS units_sold,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
    JOIN public.products p USING (org_id, product_id) JOIN public.categories c USING (org_id, category_id)
    WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY c.name ORDER BY revenue DESC, category`,
  monthly_order_count: `
    SELECT to_char(date_trunc('month', ordered_at), 'YYYY-MM') AS month,
           count(*)::bigint AS orders
    FROM public.orders WHERE org_id=$1 AND ordered_at >= make_date($2,1,1) AND ordered_at < make_date($2+1,1,1)
    GROUP BY date_trunc('month', ordered_at) ORDER BY month`,
  average_order_value: `
    WITH order_totals AS (
      SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
      FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
      WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
      GROUP BY o.order_id
    ) SELECT count(*)::bigint AS orders, coalesce(avg(total),0)::numeric(14,2) AS average_order_value FROM order_totals`,
  city_revenue: `
    SELECT c.city, sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.customers c JOIN public.orders o USING (org_id, customer_id)
    JOIN public.order_items i USING (org_id, order_id)
    WHERE c.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY c.city ORDER BY revenue DESC, c.city`,
  repeat_customers: `
    SELECT count(*)::bigint AS repeat_customers FROM (
      SELECT o.customer_id FROM public.orders o
      WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
      GROUP BY o.customer_id HAVING count(*) > 1
    ) repeat_buyers`,
  units_sold: `
    SELECT coalesce(sum(i.quantity),0)::bigint AS units_sold,
           count(*)::bigint AS order_lines
    FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
    WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)`,
  catalog_price_vs_sale_price: `
    SELECT p.name AS product, p.current_price,
           round(avg(i.unit_price),2)::numeric(14,2) AS average_sale_price,
           (p.current_price - round(avg(i.unit_price),2))::numeric(14,2) AS catalog_minus_average_sale
    FROM public.products p JOIN public.order_items i USING (org_id, product_id)
    JOIN public.orders o USING (org_id, order_id)
    WHERE p.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY p.product_id, p.name, p.current_price ORDER BY product`
} as const;

export const ORDER_CURSOR_SCHEMA = z.object({
  orderedAt: isoDateSchema,
  orderId: z.string().min(1).max(128)
}).strict();

export type OrderCursor = z.infer<typeof ORDER_CURSOR_SCHEMA>;

export function encodeOrderCursor(cursor: OrderCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeOrderCursor(raw: string): OrderCursor | null {
  try {
    const padded = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    const result = ORDER_CURSOR_SCHEMA.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const LIST_ORDERS_SQL = `
  SELECT o.order_id AS "orderId",
         to_char(o.ordered_at, 'YYYY-MM-DD') AS "orderedAt",
         c.customer_id AS "customerId",
         c.full_name AS "customerName",
         count(i.line_number)::int AS "lineCount",
         coalesce(sum(i.quantity), 0)::int AS "totalUnits",
         coalesce(sum(i.quantity * i.unit_price), 0)::numeric(14,2) AS "totalAmount"
  FROM public.orders o
  JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  LEFT JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.ordered_at >= $2::date)
    AND ($3::date IS NULL OR o.ordered_at <= $3::date)
    AND ($4::text IS NULL OR (
      c.customer_id = $4
      OR c.email ILIKE $5 ESCAPE '\\'
      OR c.full_name ILIKE $5 ESCAPE '\\'
    ))
    AND ($6::text IS NULL OR EXISTS (
      SELECT 1
      FROM public.order_items i2
      JOIN public.products p2 ON p2.org_id = i2.org_id AND p2.product_id = i2.product_id
      WHERE i2.org_id = o.org_id
        AND i2.order_id = o.order_id
        AND (p2.product_id = $6 OR p2.name ILIKE $7 ESCAPE '\\')
    ))
    AND ($8::date IS NULL OR (o.ordered_at, o.order_id) < ($8::date, $9::text))
  GROUP BY o.org_id, o.order_id, o.ordered_at, c.customer_id, c.full_name
  ORDER BY o.ordered_at DESC, o.order_id DESC
  LIMIT $10`;

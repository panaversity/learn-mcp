// Step 06 sales tools. Every query is FIXED SQL written & reviewed; the model picks WHICH question and
// fills typed params; values are passed SEPARATELY from SQL ($1..$n) -> no SQL injection; no model-supplied SQL.
// org_id is taken from the VERIFIED caller token; NO organization/user IDs are ever accepted as tool input.
// Every tool runs inside forTenant(ctx, fn): one transaction, set_config('app.tenant_id', $1, true).
// Read-only tools are read-only; create_order is a single atomic transaction. Row-level security is a second guard.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { Caller } from "../auth/caller.js";
import { enqueueOutbox } from "../events/store.js";
import { drainOutbox } from "../events/outbox.js";
import type { EventQueue } from "../events/queue.js";
import { ORDER_CREATED, SALES_THRESHOLD_REACHED, orderCreatedEventId, thresholdEventId } from "../events/events.js";
import {
  forTenant,
  type ConnectionFactory,
  type Queryable,
  type SqlClient,
  type TxQueryable,
} from "./db.js";

export type { Queryable } from "./db.js";

// ------------------------------------------------------------------ schema ----
export const SALES_TABLES = ["categories", "products", "customers", "orders", "order_items"] as const;
export const STAGING_TABLES = ["staging.flat_sales"] as const;

/** Every business table. Row-level security is forced on each; org_id in every key/FK. */
export const BUSINESS_TABLES = [...SALES_TABLES, "staging.flat_sales"] as const;

const PURPOSE: Record<string, string> = {
  categories: "Product categories; each category owned by a company (org_id).",
  products: "Catalog; one row per product; unit_price is today's list price; org_id in key + FK.",
  customers: "Customers; one row per (org_id, customer_id); email unique per org.",
  orders: "One row per order; which customer, ordered_at; org_id in key + FK.",
  order_items: "Order lines; product, quantity, unit_price CHARGED (sale-price snapshot, intentional 3NF-breaking copy); org_id in key + FKs.",
  "staging.flat_sales": "Raw imported spreadsheet; one row per order line; customer + product repeated; not normalized; kept for compare_designs.",
};

export async function describeSchema(db: Queryable, orgId: string, includeStaging = true) {
  const tables = [...SALES_TABLES, ...(includeStaging ? STAGING_TABLES : [])];
  const out: any[] = []; // `any`: heterogeneous per-table metadata assembled for the model.
  for (const table of tables) {
    const [schema, name] = table.includes(".") ? table.split(".") : ["public", table];
    const cols = await db.query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position`,
      [schema, name],
    );
    const pk = await db.query(
      `SELECT kcu.column_name FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema
        WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema=$1 AND tc.table_name=$2 ORDER BY kcu.ordinal_position`,
      [schema, name],
    );
    const fks = await db.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype='f' AND conrelid::regclass::text=$1 ORDER BY 1`,
      [table],
    );
    const checks = await db.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype='c' AND conrelid::regclass::text=$1 ORDER BY 1`,
      [table],
    );
    const uniq = await db.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype='u' AND conrelid::regclass::text=$1 ORDER BY 1`,
      [table],
    );
    // row count scoped to caller org AND enforced again by RLS
    const countSql = table.startsWith("staging.")
      ? `SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id=$1`
      : `SELECT count(*)::int AS n FROM ${schema}.${name} WHERE org_id=$1`;
    const count = await db.query(countSql, [orgId]);
    out.push({
      table, purpose: PURPOSE[table] ?? "",
      rowsForYourCompany: (count.rows[0]?.n ?? 0) as number,
      columns: cols.rows.map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
      primaryKey: pk.rows.map((r) => r.column_name).join(","),
      foreignKeys: fks.rows.map((r) => r.def),
      uniqueKeys: uniq.rows.map((r) => r.def),
      checks: checks.rows.map((r) => r.def),
    });
  }
  return { orgScoped: true, tables: out };
}

// ------------------------------------------------------- business questions --
export const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "lapsed_customers",
  "unsold_products",
  "price_changes",
] as const;
export type Question = (typeof QUESTIONS)[number];

export interface QuestionInput { question: Question; from?: string; to?: string; limit: number; }

const inRange = "($2::date IS NULL OR o.ordered_at::date >= $2::date) AND ($3::date IS NULL OR o.ordered_at::date <= $3::date)";

const SPECS: Record<Question, { about: string; sql: string }> = {
  monthly_revenue: {
    about: "Revenue, order count and units per calendar month.",
    sql: `SELECT to_char(date_trunc('month', o.ordered_at),'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM orders o JOIN order_items i USING (org_id,order_id) WHERE o.org_id=$1 AND ${inRange} GROUP BY 1 ORDER BY 1 LIMIT $4`,
  },
  top_products: {
    about: "Products ranked by revenue, with units sold.",
    sql: `SELECT p.product_id, p.name, c.name AS category, sum(i.quantity)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM order_items i JOIN orders o USING (org_id,order_id) JOIN products p USING (org_id,product_id)
            JOIN categories c ON c.org_id=p.org_id AND c.category_id=p.category_id
           WHERE i.org_id=$1 AND ${inRange} GROUP BY p.product_id,p.name,c.name ORDER BY revenue DESC, p.product_id LIMIT $4`,
  },
  best_customers: {
    about: "Customers ranked by total revenue.",
    sql: `SELECT cu.customer_id, cu.name, cu.email, count(DISTINCT o.order_id)::int AS orders, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM orders o JOIN order_items i USING (org_id,order_id) JOIN customers cu USING (org_id,customer_id)
           WHERE o.org_id=$1 AND ${inRange} GROUP BY cu.customer_id,cu.name,cu.email ORDER BY revenue DESC, cu.customer_id LIMIT $4`,
  },
  revenue_by_category: {
    about: "Revenue per product category.",
    sql: `SELECT c.name AS category, sum(i.quantity)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM order_items i JOIN orders o USING (org_id,order_id) JOIN products p USING (org_id,product_id)
            JOIN categories c ON c.org_id=p.org_id AND c.category_id=p.category_id
           WHERE i.org_id=$1 AND ${inRange} GROUP BY c.name ORDER BY revenue DESC LIMIT $4`,
  },
  revenue_by_city: {
    about: "Revenue per customer city.",
    sql: `SELECT cu.city, count(DISTINCT o.order_id)::int AS orders, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM orders o JOIN order_items i USING (org_id,order_id) JOIN customers cu USING (org_id,customer_id)
           WHERE o.org_id=$1 AND ${inRange} GROUP BY cu.city ORDER BY revenue DESC LIMIT $4`,
  },
  average_order_value: {
    about: "Average revenue per order.",
    sql: `SELECT round(avg(order_total),2)::float8 AS average_order_value, count(*)::int AS orders FROM (
              SELECT o.order_id, sum(i.quantity*i.unit_price) AS order_total
                FROM orders o JOIN order_items i USING (org_id,order_id) WHERE o.org_id=$1 AND ${inRange}
               GROUP BY o.order_id) t LIMIT $4`,
  },
  repeat_customers: {
    about: "Customers with more than one order.",
    sql: `SELECT cu.customer_id, cu.name, cu.email, count(DISTINCT o.order_id)::int AS orders, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM orders o JOIN order_items i USING (org_id,order_id) JOIN customers cu USING (org_id,customer_id)
           WHERE o.org_id=$1 AND ${inRange} GROUP BY cu.customer_id,cu.name,cu.email HAVING count(DISTINCT o.order_id)>1 ORDER BY orders DESC, cu.customer_id LIMIT $4`,
  },
  lapsed_customers: {
    about: "Customers whose last order is before $3 (to) or older than 90 days from $3.",
    sql: `SELECT cu.customer_id, cu.name, cu.email, max(o.ordered_at::date)::text AS last_order
            FROM orders o JOIN customers cu USING (org_id,customer_id) WHERE o.org_id=$1
           GROUP BY cu.customer_id,cu.name,cu.email
          HAVING max(o.ordered_at::date) < COALESCE($3::date, CURRENT_DATE) - INTERVAL '90 days'
             AND ($2::date IS NULL OR max(o.ordered_at::date) >= $2::date)
           ORDER BY last_order ASC LIMIT $4`,
  },
  unsold_products: {
    about: "Catalog products with no order lines in range.",
    sql: `SELECT p.product_id, p.name, c.name AS category, p.unit_price::float8 AS list_price
            FROM products p JOIN categories c ON c.org_id=p.org_id AND c.category_id=p.category_id
           WHERE p.org_id=$1 AND NOT EXISTS (
              SELECT 1 FROM order_items i JOIN orders o USING (org_id,order_id)
               WHERE i.org_id=p.org_id AND i.product_id=p.product_id AND ${inRange})
           ORDER BY p.product_id LIMIT $4`,
  },
  price_changes: {
    about: "Products whose charged unit_price differs from current list price (intentional sale-price snapshot).",
    sql: `SELECT p.product_id, p.name, p.unit_price::float8 AS list_price, round(avg(i.unit_price),2)::float8 AS avg_charged_price,
                 round(min(i.unit_price),2)::float8 AS min_charged_price, round(max(i.unit_price),2)::float8 AS max_charged_price, count(*)::int AS lines
            FROM order_items i JOIN orders o USING (org_id,order_id) JOIN products p USING (org_id,product_id)
           WHERE i.org_id=$1 AND ${inRange} AND i.unit_price <> p.unit_price
           GROUP BY p.product_id,p.name,p.unit_price ORDER BY p.product_id LIMIT $4`,
  },
};

export async function answerBusinessQuestion(db: Queryable, orgId: string, input: QuestionInput) {
  if (!QUESTIONS.includes(input.question)) throw new Error(`unknown question; choose one of ${QUESTIONS.join(",")}`);
  const spec = SPECS[input.question];
  const params = [orgId, input.from ?? null, input.to ?? null, input.limit];
  const res = await db.query(spec.sql, params);
  return { question: input.question, about: spec.about, scopedToOrg: orgId, fixedSql: true, parameterized: true, rows: res.rows };
}

// ------------------------------------------------------------ compare_designs
export const COMPARISONS = ["customer_details"] as const;
export type Comparison = (typeof COMPARISONS)[number];
const COMPARE_LIMIT = 25;

export async function compareDesigns(db: Queryable, orgId: string, comparison: Comparison) {
  const run = (sql: string) => db.query(sql, [orgId, COMPARE_LIMIT]);
  switch (comparison) {
    case "customer_details": {
      const flat = await run(
        `SELECT lower(trim(customer_email)) AS email, string_agg(DISTINCT customer_name,' | ') AS names_in_file,
                string_agg(DISTINCT customer_city,' | ') AS cities_in_file, count(DISTINCT order_id)::int AS orders
           FROM staging.flat_sales WHERE org_id=$1 GROUP BY 1
          HAVING count(DISTINCT customer_name)>1 OR count(DISTINCT customer_city)>1 ORDER BY 1 LIMIT $2`,
      );
      const normalized = await run(
        `SELECT c.email, c.name, c.city FROM customers c WHERE c.org_id=$1 ORDER BY c.email LIMIT $2`,
      );
      return {
        comparison, scopedToOrg: orgId, fixedSql: true, parameterized: true,
        finding: flat.rows.length
          ? `${flat.rows.length} customer(s) have >1 name/city in flat file (update anomaly); customers stores each once.`
          : "No customer has conflicting details in flat file; customers stores each once.",
        flat: flat.rows, normalized: normalized.rows,
      };
    }
  }
}

// --------------------------------------------------------------- list_orders
export const LIST_ORDERS_DEFAULT_LIMIT = 20;
export const LIST_ORDERS_MAX_LIMIT = 100;

export const ListOrdersInput = z
  .object({
    customer_id: z.string().min(1).max(200).optional().describe("Only orders for this customer (within your company)."),
    product_id: z.string().min(1).max(200).optional().describe("Only orders containing this product (within your company)."),
    from: z.string().optional().describe("Inclusive start of ordered_at (ISO 8601 date or timestamp)."),
    to: z.string().optional().describe("Inclusive end of ordered_at (ISO 8601 date or timestamp)."),
    limit: z.number().int().min(1).max(LIST_ORDERS_MAX_LIMIT).optional().default(LIST_ORDERS_DEFAULT_LIMIT).describe("Page size (1-100, default 20)."),
    cursor: z.string().min(1).max(4000).optional().describe("Opaque cursor from a previous page's next_cursor. Omit for the first page."),
  })
  .strict();

export const OrderSummarySchema = z
  .object({
    order_id: z.string(),
    customer_id: z.string(),
    ordered_at: z.string(),
    line_count: z.number().int().min(0),
    total_quantity: z.number().int().min(0),
    order_total: z.number(),
  })
  .strict();

export const ListOrdersOutput = z
  .object({
    orders: z.array(OrderSummarySchema),
    next_cursor: z.string().nullable().describe("Pass as `cursor` to fetch the next page; null when no more rows."),
    limit: z.number().int(),
    scopedToOrg: z.string(),
  })
  .strict();

export interface ListOrdersParams {
  customerId?: string;
  productId?: string;
  from?: string;
  to?: string;
  limit: number;
  cursor?: string;
}

interface CursorState { t: string; o: string; }

function encodeCursor(state: CursorState): string {
  return base64UrlEncode(JSON.stringify(state));
}

function decodeCursor(raw: string): CursorState {
  try {
    const json = base64UrlDecode(raw);
    const parsed = JSON.parse(json) as Partial<CursorState>;
    if (typeof parsed.t !== "string" || typeof parsed.o !== "string" || parsed.t.length === 0 || parsed.o.length === 0) {
      throw new Error("malformed cursor");
    }
    // validate timestamp shape; invalid cursor -> clear recoverable error, no rows in message
    if (Number.isNaN(Date.parse(parsed.t))) throw new Error("malformed cursor timestamp");
    return { t: parsed.t, o: parsed.o };
  } catch {
    throw new InvalidCursorError();
  }
}

export class InvalidCursorError extends Error {
  constructor() { super("invalid cursor; restart pagination without a cursor"); this.name = "InvalidCursorError"; }
}

function base64UrlEncode(s: string): string {
  // Workers + Node both expose btoa; encode UTF-8 safely.
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Fixed, org-scoped keyset-paginated query. org_id is always $1. Stable total order: ordered_at DESC, order_id DESC.
const LIST_ORDERS_SQL = `
SELECT o.order_id, o.customer_id, o.ordered_at::text AS ordered_at,
       count(i.line_no)::int AS line_count,
       coalesce(sum(i.quantity),0)::int AS total_quantity,
       coalesce(round(sum(i.quantity*i.unit_price),2),0)::float8 AS order_total
  FROM orders o
  LEFT JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.order_id
 WHERE o.org_id=$1
   AND ($2::timestamptz IS NULL OR o.ordered_at >= $2::timestamptz)
   AND ($3::timestamptz IS NULL OR o.ordered_at <= $3::timestamptz)
   AND ($4::text IS NULL OR o.customer_id=$4::text)
   AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items pi
         WHERE pi.org_id=o.org_id AND pi.order_id=o.order_id AND pi.product_id=$5::text))
   AND ($6::timestamptz IS NULL OR (o.ordered_at, o.order_id) < ($6::timestamptz, $7::text))
 GROUP BY o.org_id, o.order_id, o.customer_id, o.ordered_at
 ORDER BY o.ordered_at DESC, o.order_id DESC
 LIMIT $8`;

export async function listOrders(db: Queryable, orgId: string, input: ListOrdersParams) {
  const cursor = input.cursor ? decodeCursor(input.cursor) : null;
  const fetchLimit = input.limit + 1; // one extra row to know if there is a next page
  const res = await db.query(LIST_ORDERS_SQL, [
    orgId,
    input.from ?? null,
    input.to ?? null,
    input.customerId ?? null,
    input.productId ?? null,
    cursor ? cursor.t : null,
    cursor ? cursor.o : null,
    fetchLimit,
  ]);
  const rows = res.rows as Array<{
    order_id: string; customer_id: string; ordered_at: string;
    line_count: number; total_quantity: number; order_total: number;
  }>;
  const hasMore = rows.length > input.limit;
  const page = hasMore ? rows.slice(0, input.limit) : rows;
  const orders = page.map((r) => ({
    order_id: r.order_id,
    customer_id: r.customer_id,
    ordered_at: normalizeTimestamp(r.ordered_at),
    line_count: Number(r.line_count),
    total_quantity: Number(r.total_quantity),
    order_total: Number(r.order_total),
  }));
  const last = orders[orders.length - 1];
  const nextCursor = hasMore && last ? encodeCursor({ t: last.ordered_at, o: last.order_id }) : null;
  return { orders, next_cursor: nextCursor, limit: input.limit, scopedToOrg: orgId };
}

function normalizeTimestamp(v: string): string {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}

// --------------------------------------------------------- get_sales_summary
export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

export const GetSalesSummaryInput = z
  .object({
    group_by: z.enum(SUMMARY_GROUPS).describe("Aggregate totals by calendar month, product, or customer."),
    from: z.string().optional().describe("Inclusive start of ordered_at (ISO 8601 date or timestamp)."),
    to: z.string().optional().describe("Inclusive end of ordered_at (ISO 8601 date or timestamp)."),
    limit: z.number().int().min(1).max(1000).optional().default(100).describe("Max groups returned (1-1000, default 100)."),
  })
  .strict();

export const SummaryGroupSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    orders: z.number().int().min(0),
    units: z.number().int().min(0),
    revenue: z.number(),
  })
  .strict();

export const GetSalesSummaryOutput = z
  .object({
    group_by: z.enum(SUMMARY_GROUPS),
    totals: z.object({ orders: z.number().int().min(0), units: z.number().int().min(0), revenue: z.number() }).strict(),
    groups: z.array(SummaryGroupSchema),
    scopedToOrg: z.string(),
  })
  .strict();

export interface SalesSummaryParams { groupBy: SummaryGroup; from?: string; to?: string; limit: number; }

const SUMMARY_RANGE = "($2::date IS NULL OR o.ordered_at::date >= $2::date) AND ($3::date IS NULL OR o.ordered_at::date <= $3::date)";

const SUMMARY_SQL: Record<SummaryGroup, string> = {
  month: `SELECT to_char(date_trunc('month', o.ordered_at),'YYYY-MM') AS key, to_char(date_trunc('month', o.ordered_at),'YYYY-MM') AS label,
                 count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity),0)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
            FROM orders o JOIN order_items i USING (org_id,order_id)
           WHERE o.org_id=$1 AND ${SUMMARY_RANGE} GROUP BY 1,2 ORDER BY 1 LIMIT $4`,
  product: `SELECT p.product_id AS key, p.name AS label, count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity),0)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
              FROM orders o JOIN order_items i USING (org_id,order_id) JOIN products p USING (org_id,product_id)
             WHERE o.org_id=$1 AND ${SUMMARY_RANGE} GROUP BY p.product_id,p.name ORDER BY revenue DESC, p.product_id LIMIT $4`,
  customer: `SELECT cu.customer_id AS key, cu.name AS label, count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity),0)::int AS units, round(sum(i.quantity*i.unit_price),2)::float8 AS revenue
               FROM orders o JOIN order_items i USING (org_id,order_id) JOIN customers cu USING (org_id,customer_id)
              WHERE o.org_id=$1 AND ${SUMMARY_RANGE} GROUP BY cu.customer_id,cu.name ORDER BY revenue DESC, cu.customer_id LIMIT $4`,
};

const SUMMARY_TOTALS_SQL = `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity),0)::int AS units, coalesce(round(sum(i.quantity*i.unit_price),2),0)::float8 AS revenue
   FROM orders o JOIN order_items i USING (org_id,order_id)
  WHERE o.org_id=$1 AND ${SUMMARY_RANGE}`;

export async function getSalesSummary(db: Queryable, orgId: string, input: SalesSummaryParams) {
  const params = [orgId, input.from ?? null, input.to ?? null, input.limit];
  const grouped = await db.query(SUMMARY_SQL[input.groupBy], params);
  const totalsRes = await db.query(SUMMARY_TOTALS_SQL, [orgId, input.from ?? null, input.to ?? null]);
  const t = totalsRes.rows[0] ?? { orders: 0, units: 0, revenue: 0 };
  return {
    group_by: input.groupBy,
    totals: { orders: Number(t.orders), units: Number(t.units), revenue: Number(t.revenue) },
    groups: grouped.rows.map((r) => ({
      key: String(r.key),
      label: String(r.label),
      orders: Number(r.orders),
      units: Number(r.units),
      revenue: Number(r.revenue),
    })),
    scopedToOrg: orgId,
  };
}

// --------------------------------------------------------------- create_order
export const CreateOrderLine = z
  .object({
    product_id: z.string().min(1).max(200).describe("Product to order (must exist in your company)."),
    quantity: z.number().int().positive().max(1_000_000).describe("Units to order; positive integer."),
  })
  .strict();

export const CreateOrderInput = z
  .object({
    customer_id: z.string().min(1).max(200).describe("Existing customer in your company to bill."),
    items: z.array(CreateOrderLine).min(1).max(100).describe("Line items; at least one. Price is copied from the current product price."),
  })
  .strict();
// NOTE: no org_id / organization / user field; tenant comes ONLY from the verified token.

export const CreatedLineSchema = z
  .object({ line_no: z.number().int(), product_id: z.string(), quantity: z.number().int(), unit_price: z.number() })
  .strict();

export const CreateOrderOutput = z
  .object({
    order_id: z.string(),
    customer_id: z.string(),
    ordered_at: z.string(),
    org_id: z.string(),
    line_count: z.number().int(),
    total_quantity: z.number().int(),
    order_total: z.number(),
    items: z.array(CreatedLineSchema),
  })
  .strict();

/** Recoverable validation failure. Message is generic; no row data is included. */
export class OrderValidationError extends Error {
  constructor(public field: string, message: string) { super(message); this.name = "OrderValidationError"; }
}

export interface CreateOrderParams { customerId: string; items: Array<{ productId: string; quantity: number }>; }

/** Step 15: context for emitting events in the SAME transaction as the order. Verified; never from tool input. */
export interface CreateOrderEventContext { userId: string; requestId: string; }

/**
 * Atomic create_order. Runs INSIDE forTenant (caller's transaction). Validates + writes orders + order_items
 * in the SAME transaction; any error -> ROLLBACK (all-or-nothing). unit_price snapshot = current product price.
 * Unknown customer/product -> identical "not found" whether missing or another company's (RLS hides other orgs).
 *
 * Step 15 transactional outbox: when `eventCtx` is provided, `order.created` (+ `sales.threshold_reached` if
 * monthly sales crossed the company's sales_threshold) are written to `events_outbox` in the SAME transaction.
 * A rolled-back order never writes an event; a committed order's event can never be lost (drained to a Queue).
 */
export async function createOrder(db: TxQueryable, orgId: string, input: CreateOrderParams, eventCtx?: CreateOrderEventContext) {
  const customerId = input.customerId;
  const items = input.items;
  if (!customerId) throw new OrderValidationError("customer_id", "customer not found");
  if (!Array.isArray(items) || items.length === 0) throw new OrderValidationError("items", "at least one line item is required");
  for (const line of items) {
    if (!line.productId) throw new OrderValidationError("product_id", "product not found");
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new OrderValidationError("quantity", "quantity must be a positive integer");
  }

  // customer must exist in caller's company; identical not-found for missing vs other-tenant
  const cust = await db.query(`SELECT 1 AS ok FROM customers WHERE org_id=$1 AND customer_id=$2`, [orgId, customerId]);
  if (cust.rows.length === 0) throw new OrderValidationError("customer_id", "customer not found");

  // products must exist in caller's company; capture current price snapshot
  const productIds = [...new Set(items.map((i) => i.productId))];
  const prods = await db.query(
    `SELECT product_id, unit_price::float8 AS unit_price FROM products WHERE org_id=$1 AND product_id = ANY($2::text[])`,
    [orgId, productIds],
  );
  const priceById = new Map<string, number>();
  for (const row of prods.rows as Array<{ product_id: string; unit_price: number }>) priceById.set(row.product_id, Number(row.unit_price));
  for (const line of items) {
    if (!priceById.has(line.productId)) throw new OrderValidationError("product_id", "product not found");
  }

  const orderId = `ord_${crypto.randomUUID()}`;
  const orderedAt = new Date().toISOString();

  await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,$3,$4)`, [orgId, orderId, customerId, orderedAt]);

  const createdLines: Array<{ line_no: number; product_id: string; quantity: number; unit_price: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const line = items[i];
    const price = priceById.get(line.productId)!;
    const lineNo = i + 1;
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6)`,
      [orgId, orderId, lineNo, line.productId, line.quantity, price],
    );
    createdLines.push({ line_no: lineNo, product_id: line.productId, quantity: line.quantity, unit_price: price });
  }

  const totalQuantity = createdLines.reduce((s, l) => s + l.quantity, 0);
  const orderTotal = Math.round(createdLines.reduce((s, l) => s + l.quantity * l.unit_price, 0) * 100) / 100;

  // Step 15: transactional outbox. Same transaction as the order. No event if this transaction rolls back.
  if (eventCtx) {
    const custName = await db.query(`SELECT name FROM customers WHERE org_id=$1 AND customer_id=$2`, [orgId, customerId]);
    const customerName = custName.rows.length > 0 ? String(custName.rows[0].name ?? "") : "";
    const envelope = { orgId, userId: eventCtx.userId, requestId: eventCtx.requestId };
    // order.created: small actionable payload; order id + total + customer NAME only; never full personal data.
    await enqueueOutbox(db, orgId, {
      eventId: orderCreatedEventId(orgId, orderId),
      name: ORDER_CREATED,
      timestamp: orderedAt,
      data: { order_id: orderId, total: orderTotal, customer_name: customerName },
      cursor: null,
    }, envelope);

    // sales.threshold_reached: once per company per month when month-to-date total crosses sales_threshold.
    const threshold = await salesThresholdFor(db, orgId);
    if (threshold > 0) {
      const month = orderedAt.slice(0, 7); // YYYY-MM
      const mtd = await monthToDateTotal(db, orgId, month);
      // `mtd` includes this order. Only emit when it moved sales from below the target to at/above it.
      const previousMtd = mtd - orderTotal;
      if (previousMtd < threshold && mtd >= threshold) {
        await enqueueOutbox(db, orgId, {
          eventId: thresholdEventId(orgId, month, threshold),
          name: SALES_THRESHOLD_REACHED,
          timestamp: new Date().toISOString(),
          data: { month, total: Math.round(mtd * 100) / 100, threshold },
          cursor: null,
        }, envelope);
      }
    }
  }

  return {
    order_id: orderId,
    customer_id: customerId,
    ordered_at: orderedAt,
    org_id: orgId,
    line_count: createdLines.length,
    total_quantity: totalQuantity,
    order_total: orderTotal,
    items: createdLines,
  };
}

/** Company monthly sales target (company_settings.sales_threshold); 0 disables sales.threshold_reached. */
async function salesThresholdFor(db: TxQueryable, orgId: string): Promise<number> {
  const res = await db.query(`SELECT sales_threshold::float8 AS t FROM company_settings WHERE org_id=$1`, [orgId]);
  const t = res.rows.length > 0 ? Number(res.rows[0].t) : 0;
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/** Month-to-date total for the company in `month` (YYYY-MM), read AFTER inserting this order in the same txn. */
async function monthToDateTotal(db: TxQueryable, orgId: string, month: string): Promise<number> {
  const res = await db.query(
    `SELECT COALESCE(sum(i.quantity*i.unit_price),0)::float8 AS total
       FROM orders o JOIN order_items i USING (org_id,order_id)
      WHERE o.org_id=$1 AND to_char(date_trunc('month', o.ordered_at),'YYYY-MM')=$2`,
    [orgId, month],
  );
  return Number(res.rows[0]?.total ?? 0);
}

// --------------------------------------------------------------- MCP wiring --
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE_CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const PASSTHROUGH = z.object({}).passthrough();

export type SalesCaller = Pick<Caller, "orgId" | "userId">;

/** Connection source for tools: a pre-connected client (tests) OR a production factory (Hyperdrive). */
export type ToolDbSource = { db?: SqlClient; connect?: ConnectionFactory } | SqlClient;

function asSource(source: ToolDbSource): { db?: SqlClient; connect?: ConnectionFactory } {
  // `any`: runtime discrimination between a bare SqlClient and an explicit {db|connect} wrapper.
  const s = source as any;
  if (s && typeof s.query === "function") return { db: s as SqlClient };
  return { db: s?.db, connect: s?.connect };
}

/** Uniform error result: clear + recoverable; NEVER includes row data, SQL, secrets, or which tenant exists. */
function toolError(text: string) { return { content: [{ type: "text" as const, text }], isError: true as const }; }

/**
 * Step 15 event publishing hooks (optional; back-compat). When `queue` (EVENT_QUEUE producer) is provided AND a
 * `connect` factory exists, `create_order` drains its just-committed outbox rows to the Queue AFTER COMMIT.
 * `schedule` (e.g. `execCtx.waitUntil`) keeps the drain off the tool's critical path; otherwise it is awaited.
 * With no `queue`, events remain durable in `events_outbox` for a later explicit drain (`scheduled` / `drainOutbox`).
 */
export interface EventPublishHooks {
  queue?: EventQueue;
  schedule?: (task: Promise<unknown>) => void;
}

// org_id is taken from the VERIFIED caller; NO organization/user IDs are accepted as tool input.
export function registerSalesTools(server: McpServer, source: ToolDbSource, caller: SalesCaller, eventPublish?: EventPublishHooks): void {
  const orgId = caller.orgId; // from verified token only
  const conn = asSource(source);
  const ctx = () => ({ orgId, db: conn.db, connect: conn.connect });

  server.registerTool("describe_schema", {
    title: "Describe sales schema",
    description: "Read-only: tables, columns, primary/foreign keys, unique + check constraints, row counts for the caller's company. No org/user IDs; no SQL.",
    inputSchema: z.object({ includeStaging: z.boolean().optional().default(true) }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async ({ includeStaging }) => {
    try {
      const result = await forTenant(ctx(), (db) => describeSchema(db, orgId, includeStaging));
      return { content: [{ type: "text" as const, text: `Described ${result.tables.length} table(s).` }], structuredContent: result as unknown as Record<string, unknown> };
    } catch { return toolError("Could not describe schema. Retry later."); }
  });

  server.registerTool("answer_business_question", {
    title: "Answer business question",
    description: `Read-only: one of ${QUESTIONS.length} fixed, parameterized, org-scoped questions. No arbitrary SQL. No org/user IDs accepted.`,
    inputSchema: z.object({
      question: z.enum(QUESTIONS),
      from: z.string().optional(), to: z.string().optional(),
      limit: z.number().int().positive().max(1000).optional().default(20),
    }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async (args) => {
    try {
      const result = await forTenant(ctx(), (db) => answerBusinessQuestion(db, orgId, args as QuestionInput));
      return { content: [{ type: "text" as const, text: `Answered ${result.question}.` }], structuredContent: result as unknown as Record<string, unknown> };
    } catch { return toolError("Could not answer question. Retry later."); }
  });

  server.registerTool("compare_designs", {
    title: "Compare flat vs normalized",
    description: "Read-only: same question against staging.flat_sales vs normalized tables; shows anomalies. No org/user IDs; no SQL.",
    inputSchema: z.object({ comparison: z.enum(COMPARISONS).optional().default("customer_details") }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async ({ comparison }) => {
    try {
      const result = await forTenant(ctx(), (db) => compareDesigns(db, orgId, comparison));
      return { content: [{ type: "text" as const, text: result.finding }], structuredContent: result as unknown as Record<string, unknown> };
    } catch { return toolError("Could not compare designs. Retry later."); }
  });

  registerAppTool(server, "list_orders", {
    title: "List orders",
    description:
      "Read-only: list the caller's orders, newest first, with per-order line counts and totals. " +
      "Filters: customer_id, product_id, from/to (ordered_at range). Cursor pagination: pass `cursor` from a previous `next_cursor`; `limit` 1-100 (default 20). " +
      "No org/user IDs accepted; tenant comes only from the verified token.",
    inputSchema: ListOrdersInput, outputSchema: ListOrdersOutput, annotations: READ_ONLY, _meta: { ui: { resourceUri: "ui://orders-table" } },
  }, async (args) => {
    try {
      const result = await forTenant(ctx(), (db) =>
        listOrders(db, orgId, {
          customerId: args.customer_id,
          productId: args.product_id,
          from: args.from,
          to: args.to,
          limit: args.limit ?? LIST_ORDERS_DEFAULT_LIMIT,
          cursor: args.cursor,
        }),
      );
      return { content: [{ type: "text" as const, text: `${result.orders.length} order(s)${result.next_cursor ? "; more available (use next_cursor)" : ""}.` }], structuredContent: result };
    } catch (e) {
      if (e instanceof InvalidCursorError) return toolError(e.message);
      return toolError("Could not list orders. Retry later.");
    }
  });

  registerAppTool(server, "get_sales_summary", {
    title: "Sales summary",
    description:
      "Read-only: aggregate sales totals for the caller's company. group_by = month | product | customer; optional from/to date range; " +
      "returns totals + per-group revenue/orders/units (not individual orders) to fit context. No org/user IDs accepted.",
    inputSchema: GetSalesSummaryInput, outputSchema: GetSalesSummaryOutput, annotations: READ_ONLY, _meta: { ui: { resourceUri: "ui://sales-chart" } },
  }, async (args) => {
    try {
      const result = await forTenant(ctx(), (db) =>
        getSalesSummary(db, orgId, { groupBy: args.group_by, from: args.from, to: args.to, limit: args.limit ?? 100 }),
      );
      return { content: [{ type: "text" as const, text: `Summary by ${result.group_by}: ${result.groups.length} group(s).` }], structuredContent: result };
    } catch { return toolError("Could not compute sales summary. Retry later."); }
  });

  registerAppTool(server, "create_order", {
    title: "Create order",
    description:
      "Create one order for the caller's company in a single all-or-nothing transaction. " +
      "Required: customer_id (existing customer) and items[] (product_id + positive integer quantity). " +
      "The current product price is copied into unit_price. Unknown customer/product or invalid quantity -> clear recoverable error and NOTHING is written. " +
      "No org/user IDs accepted; tenant comes only from the verified token.",
    inputSchema: CreateOrderInput, outputSchema: CreateOrderOutput, annotations: WRITE_CREATE, _meta: { ui: { resourceUri: "ui://order-form" } },
  }, async (args) => {
    try {
      const eventCtx = { userId: caller.userId, requestId: `req_${crypto.randomUUID()}` };
      const result = await forTenant(ctx(), (db) =>
        createOrder(db, orgId, {
          customerId: args.customer_id,
          items: args.items.map((l) => ({ productId: l.product_id, quantity: l.quantity })),
        }, eventCtx),
      );
      // NOTE: publishing happens AFTER COMMIT, decoupled from this tool call. `forTenant` has committed; the outbox
      // row is durable. We do NOT publish inside the transaction. A slow/failed send can never block or fail the
      // tool, and a later drain retries because `drainOutbox` leaves `published_at` NULL on failure (idempotent).
      // SAFE LOCATION for `drainOutbox`: here -- after COMMIT, before returning; off critical path via `schedule`
      // (`ctx.waitUntil`). Never inside `forTenant`; never before COMMIT.
      const eventQueue = eventPublish?.queue;
      const connect = conn.connect;
      if (eventQueue && connect) {
        const drained: Promise<unknown> = drainOutbox({ connect, queue: eventQueue, orgId })
          .then(() => undefined)
          .catch(() => undefined); // drainOutbox already isolates per-row; guard connect/read too; events stay recoverable
        if (eventPublish?.schedule) eventPublish.schedule(drained); // execCtx.waitUntil: don't slow the tool
        else await drained;                                         // explicit drain; still never throws into the tool
      }
      return { content: [{ type: "text" as const, text: `Created order ${result.order_id} (${result.line_count} line(s), total ${result.order_total}).` }], structuredContent: result };
    } catch (e) {
      if (e instanceof OrderValidationError) return toolError(`${e.field}: ${e.message}`); // recoverable; no row data
      return toolError("Could not create order; no changes were made. Retry later."); // nothing persisted (rollback; no event)
    }
  });
}

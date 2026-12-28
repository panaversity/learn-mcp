// Step 05 sales tools. Every query is FIXED SQL written & reviewed; the model picks WHICH
// question and fills typed params; values are passed SEPARATELY from SQL ($1..$n) -> no SQL injection;
// no model-supplied SQL. $1 is always caller org_id from the VERIFIED token, never a tool argument.
// Read-only. No writes. Tenant-scoped. org_id in every key/FK. (Phase 2)
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "../auth/caller.js";

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

// ------------------------------------------------------------------ schema ----
export const SALES_TABLES = ["categories", "products", "customers", "orders", "order_items"] as const;
export const STAGING_TABLES = ["staging.flat_sales"] as const;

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
  const out: any[] = [];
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
    // row count scoped to caller org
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

// Strict `YYYY-MM-DD` calendar-date validation for optional `from`/`to`.
// Values are still passed to Postgres as bound `$2::date`/`$3::date`; SQL is unchanged; no tenant change.
const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;
function isValidCalendarDate(value: string): boolean {
  if (!YYYY_MM_DD.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  // `new Date(0)` + `setUTCFullYear` avoids `Date.UTC` mapping years 0-99 onto 1900-1999.
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  dt.setUTCHours(0, 0, 0, 0);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function assertValidDateParam(name: string, value: string | undefined): void {
  if (value === undefined) return;
  if (!isValidCalendarDate(value)) throw new Error(`${name} must be a valid calendar date in YYYY-MM-DD format`);
}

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
  assertValidDateParam("from", input.from);
  assertValidDateParam("to", input.to);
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

// --------------------------------------------------------------- MCP wiring --
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const PASSTHROUGH = z.object({}).passthrough();

export type SalesCaller = Pick<Caller, "orgId">;

// org_id is taken from the VERIFIED caller; NO organization/user IDs are accepted as tool input.
export function registerSalesTools(server: McpServer, db: Queryable, caller: SalesCaller): void {
  const orgId = caller.orgId;

  server.registerTool("describe_schema", {
    title: "Describe sales schema",
    description: "Read-only: tables, columns, primary/foreign keys, unique + check constraints, row counts for the caller's company. No org/user IDs; no SQL.",
    inputSchema: z.object({ includeStaging: z.boolean().optional().default(true) }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async ({ includeStaging }) => {
    const result = await describeSchema(db, orgId, includeStaging);
    return { content: [{ type: "text" as const, text: `Described ${result.tables.length} table(s).` }], structuredContent: result as unknown as Record<string, unknown> };
  });

  server.registerTool("answer_business_question", {
    title: "Answer business question",
    description: `Read-only: one of ${QUESTIONS.length} fixed, parameterized, org-scoped questions. No arbitrary SQL. No org/user IDs accepted.`,
    inputSchema: z.object({
      question: z.enum(QUESTIONS),
      from: z.iso.date().optional(), to: z.iso.date().optional(),
      limit: z.number().int().positive().max(1000).optional().default(20),
    }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async (args) => {
    const result = await answerBusinessQuestion(db, orgId, args as QuestionInput);
    return { content: [{ type: "text" as const, text: `Answered ${result.question}.` }], structuredContent: result as unknown as Record<string, unknown> };
  });

  server.registerTool("compare_designs", {
    title: "Compare flat vs normalized",
    description: "Read-only: same question against staging.flat_sales vs normalized tables; shows anomalies. No org/user IDs; no SQL.",
    inputSchema: z.object({ comparison: z.enum(COMPARISONS).optional().default("customer_details") }).strict(),
    outputSchema: PASSTHROUGH, annotations: READ_ONLY,
  }, async ({ comparison }) => {
    const result = await compareDesigns(db, orgId, comparison);
    return { content: [{ type: "text" as const, text: result.finding }], structuredContent: result as unknown as Record<string, unknown> };
  });
}

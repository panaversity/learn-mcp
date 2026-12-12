import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantPrincipal } from "./tenant";
import { withPostgresClient } from "./postgres";

const YEAR_SCHEMA = z.object({
  year: z.number().int().min(2000).max(2100).default(2025)
}).strict();

const BUSINESS_QUESTIONS = [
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

const businessQuestionSchema = z.enum(BUSINESS_QUESTIONS);
type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

const BUSINESS_QUERIES: Record<BusinessQuestion, string> = {
  monthly_revenue: `
    SELECT to_char(date_trunc('month', o.ordered_at), 'YYYY-MM') AS month,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
    WHERE o.org_id = $1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY date_trunc('month', o.ordered_at) ORDER BY month`,
  top_products: `
    SELECT p.name AS product, sum(i.quantity)::bigint AS units_sold,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
    JOIN public.products p USING (org_id, product_id)
    WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY p.name ORDER BY units_sold DESC, product LIMIT 10`,
  sales_by_category: `
    SELECT c.name AS category, sum(i.quantity)::bigint AS units_sold,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.orders o JOIN public.order_items i USING (org_id, order_id)
    JOIN public.products p USING (org_id, product_id) JOIN public.categories c USING (org_id, category_id)
    WHERE o.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY c.name ORDER BY revenue DESC, category`,
  top_customers: `
    SELECT c.full_name AS customer, count(DISTINCT o.order_id)::bigint AS orders,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.customers c JOIN public.orders o USING (org_id, customer_id)
    JOIN public.order_items i USING (org_id, order_id)
    WHERE c.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY c.customer_id, c.full_name ORDER BY revenue DESC, customer LIMIT 10`,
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
};

const TABLE_NAMES = ["customers", "categories", "products", "orders", "order_items", "flat_sales"] as const;
const COMPARE_QUESTIONS = ["monthly_revenue", "top_products", "sales_by_category", "top_customers", "customer_city_conflicts"] as const;
type CompareQuestion = typeof COMPARE_QUESTIONS[number];

const FLAT_LINES = `
  WITH flat_lines AS (
    SELECT s.org_id, s.order_id, s.order_date, s.customer_name, s.customer_email, s.customer_city,
           trim(p.product) AS product, trim(c.category) AS category,
           trim(q.quantity)::integer AS quantity, trim(price.price)::numeric(12,2) AS unit_price
    FROM staging.flat_sales s
    CROSS JOIN LATERAL unnest(string_to_array(s.product_name, ', ')) WITH ORDINALITY p(product, ordinality)
    CROSS JOIN LATERAL unnest(string_to_array(s.category_name, ', ')) WITH ORDINALITY c(category, ordinality)
    CROSS JOIN LATERAL unnest(string_to_array(s.quantity, ', ')) WITH ORDINALITY q(quantity, ordinality)
    CROSS JOIN LATERAL unnest(string_to_array(s.unit_price, ', ')) WITH ORDINALITY price(price, ordinality)
    WHERE s.org_id=$1 AND p.ordinality=c.ordinality AND p.ordinality=q.ordinality AND p.ordinality=price.ordinality
  )`;

const FLAT_COMPARE_QUERIES: Record<CompareQuestion, string> = {
  monthly_revenue: `${FLAT_LINES}
    SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
           sum(quantity * unit_price)::numeric(14,2) AS revenue
    FROM flat_lines WHERE order_date >= make_date($2,1,1) AND order_date < make_date($2+1,1,1)
    GROUP BY date_trunc('month', order_date) ORDER BY month`,
  top_products: `${FLAT_LINES}
    SELECT product, sum(quantity)::bigint AS units_sold, sum(quantity * unit_price)::numeric(14,2) AS revenue
    FROM flat_lines WHERE order_date >= make_date($2,1,1) AND order_date < make_date($2+1,1,1)
    GROUP BY product ORDER BY units_sold DESC, product LIMIT 10`,
  sales_by_category: `${FLAT_LINES}
    SELECT lower(category) AS category, sum(quantity)::bigint AS units_sold, sum(quantity * unit_price)::numeric(14,2) AS revenue
    FROM flat_lines WHERE order_date >= make_date($2,1,1) AND order_date < make_date($2+1,1,1)
    GROUP BY lower(category) ORDER BY revenue DESC, category`,
  top_customers: `${FLAT_LINES}
    SELECT customer_email, min(customer_name) AS customer, count(DISTINCT order_id)::bigint AS orders,
           sum(quantity * unit_price)::numeric(14,2) AS revenue
    FROM flat_lines WHERE order_date >= make_date($2,1,1) AND order_date < make_date($2+1,1,1)
    GROUP BY customer_email ORDER BY revenue DESC, customer_email LIMIT 10`,
  customer_city_conflicts: `${FLAT_LINES}
    SELECT customer_email, count(DISTINCT customer_city)::bigint AS city_versions
    FROM flat_lines GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1
    ORDER BY customer_email`
};

const NORMALIZED_COMPARE_QUERIES: Record<CompareQuestion, string> = {
  monthly_revenue: BUSINESS_QUERIES.monthly_revenue,
  top_products: BUSINESS_QUERIES.top_products,
  sales_by_category: BUSINESS_QUERIES.sales_by_category,
  top_customers: `
    SELECT c.email AS customer_email, min(c.full_name) AS customer,
           count(DISTINCT o.order_id)::bigint AS orders,
           sum(i.quantity * i.unit_price)::numeric(14,2) AS revenue
    FROM public.customers c JOIN public.orders o USING (org_id, customer_id)
    JOIN public.order_items i USING (org_id, order_id)
    WHERE c.org_id=$1 AND o.ordered_at >= make_date($2,1,1) AND o.ordered_at < make_date($2+1,1,1)
    GROUP BY c.email ORDER BY revenue DESC, customer_email LIMIT 10`,
  customer_city_conflicts: `
    SELECT email AS customer_email, count(DISTINCT city)::bigint AS city_versions
    FROM public.customers WHERE org_id=$1 GROUP BY email HAVING count(DISTINCT city) > 1
    ORDER BY email`
};

const compareInput = z.object({
  question: z.enum(COMPARE_QUESTIONS).describe("One fixed sales question to compute from both designs."),
  year: z.number().int().min(2000).max(2100).default(2025).describe("Calendar year for the sales comparison.")
}).strict();

const queryRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

function jsonRows(rows: Record<string, unknown>[]): z.infer<typeof queryRowSchema>[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
    if (value instanceof Date) return [key, value.toISOString()];
    if (typeof value === "bigint") return [key, Number(value)];
    if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) return [key, Number(value)];
    return [key, value === null || typeof value === "string" || typeof value === "number" ? value : String(value)];
  })));
}

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function renderRows(rows: Record<string, string | number | null>[]): string {
  if (rows.length === 0) return "No rows.";
  return rows.map((row, index) => (index + 1) + ". " + JSON.stringify(row)).join("\n");
}

export function registerSalesTools(server: McpServer, principal: TenantPrincipal, databaseUrl: string | undefined) {
  server.registerTool("describe_schema", {
    title: "Describe sales schema",
    description: "Describe the sales tables, columns, primary keys, unique keys and foreign keys without returning sales records. Use when the user asks how the sales data is structured or how tables relate. This server restricts results to its documented sales tables; company identity comes from the signed-in connection.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ scope: z.literal("verified signed-in company"), tables: z.array(z.object({ schema: z.string(), table: z.string(), column: z.string(), dataType: z.string(), nullable: z.boolean() })), keys: z.array(z.object({ schema: z.string(), table: z.string(), constraint: z.string(), kind: z.string(), column: z.string(), referencedTable: z.string().nullable(), referencedColumn: z.string().nullable() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false }
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Set DATABASE_URL for this Worker.");
    try {
      const result = await withPostgresClient(databaseUrl, async (client) => {
        const [columns, keys] = await Promise.all([
          client.query(`SELECT table_schema AS "schema", table_name AS "table", column_name AS "column", data_type AS "dataType", is_nullable='YES' AS nullable
                        FROM information_schema.columns
                        WHERE (table_schema='public' AND table_name = ANY($1::text[])) OR (table_schema='staging' AND table_name='flat_sales')
                        ORDER BY table_schema, table_name, ordinal_position`, [TABLE_NAMES]),
          client.query(`SELECT table_ns.nspname AS "schema", table_rel.relname AS "table", con.conname AS "constraint",
                               CASE con.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'f' THEN 'FOREIGN KEY' ELSE 'UNIQUE' END AS kind,
                               local_att.attname AS "column", ref_rel.relname AS "referencedTable", ref_att.attname AS "referencedColumn"
                        FROM pg_catalog.pg_constraint con
                        JOIN pg_catalog.pg_class table_rel ON table_rel.oid=con.conrelid
                        JOIN pg_catalog.pg_namespace table_ns ON table_ns.oid=table_rel.relnamespace
                        JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS local_key(attnum, pos) ON true
                        JOIN pg_catalog.pg_attribute local_att ON local_att.attrelid=table_rel.oid AND local_att.attnum=local_key.attnum
                        LEFT JOIN pg_catalog.pg_class ref_rel ON ref_rel.oid=con.confrelid
                        LEFT JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS ref_key(attnum, pos) ON ref_key.pos=local_key.pos
                        LEFT JOIN pg_catalog.pg_attribute ref_att ON ref_att.attrelid=ref_rel.oid AND ref_att.attnum=ref_key.attnum
                        WHERE ((table_ns.nspname='public' AND table_rel.relname = ANY($1::text[])) OR (table_ns.nspname='staging' AND table_rel.relname='flat_sales'))
                          AND con.contype IN ('p','f','u')
                        ORDER BY table_ns.nspname, table_rel.relname, con.conname, local_key.pos`, [TABLE_NAMES])
        ]);
        return { tables: columns.rows, keys: keys.rows };
      });
      const scoped = { scope: "verified signed-in company" as const, ...result };
      const tableNames = [...new Set(scoped.tables.map((column) => column.schema + "." + column.table))];
      const tableDetails = tableNames.map((tableName) => {
        const tableColumns = scoped.tables.filter((column) => column.schema + "." + column.table === tableName);
        const tableKeys = scoped.keys.filter((key) => key.schema + "." + key.table === tableName);
        const keyGroups = new Map<string, typeof tableKeys>();
        for (const key of tableKeys) {
          keyGroups.set(key.constraint, [...(keyGroups.get(key.constraint) ?? []), key]);
        }
        const columnsText = tableColumns.map((column) =>
          column.column + " " + column.dataType + (column.nullable ? " nullable" : " NOT NULL")
        ).join("; ");
        const keysText = [...keyGroups.values()].map((group) => {
          const first = group[0]!;
          const localColumns = group.map((key) => key.column).join(", ");
          if (first.kind === "FOREIGN KEY") {
            return "FOREIGN KEY (" + localColumns + ") -> " + first.referencedTable + " (" +
              group.map((key) => key.referencedColumn).join(", ") + ")";
          }
          return first.kind + " (" + localColumns + ")";
        }).join("; ");
        return tableName + "\n  Columns: " + columnsText + "\n  Keys: " + (keysText || "none");
      });
      const description = "Schema catalog (shared structure; sales records are queried by the verified signed-in company). " +
        scoped.tables.length + " columns across " + tableNames.length + " tables.\n\n" + tableDetails.join("\n\n");
      return { content: [{ type: "text", text: description }], structuredContent: scoped };
    } catch (error) {
      console.error("describe_schema failed", error);
      return toolError("Could not read the sales schema right now. Try again shortly.");
    }
  });

  server.registerTool("answer_business_question", {
    title: "Answer a sales question",
    description: "Answer one of ten named, prewritten sales questions using the signed-in company's normalized data. Use when the user asks for a sales metric or ranking. Choose the closest question enum and year; this tool does not accept SQL or company identifiers.",
    inputSchema: z.object({ question: businessQuestionSchema.describe("The named business question to answer."), ...YEAR_SCHEMA.shape }).strict(),
    outputSchema: z.object({ question: businessQuestionSchema, year: z.number(), rows: z.array(queryRowSchema) }),
    annotations: { readOnlyHint: true, destructiveHint: false }
  }, async ({ question, year }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Set DATABASE_URL for this Worker.");
    try {
      const rows = await withPostgresClient(databaseUrl, async (client) =>
        (await client.query(BUSINESS_QUERIES[question], [principal.orgId, year])).rows
      );
      const result = { question, year, rows: jsonRows(rows) };
      const summary = question + " for " + year + ": " + result.rows.length + " result row(s).";
      return { content: [{ type: "text", text: summary + "\n" + renderRows(result.rows) }], structuredContent: result };
    } catch (error) {
      console.error(`answer_business_question (${question}) failed`, error);
      return toolError("Could not query this company's sales right now. Try again shortly.");
    }
  });

  server.registerTool("compare_designs", {
    title: "Compare flat and normalized sales",
    description: "Run one supported sales question against the staged spreadsheet and normalized tables for the signed-in company, then report row differences and flat-data quality anomalies. Use when the user asks how normalization changed results or wants to inspect spreadsheet problems. The query is selected from a fixed allowlist; SQL and company IDs are never accepted as input.",
    inputSchema: compareInput,
    outputSchema: z.object({ question: z.enum(COMPARE_QUESTIONS), year: z.number(), equal: z.boolean(), flatRows: z.array(queryRowSchema), normalizedRows: z.array(queryRowSchema), differences: z.array(z.object({ side: z.enum(["flat_only", "normalized_only"]), row: queryRowSchema })), anomalies: z.object({ multiValueRows: z.number(), repeatedCustomerCopies: z.number(), cityConflicts: z.number() }) }),
    annotations: { readOnlyHint: true, destructiveHint: false }
  }, async ({ question, year }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Set DATABASE_URL for this Worker.");
    try {
      const comparison = await withPostgresClient(databaseUrl, async (client) => {
        const [flat, normalized, anomalyResult] = await Promise.all([
          client.query(FLAT_COMPARE_QUERIES[question], [principal.orgId, year]),
          client.query(NORMALIZED_COMPARE_QUERIES[question], [principal.orgId, year]),
          client.query(`SELECT count(*) FILTER (WHERE position(',' IN product_name)>0 OR position(',' IN category_name)>0 OR position(',' IN quantity)>0 OR position(',' IN unit_price)>0)::int AS "multiValueRows",
                              greatest(count(*) - count(DISTINCT customer_email),0)::int AS "repeatedCustomerCopies",
                              (SELECT count(*)::int FROM (SELECT customer_email FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_email HAVING count(DISTINCT customer_city)>1) conflicts) AS "cityConflicts"
                       FROM staging.flat_sales WHERE org_id=$1`, [principal.orgId])
        ]);
        return { flat: jsonRows(flat.rows), normalized: jsonRows(normalized.rows), anomalies: anomalyResult.rows[0] };
      });
      const flatKeys = new Set(comparison.flat.map((row) => JSON.stringify(row)));
      const normalizedKeys = new Set(comparison.normalized.map((row) => JSON.stringify(row)));
      const differences = [
        ...comparison.flat.filter((row) => !normalizedKeys.has(JSON.stringify(row))).map((row) => ({ side: "flat_only" as const, row })),
        ...comparison.normalized.filter((row) => !flatKeys.has(JSON.stringify(row))).map((row) => ({ side: "normalized_only" as const, row }))
      ];
      const result = { question, year, equal: differences.length === 0, flatRows: comparison.flat, normalizedRows: comparison.normalized, differences, anomalies: comparison.anomalies };
      const summary = question + " comparison for " + year + ": " + differences.length +
        " differing row(s); anomalies: " + JSON.stringify(result.anomalies) + ".";
      const details = [
        "Flat result rows:\n" + renderRows(result.flatRows),
        "Normalized result rows:\n" + renderRows(result.normalizedRows),
        "Differences:\n" + (result.differences.length ? renderRows(result.differences.map((item) => ({
          side: item.side,
          ...item.row
        }))) : "No differences.")
      ].join("\n\n");
      return { content: [{ type: "text", text: summary + "\n\n" + details }], structuredContent: result };
    } catch (error) {
      console.error(`compare_designs (${question}) failed`, error);
      return toolError("Could not compare the sales designs right now. Confirm this company has been seeded, then try again.");
    }
  });
}

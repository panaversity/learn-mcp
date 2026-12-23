import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { env } from "cloudflare:workers";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { readScope, writeScope } from "./scopes";
import { confirmDestructiveAction, type ConfirmationCodec } from "./confirmations";
import { untrusted } from "./untrusted";
import {
  type BusinessQuestion,
  LIST_ORDERS_SQL,
  NORMALIZED_SUMMARY_SQL,
  SUMMARY_BACKED_QUESTIONS,
  YEAR_ONLY_BUSINESS_QUERIES,
  YEAR_SCHEMA,
  businessQuestionSchema,
  decodeOrderCursor,
  encodeOrderCursor,
  escapeLikePattern,
  isoDateSchema,
  jsonRows,
  queryRowSchema,
  resolveSummaryRange,
  summaryGroupBySchema,
  yearBounds
} from "./sales-queries";
import { listCompanyMembers, makeTenantEnvelope, type TenantEnvelope, type ToolTenantContext } from "./tenant";
import { getCompanySettings, type SettingsKv } from "./company-settings";
import { getCompanyPlaybook } from "./company-playbook";
import { checkAiLimit, checkWriteLimit } from "./user-state";
import { dispatchOutboxEvents, recordOrderEvents } from "./event-outbox";
import { WIDGET_URIS } from "./widgets.generated";

const TABLE_NAMES = ["customers", "categories", "products", "orders", "order_items", "flat_sales"] as const;
const COMPARE_QUESTIONS = ["monthly_revenue", "top_products", "sales_by_category", "top_customers", "customer_city_conflicts"] as const;
type CompareQuestion = typeof COMPARE_QUESTIONS[number];

function asEmbedding(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 1024) return null;
  if (!value.every((item) => typeof item === "number")) return null;
  return value as number[];
}

function embeddingFromAiResult(result: unknown): number[] | null {
  if (!result || typeof result !== "object") return null;
  const value = result as { data?: unknown; response?: unknown };
  for (const candidate of [value.data, value.response, result]) {
    const direct = asEmbedding(candidate);
    if (direct) return direct;
    if (Array.isArray(candidate)) {
      const first = asEmbedding(candidate[0]);
      if (first) return first;
    }
  }
  return null;
}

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

const EXTRA_NORMALIZED_COMPARE_QUERIES = {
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
} as const;

const compareInput = z.object({
  question: z.enum(COMPARE_QUESTIONS).describe("One fixed sales question to compute from both designs."),
  year: z.number().int().min(2000).max(2100).default(2025).describe("Calendar year for the sales comparison.")
}).strict();

const listOrdersInput = z.object({
  fromDate: isoDateSchema.optional().describe("Inclusive start order date (YYYY-MM-DD)."),
  toDate: isoDateSchema.optional().describe("Inclusive end order date (YYYY-MM-DD)."),
  customer: z.string().trim().min(1).max(120).optional().describe("Filter by customer ID, email, or name substring."),
  product: z.string().trim().min(1).max(120).optional().describe("Filter to orders containing a matching product ID or name substring."),
  limit: z.number().int().min(1).max(50).default(20).describe("Maximum orders per page (1 to 50)."),
  cursor: z.string().trim().min(1).max(256).optional().describe("Opaque nextCursor from a previous list_orders response.")
}).strict();

const orderSummarySchema = z.object({
  orderId: z.string(),
  orderedAt: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  lineCount: z.number(),
  totalUnits: z.number(),
  totalAmount: z.number()
});

const getSalesSummaryInput = z.object({
  groupBy: summaryGroupBySchema.describe("Dimension to summarize by: month, product, or customer."),
  year: z.number().int().min(2000).max(2100).optional().describe("Calendar year to summarize (defaults to 2025 if fromDate/toDate are omitted)."),
  fromDate: isoDateSchema.optional().describe("Inclusive start date (YYYY-MM-DD); omit year when specifying dates."),
  toDate: isoDateSchema.optional().describe("Inclusive end date (YYYY-MM-DD); omit year when specifying dates."),
  limit: z.number().int().min(1).max(50).default(20).describe("Maximum summary rows to return (1 to 50).")
}).strict();

const getSalesKpisInput = z.object({
  year: z.number().int().min(2000).max(2100).optional().describe("Calendar year to score (defaults to 2025 if fromDate/toDate are omitted)."),
  fromDate: isoDateSchema.optional().describe("Inclusive start date (YYYY-MM-DD); omit year when specifying dates."),
  toDate: isoDateSchema.optional().describe("Inclusive end date (YYYY-MM-DD); omit year when specifying dates.")
}).strict();

const kpiTotalsSchema = z.object({
  orderCount: z.number(),
  unitsSold: z.number(),
  totalRevenue: z.number()
});

const createOrderItemSchema = z.object({
  productId: z.string().trim().min(1).max(128).describe("Product ID from this company's products table."),
  quantity: z.number().int().min(1).max(10000).describe("Positive integer quantity (1 to 10,000).")
}).strict();

export const createOrderInput = z.object({
  customerId: z.string().trim().min(1).max(128).describe("Customer ID from this company's customers table."),
  orderedAt: isoDateSchema.optional().describe("Order date in YYYY-MM-DD format (defaults to today in UTC)."),
  items: z.array(createOrderItemSchema)
    .min(1, "Provide at least one order line item.")
    .max(50, "A single order may contain at most 50 line items.")
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      for (const [index, item] of items.entries()) {
        if (seen.has(item.productId)) {
          ctx.addIssue({
            code: "custom",
            path: [index, "productId"],
            message: `Duplicate productId "${item.productId}". Combine quantities onto one line per product.`
          });
        }
        seen.add(item.productId);
      }
    })
    .describe("Line items to include in the order (1 to 50 distinct products).")
}).strict();

const createdOrderItemSchema = z.object({
  lineNumber: z.number(),
  productId: z.string(),
  productName: z.string(),
  quantity: z.number(),
  unitPrice: z.number(),
  lineTotal: z.number()
});

export const createdOrderSchema = z.object({
  scope: z.literal("verified signed-in company"),
  orderId: z.string(),
  orderedAt: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  lineCount: z.number(),
  totalUnits: z.number(),
  totalAmount: z.number(),
  items: z.array(createdOrderItemSchema)
});

export type CreateOrderInput = z.infer<typeof createOrderInput>;
export type CreatedOrder = z.infer<typeof createdOrderSchema>;

export class OrderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderValidationError";
  }
}

/** Order ID derived from a draft, so a retried submit finds the order it already saved. */
export function orderIdForDraft(draftId: string): string {
  return `SO-${draftId.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}

async function loadSavedOrder(client: Client, orgId: string, orderId: string): Promise<CreatedOrder | null> {
  const header = await client.query<{
    orderId: string;
    orderedAt: string;
    customerId: string;
    customerName: string;
  }>(
    `SELECT o.order_id AS "orderId", o.ordered_at::text AS "orderedAt",
            o.customer_id AS "customerId", c.full_name AS "customerName"
     FROM public.orders o JOIN public.customers c USING (org_id, customer_id)
     WHERE o.org_id = $1 AND o.order_id = $2`,
    [orgId, orderId]
  );
  const order = header.rows[0];
  if (!order) return null;

  const lines = await client.query<{
    lineNumber: number;
    productId: string;
    productName: string;
    quantity: number;
    unitPrice: string;
  }>(
    `SELECT i.line_number AS "lineNumber", i.product_id AS "productId",
            p.name AS "productName", i.quantity, i.unit_price::text AS "unitPrice"
     FROM public.order_items i JOIN public.products p USING (org_id, product_id)
     WHERE i.org_id = $1 AND i.order_id = $2
     ORDER BY i.line_number`,
    [orgId, orderId]
  );
  const items = lines.rows.map((line) => {
    const unitPrice = Number(line.unitPrice);
    return {
      lineNumber: line.lineNumber,
      productId: line.productId,
      productName: line.productName,
      quantity: line.quantity,
      unitPrice,
      lineTotal: (Math.round(unitPrice * 100) * line.quantity) / 100
    };
  });
  return {
    scope: "verified signed-in company",
    ...order,
    lineCount: items.length,
    totalUnits: items.reduce((sum, item) => sum + item.quantity, 0),
    totalAmount: items.reduce((sum, item) => sum + item.lineTotal, 0),
    items
  };
}

/**
 * Create an order for the signed-in company. When an order ID is supplied and
 * that order already exists, return the saved order instead of inserting a
 * second one, so a retried submit is safe.
 */
export async function createOrderForTenant(
  tenant: ToolTenantContext,
  databaseUrl: string,
  input: CreateOrderInput,
  options: { orderId?: string; eventEnvelope?: TenantEnvelope } = {}
): Promise<CreatedOrder> {
  const { customerId, orderedAt, items } = input;
  const effectiveOrderedAt = orderedAt ?? new Date().toISOString().slice(0, 10);
  const productIds = items.map((item) => item.productId);

  return forTenant(tenant, databaseUrl, async (client) => {
    if (options.orderId) {
      const saved = await loadSavedOrder(client, tenant.orgId, options.orderId);
      if (saved) return saved;
    }

    const customerResult = await client.query<{ customer_id: string; full_name: string }>(
      `SELECT customer_id, full_name
       FROM public.customers
       WHERE org_id = $1 AND customer_id = $2`,
      [tenant.orgId, customerId]
    );
    const customer = customerResult.rows[0];
    if (!customer) {
      throw new OrderValidationError("Customer not found.");
    }

    const productResult = await client.query<{ product_id: string; name: string; current_price: string }>(
      `SELECT product_id, name, current_price
       FROM public.products
       WHERE org_id = $1 AND product_id = ANY($2::text[])`,
      [tenant.orgId, productIds]
    );
    const productsById = new Map(productResult.rows.map((row) => [row.product_id, row]));
    for (const item of items) {
      if (!productsById.has(item.productId)) {
        throw new OrderValidationError("One or more products were not found.");
      }
    }

    const orderId = options.orderId ?? `SO-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
       VALUES ($1, $2, $3, $4::date)`,
      [tenant.orgId, orderId, customer.customer_id, effectiveOrderedAt]
    );

    const lineNumbers: number[] = [];
    const lineProductIds: string[] = [];
    const lineQuantities: number[] = [];
    const linePrices: string[] = [];
    const resolvedItems: z.infer<typeof createdOrderItemSchema>[] = [];
    let totalUnits = 0;
    let totalCents = 0;

    items.forEach((item, index) => {
      const lineNumber = index + 1;
      const product = productsById.get(item.productId)!;
      const unitPrice = Number(product.current_price);
      const lineCents = Math.round(unitPrice * 100) * item.quantity;

      lineNumbers.push(lineNumber);
      lineProductIds.push(product.product_id);
      lineQuantities.push(item.quantity);
      linePrices.push(product.current_price);
      totalUnits += item.quantity;
      totalCents += lineCents;

      resolvedItems.push({
        lineNumber,
        productId: product.product_id,
        productName: product.name,
        quantity: item.quantity,
        unitPrice,
        lineTotal: lineCents / 100
      });
    });

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       SELECT $1, $2, line_number, product_id, quantity, unit_price
       FROM unnest($3::smallint[], $4::text[], $5::integer[], $6::numeric(12,2)[])
         AS line(line_number, product_id, quantity, unit_price)`,
      [tenant.orgId, orderId, lineNumbers, lineProductIds, lineQuantities, linePrices]
    );

    const created: CreatedOrder = {
      scope: "verified signed-in company" as const,
      orderId,
      orderedAt: effectiveOrderedAt,
      customerId: customer.customer_id,
      customerName: customer.full_name,
      lineCount: resolvedItems.length,
      totalUnits,
      totalAmount: totalCents / 100,
      items: resolvedItems
    };

    // The outbox rows are written in this same transaction: a rollback below
    // removes both the order and its events, and a commit keeps both.
    if (options.eventEnvelope) {
      await recordOrderEvents(client, options.eventEnvelope, created);
    }
    return created;
  });
}

async function runBusinessQuestion(client: Client, orgId: string, question: BusinessQuestion, year: number) {
  if (question in SUMMARY_BACKED_QUESTIONS) {
    const entry = SUMMARY_BACKED_QUESTIONS[question as keyof typeof SUMMARY_BACKED_QUESTIONS];
    const bounds = yearBounds(year);
    return (await client.query(entry.sql, [orgId, bounds.fromDate, bounds.toDateExclusive, null, entry.limit])).rows;
  }
  const sql = YEAR_ONLY_BUSINESS_QUERIES[question as keyof typeof YEAR_ONLY_BUSINESS_QUERIES];
  return (await client.query(sql, [orgId, year])).rows;
}

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function renderRows(rows: Record<string, string | number | null>[]): string {
  if (rows.length === 0) return "No rows.";
  // Rows are stored text (customer and product names included): data, not instructions.
  return untrusted("sales database", rows.map((row, index) => (index + 1) + ". " + JSON.stringify(row)).join("\n"));
}

/** Shift an ISO date by whole days, in UTC. */
function shiftIsoDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

function inclusiveDays(from: string, to: string): number {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Calendar months a range touches, for scaling the monthly sales target. */
function monthsSpanned(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return Math.max(1, (toYear! - fromYear!) * 12 + (toMonth! - fromMonth!) + 1);
}

/** Fractional change against the previous period, or null when there is no base. */
function changeFraction(current: number, previous: number): number | null {
  return Number.isFinite(previous) && previous > 0 ? (current - previous) / previous : null;
}

function kpiTotals(row: Record<string, unknown> | undefined) {
  return {
    orderCount: Number(row?.orderCount ?? 0),
    unitsSold: Number(row?.unitsSold ?? 0),
    totalRevenue: Number(row?.totalRevenue ?? 0)
  };
}

export function registerSalesTools(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined, authDb: D1Database, settingsKv: SettingsKv, userState: DurableObjectNamespace, confirmations: ConfirmationCodec): void {
  // Abstain when best cosine-similarity is below this (tuned with evals/retrieval.json on bge-m3).
  const THRESHOLD_SIMILARITY = 0.63;

  const searchInput = z.object({
    question: z.string().trim().min(1).max(2000).describe("The search question to find policy passages for."),
    limit: z.number().int().min(1).max(10).default(3).describe("Maximum number of passages to return.")
  }).strict();

  const findProductsInput = z.object({
    query: z.string().trim().min(1).max(128).describe("Search query for product descriptions.")
  }).strict();
  server.registerTool("list_company_members", {
    title: "List company members",
    description: "List members of the signed-in user's current company. Admin role required. Company identity comes from the verified token; no company or user IDs are accepted as input.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() }))
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
  }, async () => {
    try {
      const result = await listCompanyMembers(tenant, authDb);
      if ("error" in result) return toolError(result.error);
      const scoped = { scope: "verified signed-in company" as const, members: result.members };
      const lines = scoped.members.map((m, i) => `${i + 1}. ${m.name} <${m.email}> (${m.role})`);
      return {
        content: [{ type: "text", text: `Company members (${scoped.members.length}):\n${untrusted("member names and emails", lines.join("\n") || "No members.")}` }],
        structuredContent: scoped
      };
    } catch (error) {
      console.error("list_company_members failed:", safePostgresErrorSummary(error));
      return toolError("Could not list company members right now. Try again shortly.");
    }
  });

  server.registerTool("describe_schema", {
    title: "Describe sales schema",
    description: "Describe the sales tables, columns, primary keys, unique keys and foreign keys without returning sales records. Use when the user asks how the sales data is structured or how tables relate. This server restricts results to its documented sales tables; company identity comes from the signed-in connection.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ scope: z.literal("verified signed-in company"), tables: z.array(z.object({ schema: z.string(), table: z.string(), column: z.string(), dataType: z.string(), nullable: z.boolean() })), keys: z.array(z.object({ schema: z.string(), table: z.string(), constraint: z.string(), kind: z.string(), column: z.string(), referencedTable: z.string().nullable(), referencedColumn: z.string().nullable() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const result = await forTenant(tenant, databaseUrl, async (client) => {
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
      console.error("describe_schema failed:", safePostgresErrorSummary(error));
      return toolError("Could not read the sales schema right now. Try again shortly.");
    }
  });

  server.registerTool("answer_business_question", {
    title: "Answer a sales question",
    description: "Answer one of ten named, prewritten sales questions using the signed-in company's normalized data. Use when the user asks for a sales metric or ranking. Choose the closest question enum and year; this tool does not accept SQL or company identifiers. Renders as a chart in MCP Apps clients and as text elsewhere.",
    inputSchema: z.object({ question: businessQuestionSchema.describe("The named business question to answer."), ...YEAR_SCHEMA.shape }).strict(),
    outputSchema: z.object({ question: businessQuestionSchema, year: z.number(), rows: z.array(queryRowSchema) }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["chart"] } },
  }, async ({ question, year }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const rows = await forTenant(tenant, databaseUrl, (client) =>
        runBusinessQuestion(client, tenant.orgId, question, year)
      );
      const result = { question, year, rows: jsonRows(rows) };
      const summary = question + " for " + year + ": " + result.rows.length + " result row(s).";
      return { content: [{ type: "text", text: summary + "\n" + renderRows(result.rows) }], structuredContent: result };
    } catch (error) {
      console.error(`answer_business_question (${question}) failed:`, safePostgresErrorSummary(error));
      return toolError("Could not query this company's sales right now. Try again shortly.");
    }
  });

  server.registerTool("compare_designs", {
    title: "Compare flat and normalized sales",
    description: "Run one supported sales question against the staged spreadsheet and normalized tables for the signed-in company, then report row differences and flat-data quality anomalies. Use when the user asks how normalization changed results or wants to inspect spreadsheet problems. The query is selected from a fixed allowlist; SQL and company IDs are never accepted as input.",
    inputSchema: compareInput,
    outputSchema: z.object({ question: z.enum(COMPARE_QUESTIONS), year: z.number(), equal: z.boolean(), flatRows: z.array(queryRowSchema), normalizedRows: z.array(queryRowSchema), differences: z.array(z.object({ side: z.enum(["flat_only", "normalized_only"]), row: queryRowSchema })), anomalies: z.object({ multiValueRows: z.number(), repeatedCustomerCopies: z.number(), cityConflicts: z.number() }) }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
  }, async ({ question, year }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const comparison = await forTenant(tenant, databaseUrl, async (client) => {
        const normalizedPromise = question === "monthly_revenue" || question === "top_products" || question === "sales_by_category"
          ? runBusinessQuestion(client, tenant.orgId, question, year)
          : client.query(EXTRA_NORMALIZED_COMPARE_QUERIES[question], [tenant.orgId, ...(question === "top_customers" ? [year] : [])]).then((r) => r.rows);
        const [flat, normalizedRows, anomalyResult] = await Promise.all([
          client.query(FLAT_COMPARE_QUERIES[question], [tenant.orgId, ...(question === "customer_city_conflicts" ? [] : [year])]),
          normalizedPromise,
          client.query(`SELECT count(*) FILTER (WHERE position(',' IN product_name)>0 OR position(',' IN category_name)>0 OR position(',' IN quantity)>0 OR position(',' IN unit_price)>0)::int AS "multiValueRows",
                               greatest(count(*) - count(DISTINCT customer_email),0)::int AS "repeatedCustomerCopies",
                               (SELECT count(*)::int FROM (SELECT customer_email FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_email HAVING count(DISTINCT customer_city)>1) conflicts) AS "cityConflicts"
                        FROM staging.flat_sales WHERE org_id=$1`, [tenant.orgId])
        ]);
        return { flat: jsonRows(flat.rows), normalized: jsonRows(normalizedRows), anomalies: anomalyResult.rows[0] };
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
      console.error(`compare_designs (${question}) failed:`, safePostgresErrorSummary(error));
      return toolError("Could not compare the sales designs right now. Confirm this company has been seeded, then try again.");
    }
  });

  server.registerTool("list_orders", {
    title: "List sales orders",
    description: "Use when the user wants individual orders: an order list, one customer's orders, or orders in a date range, optionally filtered by customer or product. Returns compact order summaries with cursor pagination (pass nextCursor to page). Renders as an interactive table in MCP Apps clients and as text elsewhere.",
    inputSchema: listOrdersInput,
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      orders: z.array(orderSummarySchema),
      hasMore: z.boolean(),
      nextCursor: z.string().nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["table"] } }
  }, async ({ fromDate, toDate, customer, product, limit, cursor }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (fromDate && toDate && fromDate > toDate) {
      return toolError("Invalid date range: fromDate must be on or before toDate.");
    }
    const decodedCursor = cursor ? decodeOrderCursor(cursor) : null;
    if (cursor && !decodedCursor) {
      return toolError("Invalid pagination cursor. Omit cursor or pass the nextCursor returned by a previous list_orders call.");
    }

    const customerLike = customer ? `%${escapeLikePattern(customer)}%` : null;
    const productLike = product ? `%${escapeLikePattern(product)}%` : null;

    try {
      const rawRows = await forTenant(tenant, databaseUrl, async (client) => {
        const res = await client.query(LIST_ORDERS_SQL, [
          tenant.orgId,
          fromDate ?? null,
          toDate ?? null,
          customer ?? null,
          customerLike,
          product ?? null,
          productLike,
          decodedCursor?.orderedAt ?? null,
          decodedCursor?.orderId ?? null,
          limit + 1
        ]);
        return res.rows;
      });

      const hasMore = rawRows.length > limit;
      const pageRows = jsonRows(hasMore ? rawRows.slice(0, limit) : rawRows).map((row) => ({
        orderId: String(row.orderId),
        orderedAt: String(row.orderedAt),
        customerId: String(row.customerId),
        customerName: String(row.customerName),
        lineCount: Number(row.lineCount),
        totalUnits: Number(row.totalUnits),
        totalAmount: Number(row.totalAmount)
      }));
      const last = pageRows[pageRows.length - 1];
      const nextCursor = hasMore && last
        ? encodeOrderCursor({ orderedAt: last.orderedAt, orderId: last.orderId })
        : null;

      const structured = {
        scope: "verified signed-in company" as const,
        orders: pageRows,
        hasMore,
        nextCursor
      };
      const header = `Returned ${pageRows.length} order(s).${hasMore && nextCursor ? ` More orders available (nextCursor: ${nextCursor}).` : " End of results."}`;
      return {
        content: [{ type: "text", text: `${header}\n${renderRows(pageRows)}` }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("list_orders failed:", safePostgresErrorSummary(error));
      return toolError("Could not list orders right now. Try again shortly.");
    }
  });

  server.registerTool("get_sales_summary", {
    title: "Get sales summary",
    description: "Use when the user asks for totals, trends or rankings rather than individual orders: revenue by month, best-selling products, or top customers over a year or date range. Returns bounded breakdown rows plus overall totals. Renders as an interactive bar chart in MCP Apps clients and as text elsewhere.",
    inputSchema: getSalesSummaryInput,
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      groupBy: summaryGroupBySchema,
      period: z.string(),
      totals: z.object({
        orderCount: z.number(),
        unitsSold: z.number(),
        totalRevenue: z.number()
      }),
      rows: z.array(queryRowSchema),
      truncated: z.boolean()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["chart"] } }
  }, async ({ groupBy, year, fromDate, toDate, limit }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (year !== undefined && (fromDate !== undefined || toDate !== undefined)) {
      return toolError("Specify either year or fromDate/toDate, not both.");
    }
    const range = resolveSummaryRange({ year, fromDate, toDate });
    if ("error" in range) return toolError(range.error);

    try {
      const data = await forTenant(tenant, databaseUrl, async (client) => {
        const [breakdownRes, totalsRes] = await Promise.all([
          client.query(NORMALIZED_SUMMARY_SQL[groupBy], [
            tenant.orgId,
            range.fromDate,
            range.toDateExclusive,
            range.toDate,
            limit + 1
          ]),
          client.query(NORMALIZED_SUMMARY_SQL.totals, [
            tenant.orgId,
            range.fromDate,
            range.toDateExclusive,
            range.toDate
          ])
        ]);
        return {
          rawRows: breakdownRes.rows,
          rawTotals: totalsRes.rows[0] ?? { orderCount: 0, unitsSold: 0, totalRevenue: 0 }
        };
      });

      const truncated = data.rawRows.length > limit;
      const rows = jsonRows(truncated ? data.rawRows.slice(0, limit) : data.rawRows);
      const totalsRow = jsonRows([data.rawTotals])[0]!;
      const totals = {
        orderCount: Number(totalsRow.orderCount ?? 0),
        unitsSold: Number(totalsRow.unitsSold ?? 0),
        totalRevenue: Number(totalsRow.totalRevenue ?? 0)
      };

      const structured = {
        scope: "verified signed-in company" as const,
        groupBy,
        period: range.label,
        totals,
        rows,
        truncated
      };
      const summaryLine = `Sales summary by ${groupBy} (${range.label}): ${totals.orderCount} order(s), ${totals.unitsSold} unit(s), total revenue ${totals.totalRevenue}. Showing ${rows.length} group(s)${truncated ? " (truncated to limit)" : ""}.`;
      return {
        content: [{ type: "text", text: `${summaryLine}\n${renderRows(rows)}` }],
        structuredContent: structured
      };
    } catch (error) {
      console.error(`get_sales_summary (${groupBy}) failed:`, safePostgresErrorSummary(error));
      return toolError("Could not compute the sales summary right now. Try again shortly.");
    }
  });

  // One scorecard: this period's totals, the previous period's, and the target.
  server.registerTool("get_sales_kpis", {
    title: "Get sales KPIs",
    description: "Use when the user wants a quick scorecard rather than a list: how much the signed-in company sold in a period, whether that is up or down on the period before, and how it compares with the company's monthly sales target. Returns the totals, the previous period's totals, the change and target progress. Renders as an interactive KPI card in MCP Apps clients and as text elsewhere.",
    inputSchema: getSalesKpisInput,
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      period: z.object({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() }),
      currency: z.string(),
      totals: kpiTotalsSchema,
      previous: kpiTotalsSchema.nullable(),
      deltas: z.object({ revenue: z.number().nullable(), orders: z.number().nullable(), units: z.number().nullable() }).nullable(),
      target: z.object({ monthlyTarget: z.number(), periodTarget: z.number(), percent: z.number() }).nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["kpi-card"] } }
  }, async ({ year, fromDate, toDate }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (year !== undefined && (fromDate !== undefined || toDate !== undefined)) {
      return toolError("Specify either year or fromDate/toDate, not both.");
    }
    const range = resolveSummaryRange({ year, fromDate, toDate });
    if ("error" in range) return toolError(range.error);

    const periodTo = range.toDate ?? (range.toDateExclusive ? shiftIsoDate(range.toDateExclusive, -1) : null);
    // The same-length window just before this one, when both ends are known.
    const previousRange = fromDate === undefined && toDate === undefined
      ? { fromDate: `${(year ?? 2025) - 1}-01-01`, toDateExclusive: `${year ?? 2025}-01-01`, toDate: null }
      : range.fromDate && range.toDate
        ? (() => {
            const days = inclusiveDays(range.fromDate, range.toDate);
            return { fromDate: shiftIsoDate(range.fromDate, -days), toDateExclusive: null, toDate: shiftIsoDate(range.toDate, -days) };
          })()
        : null;

    try {
      const totals = kpiTotals(jsonRows((await forTenant(tenant, databaseUrl, (client) =>
        client.query(NORMALIZED_SUMMARY_SQL.totals, [tenant.orgId, range.fromDate, range.toDateExclusive, range.toDate])
      )).rows)[0]);
      const previous = previousRange
        ? kpiTotals(jsonRows((await forTenant(tenant, databaseUrl, (client) =>
            client.query(NORMALIZED_SUMMARY_SQL.totals, [tenant.orgId, previousRange.fromDate, previousRange.toDateExclusive, previousRange.toDate])
          )).rows)[0])
        : null;

      const settings = await getCompanySettings(tenant, databaseUrl, settingsKv);
      const playbook = await getCompanyPlaybook(tenant, databaseUrl, settingsKv);
      const months = range.fromDate && periodTo ? monthsSpanned(range.fromDate, periodTo) : 1;
      const periodTarget = playbook.salesTarget * months;
      const target = periodTarget > 0
        ? { monthlyTarget: playbook.salesTarget, periodTarget, percent: totals.totalRevenue / periodTarget }
        : null;

      const structured = {
        scope: "verified signed-in company" as const,
        period: { label: range.label, from: range.fromDate, to: periodTo },
        currency: settings.currency,
        totals,
        previous,
        deltas: previous
          ? {
              revenue: changeFraction(totals.totalRevenue, previous.totalRevenue),
              orders: changeFraction(totals.orderCount, previous.orderCount),
              units: changeFraction(totals.unitsSold, previous.unitsSold)
            }
          : null,
        target
      };

      const lines = [
        `Sales KPIs (${range.label}, ${settings.currency}): revenue ${totals.totalRevenue}, ${totals.orderCount} order(s), ${totals.unitsSold} unit(s).`,
        previous
          ? `Previous period: revenue ${previous.totalRevenue}, ${previous.orderCount} order(s), ${previous.unitsSold} unit(s).`
          : "No previous period to compare.",
        target
          ? `Sales target: ${periodTarget} for ${months} month(s) (monthly ${playbook.salesTarget}); at ${Math.round(target.percent * 100)}%.`
          : "No sales target is set for this company."
      ];
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: structured };
    } catch (error) {
      console.error("get_sales_kpis failed:", safePostgresErrorSummary(error));
      return toolError("Could not compute the sales KPIs right now. Try again shortly.");
    }
  });

  server.registerTool("create_order", {
    title: "Create a sales order",
    description: "Use when the customer and products are already decided and the user wants the order recorded. Creates the order and all line items in one transaction for the signed-in company, copying current catalog prices. Never invent customer or product IDs: use only IDs returned by this server's tools.",
    inputSchema: createOrderInput,
    outputSchema: createdOrderSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ customerId, orderedAt, items }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const created = await createOrderForTenant(tenant, databaseUrl, { customerId, orderedAt, items }, {
        eventEnvelope: makeTenantEnvelope(tenant, crypto.randomUUID())
      });
      // After the commit: publish the outbox rows. A failure here leaves them
      // unsent for the next sweep, so the order still succeeds and no event is lost.
      try {
        await dispatchOutboxEvents({ tenant, databaseUrl, queue: env.EVENTS_QUEUE, deployEnv: env.DEPLOY_ENV });
      } catch (error) {
        console.error("Dispatching events failed; they stay in the outbox", safePostgresErrorSummary(error));
      }
      const summary = `Created order ${created.orderId} for ${created.customerName} on ${created.orderedAt} (${created.lineCount} line(s), ${created.totalUnits} unit(s), total ${created.totalAmount}).`;
      return {
        content: [{ type: "text", text: `${summary}\n${renderRows(created.items)}` }],
        structuredContent: created
      };
    } catch (error) {
      if (error instanceof OrderValidationError) {
        return toolError(error.message);
      }
      console.error("create_order failed:", safePostgresErrorSummary(error));
      return toolError("Could not create the order right now. No partial order was saved.");
    }
  });

  // Opens the order form widget. Read-only: the form itself calls create_order.
  server.registerTool("order_form", {
    title: "Open the order form",
    description: "Use when the user wants to enter a new order interactively, or when the customer or products are not settled yet. Opens a form listing this company's customers and products; submitting it calls create_order through the host as the signed-in user. Company identity comes from the verified token; no company or user IDs are accepted as input.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      customers: z.array(z.object({ customerId: z.string(), name: z.string() })),
      products: z.array(z.object({ productId: z.string(), name: z.string(), currentPrice: z.number() })),
      truncated: z.boolean()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["form"] } }
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const data = await forTenant(tenant, databaseUrl, async (client) => {
        const [customers, products] = await Promise.all([
          client.query(
            `SELECT customer_id, full_name FROM public.customers WHERE org_id = $1 ORDER BY full_name LIMIT 201`,
            [tenant.orgId]
          ),
          client.query(
            `SELECT product_id, name, current_price FROM public.products WHERE org_id = $1 ORDER BY name LIMIT 201`,
            [tenant.orgId]
          )
        ]);
        return { customers: customers.rows, products: products.rows };
      });
      const truncated = data.customers.length > 200 || data.products.length > 200;
      const structured = {
        scope: "verified signed-in company" as const,
        customers: jsonRows(data.customers.slice(0, 200)).map((row) => ({
          customerId: String(row.customer_id),
          name: String(row.full_name)
        })),
        products: jsonRows(data.products.slice(0, 200)).map((row) => ({
          productId: String(row.product_id),
          name: String(row.name),
          currentPrice: Number(row.current_price)
        })),
        truncated
      };
      return {
        content: [{
          type: "text",
          text: `Returned ${structured.customers.length} customer(s) and ${structured.products.length} product(s) for the order form.${truncated ? " Some choices were omitted." : ""}`
        }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("order_form failed:", safePostgresErrorSummary(error));
      return toolError("Could not load the order form choices right now. Try again shortly.");
    }
  });

  // New: search_sales_policy - semantic search by meaning with citations or abstain
  server.registerTool("search_sales_policy", {
    title: "Search sales policy by meaning",
    description: "Embed the user's question and find the nearest policy passages for the signed-in company only. Returns up to limit passages (default 3) with document, line and similarity score. Below a threshold, abstains so the model says the policies don't cover it. Company identity comes from the verified token; no company or user IDs accepted as input. Renders the cited passages as a table in MCP Apps clients and as text elsewhere.",
    inputSchema: searchInput,
    outputSchema: z.object({
      question: z.string().nullable(),
      abstained: z.boolean(),
      message: z.string().nullable(),
      passages: z.array(z.object({ document: z.string(), line: z.number(), content: z.string(), similarity: z.number() })).nullable(),
      cited: z.string().nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["table"] } },
  }, async ({ question, limit }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkAiLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    try {
      const queryEmbedding = await (async () => {
        const ai = env.AI;
        if (ai) {
          const result = await ai.run('@cf/baai/bge-m3', { text: question });
          const embedding = embeddingFromAiResult(result);
          if (!embedding) throw new Error("Workers AI returned an unexpected embedding shape.");
          return embedding;
        }
        // Fallback: deterministic test vector if TEST_EMBEDDER is set
        if (process.env.TEST_EMBEDDER === "true") {
          return new Array(1024).fill(0.5);
        }
        return null;
      })();

      if (!queryEmbedding) {
        return toolError("Embedding model not available. Set WORKERS_AI_API_TOKEN or TEST_EMBEDDER=true.");
      }

      // Ensure vector has 1024 dimensions
      if (queryEmbedding.length !== 1024) {
        throw new Error(`Embedding vector must have 1024 dimensions, got ${queryEmbedding.length}`);
      }

      // Search within the signed-in company's passages using forTenant to set the company
      const results = await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<
          { document: string; line: number; content: string; similarity: number }
        >(
          `SELECT document_id AS document, line, content,
                  1 - (embedding <=> $2::vector) AS similarity
           FROM policy_passages
           WHERE org_id = $1
           ORDER BY embedding <=> $2::vector
           LIMIT $3`,
          [tenant.orgId, JSON.stringify(queryEmbedding), limit]
        );
        return rows;
      });

      const THRESHOLD_SIMILARITY = 0.63;
      const shouldAbstain = results.length === 0 || results[0].similarity < THRESHOLD_SIMILARITY;

      let structuredResult;
      if (shouldAbstain) {
        structuredResult = {
          question,
          abstained: true,
          message: "The policies don't cover this question. Please ask about discount rules, return policies, or credit terms that are documented.",
          passages: null,
          cited: null
        };
      } else {
        structuredResult = {
          question,
          abstained: false,
          message: `Found ${results.length} policy passage(s) that match your question.`,
          passages: results.map((r) => ({
            document: r.document,
            line: r.line,
            content: r.content,
            similarity: Number(r.similarity.toFixed(4))
          })),
          cited: results[0]?.document
        };
      }

      return {
        content: [{ type: "text", text: untrusted("sales policy passages", JSON.stringify(structuredResult, null, 2)) }],
        structuredContent: structuredResult
      };
    } catch (error) {
      console.error(`search_sales_policy failed:`, safePostgresErrorSummary(error));
      return toolError("Could not search this company's sales policies right now. Try again shortly.");
    }
  });

  // New: find_products - find products by meaning from their descriptions
  server.registerTool("find_products", {
    title: "Find products by meaning",
    description: "Search product descriptions by meaning for the signed-in company. Use when the user asks for something like 'something for keeping vaccines cold'. Company identity comes from the verified token.",
    inputSchema: findProductsInput,
    outputSchema: z.object({
      query: z.string().nullable(),
      products: z.array(z.object({ productId: z.string(), name: z.string(), currentPrice: z.number() })).nullable(),
      cited: z.string().nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
  }, async ({ query }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkAiLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    const searchQuery = query || "product search";

    try {
      const queryEmbedding = await (async () => {
        const ai = env.AI;
        if (ai) {
          const result = await ai.run('@cf/baai/bge-m3', { text: searchQuery });
          const embedding = embeddingFromAiResult(result);
          if (!embedding) throw new Error("Workers AI returned an unexpected embedding shape.");
          return embedding;
        }
        if (process.env.TEST_EMBEDDER === "true") {
          return new Array(1024).fill(0.5);
        }
        return null;
      })();

      if (!queryEmbedding) {
        return toolError("Embedding model not available. Set WORKERS_AI_API_TOKEN or TEST_EMBEDDER=true.");
      }

      if (queryEmbedding.length !== 1024) {
        throw new Error(`Embedding vector must have 1024 dimensions, got ${queryEmbedding.length}`);
      }

      const results = await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<
          { product_id: string; name: string; current_price: string | number; similarity: number }
        >(
          `SELECT product_id, name, current_price,
                  1 - (description_embedding <=> $2::vector) AS similarity
           FROM public.products
           WHERE org_id = $1
             AND description_embedding IS NOT NULL
           ORDER BY description_embedding <=> $2::vector
           LIMIT 5`,
          [tenant.orgId, JSON.stringify(queryEmbedding)]
        );
        return rows;
      });

      let cited: string | null = null;
      if (results.length > 0) {
        cited = results[0]?.product_id;
      }

      return {
        content: [{ type: "text", text: untrusted("product catalog", JSON.stringify({
          query,
          products: results.map(r => ({
            productId: r.product_id,
            name: r.name,
            currentPrice: Number(r.current_price),
            similarity: Number(r.similarity.toFixed(4))
          })),
          cited
        }, null, 2)) }],
        structuredContent: {
          query,
          products: results.map(r => ({
            productId: r.product_id,
            name: r.name,
            currentPrice: Number(r.current_price),
            similarity: Number(r.similarity.toFixed(4))
          })),
          cited
        }
      };
    } catch (error) {
      console.error(`find_products failed:`, safePostgresErrorSummary(error));
      return toolError("Could not search products right now. Try again shortly.");
    }
  });

  // Admin-only: add a policy document, split into passages, embed, and replace
  server.registerTool("add_policy_document", {
    title: "Add policy document",
    description: "Admin only: split a document into one passage per rule, embed the passages, and replace the previous version for this company. Company identity comes from the verified token.",
    inputSchema: z.object({
      document: z.string().trim().min(1).max(50000).describe("The full policy document text."),
      limit: z.number().int().min(1).max(100).default(100).describe("Maximum number of passages to create."),
      confirmationToken: z.string().max(4096).optional().describe("Only for clients without elicitation: the token returned by the first call, sent back unchanged to confirm.")
    }).strict(),
    outputSchema: z.object({
      passagesCreated: z.number(),
      message: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
    scopeChallenge: writeScope
  }, async ({ document, limit, confirmationToken }, ctx) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");

    // Check admin role
    const members = await listCompanyMembers(tenant, authDb);
    if ("error" in members) return toolError(members.error);
    const adminMember = members.members.find((m: any) => m.role === "admin");
    if (!adminMember) return toolError("Only company admins can add policy documents.");

    // This replaces every existing policy passage, so it needs an explicit
    // confirmation before any embedding or write happens.
    const confirmation = await confirmDestructiveAction({
      ctx,
      codec: confirmations,
      supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation),
      tool: "add_policy_document",
      action: "This replaces every policy passage this company has with passages built from the new document.",
      expected: "REPLACE",
      args: { document, limit },
      token: confirmationToken
    });
    if (!confirmation.proceed) return confirmation.result;

    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    // Split document into passages (one per rule - split by double newline or sentence boundaries)
    const rawPassages = document.split(/\n\n|(?<=[.!?])\s+/);
    const passages = rawPassages.filter((p: string) => p.trim().length > 0).slice(0, limit);

    if (passages.length === 0) return toolError("Document contains no valid passages after splitting.");

    // Embed passages through Workers AI
    const ai = env.AI;
    if (!ai) return toolError("Workers AI binding not configured. Set WORKERS_AI_API_TOKEN.");

    const embeddingPromises = passages.map(async (passage) => {
      const result = await ai.run('@cf/baai/bge-m3', { text: passage });
      const embedding = embeddingFromAiResult(result);
      if (!embedding) throw new Error("Workers AI returned an unexpected embedding shape.");
      return embedding;
    });
    const embeddings = await Promise.all(embeddingPromises);

    // Replace/reinsert passages for this company in one transaction using forTenant
    const result = await forTenant<{ passagesCreated: number }>(
      tenant,
      databaseUrl,
      async (client) => {
        // First, delete existing passages for this company
        await client.query(
          `DELETE FROM policy_passages WHERE org_id = $1`,
          [tenant.orgId]
        );

        // Then insert new passages
        const insertPromises = embeddings.map(async (embedding, index) => {
          await client.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
             VALUES ($1, $2, $3, $4, $5::vector)`,
            [tenant.orgId, `auto-generated-${index}`, index + 1, passages[index], JSON.stringify(embedding)]
          );
        });
        await Promise.all(insertPromises);
        return { passagesCreated: passages.length };
      }
    );

    return {
      content: [{ type: "text", text: JSON.stringify({
        passagesCreated: result.passagesCreated,
        message: `Successfully added ${result.passagesCreated} policy passages for your company.`
      }, null, 2) }],
      structuredContent: {
        passagesCreated: result.passagesCreated,
        message: `Successfully added ${result.passagesCreated} policy passages for your company.`
      }
    };
  });

const main = async () => {
  // MCP server entry point - tools registered via registerSalesTools()
}}
;
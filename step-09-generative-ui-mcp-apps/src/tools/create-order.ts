import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { InputProblem, withErrorHandling } from "./errors";

const MAX_ORDER_NUMBER = 99_999; // orders.order_number is SO- plus five digits

const itemSchema = z.object({
  product: z
    .string()
    .trim()
    .min(2, "Each product name needs at least 2 characters.")
    .max(100, "A product name can be at most 100 characters.")
    .describe("The product's exact name, as list_orders or get_sales_summary shows it (case doesn't matter)."),
  quantity: z
    .number()
    .int("quantity must be a whole number of units.")
    .min(1, "quantity must be at least 1.")
    .max(10_000, "quantity can be at most 10,000 units per product.")
    .describe("How many units, 1 to 10,000."),
});

const inputSchema = z.object({
  customer: z
    .string()
    .trim()
    .min(3, "customer needs at least 3 characters.")
    .max(254, "customer can be at most 254 characters.")
    .describe("The customer's exact email, or their exact name if it is unique (case doesn't matter). list_orders shows both."),
  items: z
    .array(itemSchema)
    .min(1, "An order needs at least one item.")
    .max(50, "An order can have at most 50 different products.")
    .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, {
      message: "Each product may appear only once. Add the quantities together instead.",
    })
    .describe("The products and quantities. Each product once."),
  order_date: z
    .iso.date("order_date must be a date like 2026-12-01.")
    .optional()
    .describe("The order's date (YYYY-MM-DD). Leave out for today. Can't be in the future."),
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  order_number: z.string(),
  order_date: z.string(),
  customer: z.string(),
  customer_email: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
  total: z.number(),
});
type CreatedOrder = z.infer<typeof outputSchema>;

/** Today's date in UTC (YYYY-MM-DD), the server's clock, never the model's. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function registerCreateOrder(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order for the signed-in company directly, with no form. Prefer open_order_form, which shows the user an order form to check and submit themselves; call create_order directly only when the user has given the customer, every product and every quantity and clearly asked you to create it, or when the app shows no widgets. The order form also calls this tool when the user presses Create order. Needs one existing customer (by exact email, or exact name if unique) and one or more existing products with quantities. Each line is charged at the product's current list price. Returns the new order number and total in US dollars. Only call this when the user clearly asks to create or record an order, and confirm the customer, products and quantities with them first if anything is unclear. Each call creates a new order, so never retry it blindly: if it fails, check list_orders first. It can't create customers or products.",
      inputSchema,
      outputSchema,
      // It adds an order and never changes or removes existing data, so it isn't
      // destructive; but calling it twice creates two orders, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    withErrorHandling(
      "create_order",
      async ({ customer, items, order_date }: Input) => {
        const orderDate = order_date ?? todayUtc();
        // Allow one day ahead: the user's "today" may already be tomorrow in UTC.
        const latestAllowed = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        if (orderDate > latestAllowed) throw new InputProblem(`order_date ${orderDate} is in the future. Use today's date or an earlier one.`);

        const order = await forTenant({ tenant, databaseUrl }, (db) => insertOrder(db, tenant.orgId, customer, items, orderDate));

        const text = [
          `Created order ${order.order_number} on ${order.order_date} for ${order.customer} (${order.customer_email}), total $${order.total.toFixed(2)}:`,
          ...order.items.map((i) => `  ${i.quantity} x ${i.product} at $${i.unit_price.toFixed(2)} = $${i.line_total.toFixed(2)}`),
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: order };
      },
      { writes: true, tenant },
    ),
  );
}

/**
 * Everything below runs in one forTenant transaction. Any InputProblem (or
 * other error) rolls the whole thing back, so nothing is saved unless the
 * order AND all its lines are. Row-level security also refuses (WITH CHECK)
 * any row whose org_id isn't the tenant's company.
 */
async function insertOrder(db: Client, orgId: string, customer: string, items: Input["items"], orderDate: string): Promise<CreatedOrder> {
  // One order at a time per company, until COMMIT: two orders created at the
  // same moment would otherwise both read the same "highest number" below.
  // A transaction-level lock is released at COMMIT or ROLLBACK by itself, which
  // is what Hyperdrive's transaction pooling needs.
  await db.query("select pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [orgId]);

  const buyer = await findCustomer(db, orgId, customer);

  const names = items.map((i) => i.product.toLowerCase());
  const { rows: products } = await db.query<{ product_id: number; name: string; key: string }>(
    `select product_id, name, lower(name) as key from products where org_id = $1 and lower(name) = any($2::text[])`,
    [orgId, names],
  );
  const missing = items.filter((i) => !products.some((p) => p.key === i.product.toLowerCase())).map((i) => i.product);
  if (missing.length > 0) {
    throw new InputProblem(
      `No product named ${missing.map((m) => `"${m}"`).join(", ")} in this company's catalog. Nothing was saved. ` +
        `Use exact product names (get_sales_summary with group_by "product" lists them), or ask the user which product they mean.`,
    );
  }

  const { rows: [{ last }] } = await db.query<{ last: number }>(
    `select coalesce(max(substring(order_number from 4)::int), 0) as last from orders where org_id = $1`,
    [orgId],
  );
  if (last >= MAX_ORDER_NUMBER) throw new Error("Order numbers are used up (SO-99999).");
  const orderNumber = `SO-${String(last + 1).padStart(5, "0")}`;

  await db.query(`insert into orders (org_id, order_number, customer_id, order_date) values ($1, $2, $3, $4::date)`, [
    orgId,
    orderNumber,
    buyer.customer_id,
    orderDate,
  ]);

  // unit_price is COPIED from the product's list price right now, in SQL, as
  // designed in step 5: if the list price changes later, this order keeps the
  // price the customer was actually charged. The model never sends a price.
  const productIds = items.map((i) => products.find((p) => p.key === i.product.toLowerCase())!.product_id);
  const { rows: lines } = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
    `with inserted as (
       insert into order_items (org_id, order_number, product_id, quantity, unit_price)
       select $1, $2, p.product_id, q.quantity, p.list_price
       from unnest($3::int[], $4::int[]) as q(product_id, quantity)
       join products p on p.org_id = $1 and p.product_id = q.product_id
       returning product_id, quantity, unit_price
     )
     select p.name as product, i.quantity, i.unit_price::float8 as unit_price,
            round(i.quantity * i.unit_price, 2)::float8 as line_total
     from inserted i
     join products p on p.org_id = $1 and p.product_id = i.product_id
     order by p.name`,
    [orgId, orderNumber, productIds, items.map((i) => i.quantity)],
  );
  if (lines.length !== items.length) throw new Error("Not every order line was inserted.");

  const total = Math.round(lines.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
  return { order_number: orderNumber, order_date: orderDate, customer: buyer.name, customer_email: buyer.email, items: lines, total };
}

/** Finds exactly one customer of this company by exact email, or by exact name if only one has it. */
async function findCustomer(db: Client, orgId: string, customer: string) {
  const { rows } = await db.query<{ customer_id: number; name: string; email: string }>(
    `select customer_id, name, email from customers
     where org_id = $1 and (lower(email) = lower($2) or lower(name) = lower($2))
     order by lower(email) = lower($2) desc, name`,
    [orgId, customer],
  );
  // An email match sorts first and is always unique within a company.
  const byEmail = rows.find((r) => r.email.toLowerCase() === customer.toLowerCase());
  if (byEmail) return byEmail;
  if (rows.length === 1) return rows[0]!;
  if (rows.length > 1) {
    throw new InputProblem(
      `More than one customer is named "${customer}" (${rows.map((r) => r.email).join(", ")}). Nothing was saved. Ask the user which one, then pass that customer's email.`,
    );
  }
  throw new InputProblem(
    `No customer "${customer}" in this company. Nothing was saved. Use the customer's exact email or name as list_orders shows it. This tool can't create new customers.`,
  );
}

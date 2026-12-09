import type { McpServer } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import type { Client } from "pg";
import { z } from "zod";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { recordOrderEvents } from "../events/outbox";
import { publishEvents } from "../events/publish";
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

/** The order's date: the one given, or today. Shared with submit_draft (step 11). */
export function checkOrderDate(orderDate: string | null | undefined): string {
  const date = orderDate ?? todayUtc();
  // Allow one day ahead: the user's "today" may already be tomorrow in UTC.
  const latestAllowed = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  if (date > latestAllowed) throw new InputProblem(`order_date ${date} is in the future. Use today's date or an earlier one.`);
  return date;
}

/** The text summary of a saved order, for the model. */
export function describeOrder(verb: string, order: CreatedOrder): string {
  return [
    `${verb} order ${order.order_number} on ${order.order_date} for ${order.customer} (${order.customer_email}), total $${order.total.toFixed(2)}:`,
    ...order.items.map((i) => `  ${i.quantity} x ${i.product} at $${i.unit_price.toFixed(2)} = $${i.line_total.toFixed(2)}`),
  ].join("\n");
}

export { outputSchema as orderSchema, type CreatedOrder };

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
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.write),
    },
    withErrorHandling(
      "create_order",
      async ({ customer, items, order_date }: Input) => {
        const orderDate = checkOrderDate(order_date);
        const envelope = tenantEnvelope(tenant);
        // Step 15: the order AND its events, in one transaction (the outbox).
        const { order, events } = await forTenant({ tenant, databaseUrl }, async (db) => {
          const order = await insertOrder(db, tenant.orgId, customer, items, orderDate);
          return { order, events: await recordOrderEvents(db, envelope, order) };
        });
        // Only after COMMIT: put the events on the queue. A failure here is
        // logged, not thrown (the sweep sends them later), and no subscriber's
        // webhook is ever called from inside this tool call.
        await publishEvents(envelope, events);
        return { content: [{ type: "text", text: describeOrder("Created", order) }], structuredContent: order };
      },
      { writes: true, scope: SCOPE.write, tenant },
    ),
  );
}

/**
 * Everything below runs in one forTenant transaction. Any InputProblem (or
 * other error) rolls the whole thing back, so nothing is saved unless the
 * order AND all its lines are. Row-level security also refuses (WITH CHECK)
 * any row whose org_id isn't the tenant's company.
 */
export async function insertOrder(
  db: Client,
  orgId: string,
  customer: string,
  items: ReadonlyArray<{ product: string; quantity: number }>,
  orderDate: string,
  draftId?: string,
): Promise<CreatedOrder & { already_submitted?: true }> {
  // One order at a time per company, until COMMIT: two orders created at the
  // same moment would otherwise both read the same "highest number" below.
  // A transaction-level lock is released at COMMIT or ROLLBACK by itself, which
  // is what Hyperdrive's transaction pooling needs.
  await db.query("select pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [orgId]);

  // Step 11: a draft that was already saved (the draft wasn't cleared after an
  // earlier submit) returns that order instead of creating a second one. The
  // lock above makes this check and the insert below one step.
  if (draftId) {
    const { rows: [saved] } = await db.query<{ order_number: string }>(
      `select order_number from orders where org_id = $1 and draft_id = $2`,
      [orgId, draftId],
    );
    if (saved) return { ...(await readOrder(db, orgId, saved.order_number)), already_submitted: true };
  }

  const buyer = await findCustomer(db, orgId, customer);
  const products = await findProducts(db, orgId, items.map((i) => i.product));

  const { rows: [{ last }] } = await db.query<{ last: number }>(
    `select coalesce(max(substring(order_number from 4)::int), 0) as last from orders where org_id = $1`,
    [orgId],
  );
  if (last >= MAX_ORDER_NUMBER) throw new Error("Order numbers are used up (SO-99999).");
  const orderNumber = `SO-${String(last + 1).padStart(5, "0")}`;

  await db.query(`insert into orders (org_id, order_number, customer_id, order_date, draft_id) values ($1, $2, $3, $4::date, $5)`, [
    orgId,
    orderNumber,
    buyer.customer_id,
    orderDate,
    draftId ?? null,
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

/**
 * Finds every named product in this company's catalog (case doesn't matter),
 * or throws an InputProblem naming the ones that don't exist.
 * Shared with add_to_draft (step 11).
 */
export async function findProducts(db: Client, orgId: string, names: readonly string[]) {
  const { rows: products } = await db.query<{ product_id: number; name: string; key: string }>(
    `select product_id, name, lower(name) as key from products where org_id = $1 and lower(name) = any($2::text[])`,
    [orgId, names.map((n) => n.toLowerCase())],
  );
  const missing = names.filter((n) => !products.some((p) => p.key === n.toLowerCase()));
  if (missing.length > 0) {
    throw new InputProblem(
      `No product named ${missing.map((m) => `"${m}"`).join(", ")} in this company's catalog. Nothing was saved. ` +
        `Use exact product names (get_sales_summary with group_by "product" lists them), or ask the user which product they mean.`,
    );
  }
  return products;
}

/** An order already saved, read back with its lines (for a draft submitted twice). */
async function readOrder(db: Client, orgId: string, orderNumber: string): Promise<CreatedOrder> {
  const { rows: [head] } = await db.query<{ order_date: string; customer: string; customer_email: string }>(
    `select to_char(o.order_date, 'YYYY-MM-DD') as order_date, c.name as customer, c.email as customer_email
     from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
     where o.org_id = $1 and o.order_number = $2`,
    [orgId, orderNumber],
  );
  if (!head) throw new Error("A saved order could not be read back.");
  const { rows: lines } = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
    `select p.name as product, i.quantity, i.unit_price::float8 as unit_price, round(i.quantity * i.unit_price, 2)::float8 as line_total
     from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and i.order_number = $2 order by p.name`,
    [orgId, orderNumber],
  );
  const total = Math.round(lines.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
  return { order_number: orderNumber, ...head, items: lines, total };
}

/** Finds exactly one customer of this company by exact email, or by exact name if only one has it. */
export async function findCustomer(db: Client, orgId: string, customer: string) {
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

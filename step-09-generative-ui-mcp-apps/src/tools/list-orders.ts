import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { decodeCursor, encodeCursor } from "../sales/cursor";
import { dateRange, dateRangeProblem } from "../sales/filters";
import { toolError, withErrorHandling } from "./errors";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "../widgets";

const inputSchema = z.object({
  ...dateRange,
  customer: z
    .string()
    .trim()
    .min(2, "customer needs at least 2 characters.")
    .max(100, "customer can be at most 100 characters.")
    .optional()
    .describe("Only this customer's orders: part of the customer's name (case doesn't matter, e.g. 'harbor') or their exact email."),
  product: z
    .string()
    .trim()
    .min(2, "product needs at least 2 characters.")
    .max(100, "product can be at most 100 characters.")
    .optional()
    .describe("Only orders that include this product: part of its name, e.g. 'charger'."),
  limit: z
    .number()
    .int("limit must be a whole number.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .default(20)
    .describe("Orders per page, 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(400)
    .optional()
    .describe("To get the next page, pass next_cursor from the previous list_orders result, with the same filters. Leave out for the first page."),
});
type Input = z.infer<typeof inputSchema>;

const orderSchema = z.object({
  order_number: z.string(),
  order_date: z.string(),
  customer: z.string(),
  customer_email: z.string(),
  lines: z.number(),
  units: z.number(),
  total: z.number(),
});

const outputSchema = z.object({
  orders: z.array(orderSchema),
  total_matching: z.number(),
  next_cursor: z.string().nullable(),
});

// Newest first. Every filter is optional: a null parameter switches it off.
//   $1 company (from the token)  $2 from  $3 to  $4 customer  $5 product
//   $6 $7 the cursor's date and order number  $8 page size + 1
// Text filters use position(), not LIKE, so a % or _ typed by the user is
// matched literally rather than as a wildcard.
const FILTERS = `
  o.org_id = $1
  and ($2::date is null or o.order_date >= $2::date)
  and ($3::date is null or o.order_date <= $3::date)
  and ($4::text is null or position(lower($4::text) in lower(cu.name)) > 0 or lower(cu.email) = lower($4::text))
  and ($5::text is null or exists (
        select 1 from order_items fi
        join products fp on fp.org_id = fi.org_id and fp.product_id = fi.product_id
        where fi.org_id = o.org_id and fi.order_number = o.order_number
          and position(lower($5::text) in lower(fp.name)) > 0))`;

const PAGE_SQL = `
  with page as (
    select o.order_number, o.order_date, cu.name as customer, cu.email as customer_email
    from orders o
    join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
    where ${FILTERS}
      and ($6::date is null or (o.order_date, o.order_number) < ($6::date, $7::text))
    order by o.order_date desc, o.order_number desc
    limit $8
  )
  select page.order_number, to_char(page.order_date, 'YYYY-MM-DD') as order_date,
         page.customer, page.customer_email,
         items.lines, items.units, items.total
  from page
  cross join lateral (
    select count(*)::int                                     as lines,
           sum(oi.quantity)::int                             as units,
           round(sum(oi.quantity * oi.unit_price), 2)::float8 as total
    from order_items oi
    where oi.org_id = $1 and oi.order_number = page.order_number
  ) items
  order by page.order_date desc, page.order_number desc`;

const COUNT_SQL = `
  select count(*)::int as n
  from orders o
  join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  where ${FILTERS}`;

type OrderRow = z.infer<typeof orderSchema>;

export function registerListOrders(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  // Step 9: registerAppTool is server.registerTool plus the MCP Apps link.
  // _meta.ui.resourceUri tells the host to show the OrdersTable widget with
  // this tool's result; hosts without MCP Apps ignore it and show the text.
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in company's orders, newest first, one page at a time, and show them to the user as an interactive orders TABLE (in apps that display widgets; others get the same list as text). Each order has its number, date, customer, number of lines, units and total in US dollars. Filter by date range, customer (part of the name, or the exact email) and product (part of the name). Use this when the user wants to see, find, browse or check individual orders (\"show me last week's orders\", \"orders from Harbor\"). For totals, trends or rankings use get_sales_summary (a chart) instead; to enter a new order use open_order_form. The table has its own Load more button, so don't page through every order yourself. If next_cursor is not null there are more orders: pass it back as cursor, with the same filters, only if the user wants to see more. It only reads data, and only this company's.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.ordersTable.uri } },
    },
    withErrorHandling("list_orders", async (input: Input) => {
      const { from, to, customer, product, limit, cursor } = input;
      const rangeProblem = dateRangeProblem(from, to);
      if (rangeProblem) return toolError(rangeProblem);

      // The cursor must come from the same search, by the same person in the
      // same company (book lesson 18.12). The page size may change.
      const filters = { org: tenant.orgId, user: tenant.userId, from, to, customer, product };
      const position = cursor ? await decodeCursor(cursor, filters) : null;
      if (cursor && !position) {
        return toolError("That cursor doesn't belong to this search (the filters changed, it was made for another user or company, or it was altered). Call list_orders again without cursor to start from the first page.");
      }

      const filterParams = [tenant.orgId, from ?? null, to ?? null, customer ?? null, product ?? null];
      const [rows, totalMatching] = await forTenant({ tenant, databaseUrl }, async (db) => [
        // One extra row tells us whether another page exists, without counting again.
        (await db.query<OrderRow>(PAGE_SQL, [...filterParams, position?.orderDate ?? null, position?.orderNumber ?? null, limit + 1])).rows,
        (await db.query<{ n: number }>(COUNT_SQL, filterParams)).rows[0]!.n,
      ] as const, { readOnly: true });

      const orders = rows.slice(0, limit);
      const last = orders.at(-1);
      const nextCursor =
        rows.length > limit && last ? await encodeCursor({ orderDate: last.order_date, orderNumber: last.order_number }, filters) : null;

      const result = { orders, total_matching: totalMatching, next_cursor: nextCursor };
      const header =
        orders.length === 0
          ? `No orders in ${tenant.orgName} match these filters.`
          : `${orders.length} of ${totalMatching} matching orders in ${tenant.orgName}${position ? " (continued)" : ""}, newest first:`;
      const lines = orders.map((o) => `${o.order_number}  ${o.order_date}  ${o.customer}  ${o.lines} line(s), ${o.units} unit(s)  $${o.total.toFixed(2)}`);
      const footer = nextCursor ? "More orders match: pass next_cursor as cursor to see the next page." : "";
      return { content: [{ type: "text", text: [header, ...lines, footer].filter(Boolean).join("\n") }], structuredContent: result };
    }, { tenant }),
  );
}

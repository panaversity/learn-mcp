import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { dateRange, dateRangeProblem } from "../sales/filters";
import { toolError, withErrorHandling } from "./errors";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "../widgets";

const GROUPINGS = ["month", "product", "customer"] as const;
type Grouping = (typeof GROUPINGS)[number];

const inputSchema = z.object({
  group_by: z
    .enum(GROUPINGS)
    .describe("month: revenue per calendar month, oldest to newest. product: best-selling products first. customer: biggest-spending customers first."),
  ...dateRange,
  limit: z
    .number()
    .int("limit must be a whole number.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .default(12)
    .describe("How many groups, 1 to 50. Defaults to 12: the latest 12 months, or the top 12 products or customers. The totals always cover every group."),
});
type Input = z.infer<typeof inputSchema>;

const groupSchema = z.object({
  label: z.string(),
  detail: z.string().nullable(),
  orders: z.number(),
  units: z.number(),
  revenue: z.number(),
});

const outputSchema = z.object({
  group_by: z.enum(GROUPINGS),
  groups: z.array(groupSchema),
  groups_not_shown: z.number(),
  totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
});

/**
 * One query shape for all three groupings (month, product, customer), with
 * the date range. Since step 17 this is the only tool for revenue by month and
 * top products or customers (answer_business_question no longer has them). Only these fixed snippets are ever
 * placed in the SQL text; values travel separately as $1..$4.
 *   label:  what a group is (month, product or customer name)
 *   detail: a little context (the product's category, the customer's city)
 *   order:  months newest first (reversed to oldest first after the limit), the rest by revenue
 */
const GROUP_SQL: Record<Grouping, { label: string; detail: string; order: string }> = {
  month: { label: "to_char(date_trunc('month', order_date), 'YYYY-MM')", detail: "null::text", order: "label desc" },
  product: { label: "product", detail: "category", order: "revenue desc, label" },
  customer: { label: "customer", detail: "city", order: "revenue desc, label" },
};

// Every order line in the range, with the names a summary needs.
//   $1 company (from the token)  $2 from  $3 to
const LINES_CTE = `
  with lines as (
    select o.order_number, o.order_date, cu.name as customer, cu.city,
           p.name as product, c.name as category, oi.quantity, oi.unit_price
    from orders o
    join order_items oi on oi.org_id = o.org_id  and oi.order_number = o.order_number
    join customers cu   on cu.org_id = o.org_id  and cu.customer_id = o.customer_id
    join products p     on p.org_id = oi.org_id  and p.product_id = oi.product_id
    join categories c   on c.org_id = p.org_id   and c.category_id = p.category_id
    where o.org_id = $1
      and ($2::date is null or o.order_date >= $2::date)
      and ($3::date is null or o.order_date <= $3::date)
  )`;

function groupsSql(grouping: Grouping): string {
  const { label, detail, order } = GROUP_SQL[grouping];
  return `${LINES_CTE}
  , groups as (
    select ${label} as label, ${detail} as detail,
           count(distinct order_number)::int                as orders,
           sum(quantity)::int                               as units,
           round(sum(quantity * unit_price), 2)::float8     as revenue
    from lines
    group by 1, 2
  )
  select label, detail, orders, units, revenue, count(*) over ()::int as group_count
  from groups
  order by ${order}
  limit $4`;
}

const TOTALS_SQL = `${LINES_CTE}
  select count(distinct order_number)::int                        as orders,
         coalesce(sum(quantity), 0)::int                          as units,
         coalesce(round(sum(quantity * unit_price), 2), 0)::float8 as revenue
  from lines`;

type GroupRow = z.infer<typeof groupSchema> & { group_count: number };

export function registerGetSalesSummary(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  // Step 9: shows the SalesChart widget with the result (see list-orders.ts).
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Summarize the signed-in company's sales for any date range and show them to the user as a sales CHART (in apps that display widgets; others get the same numbers as text): revenue, orders and units per month, per product (with its category) or per customer (with their city), plus the totals for the whole range. Amounts are in US dollars. Use this when the user asks how sales are going, wants a chart or trend, or asks for best sellers or top customers: group_by month for trends over time, product or customer for rankings. The chart lets the user switch between those three views itself. Each call covers one date range. To see individual orders use list_orders (a table); to enter an order use open_order_form. It only reads data, and only this company's.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.salesChart.uri } },
    },
    withErrorHandling("get_sales_summary", async ({ group_by, from, to, limit }: Input) => {
      const rangeProblem = dateRangeProblem(from, to);
      if (rangeProblem) return toolError(rangeProblem);

      const params = [tenant.orgId, from ?? null, to ?? null];
      const [rows, totals] = await forTenant({ tenant, databaseUrl }, async (db) => [
        (await db.query<GroupRow>(groupsSql(group_by), [...params, limit])).rows,
        (await db.query<z.infer<typeof outputSchema>["totals"]>(TOTALS_SQL, params)).rows[0]!,
      ] as const, { readOnly: true });

      // Months were picked newest first (so "limit" keeps the latest ones), but read best oldest first.
      const ordered = group_by === "month" ? [...rows].reverse() : rows;
      const groups = ordered.map(({ group_count: _count, ...group }) => group);
      const groupsNotShown = Math.max((rows[0]?.group_count ?? 0) - groups.length, 0);

      const result = { group_by, groups, groups_not_shown: groupsNotShown, totals };
      const range = from || to ? ` from ${from ?? "the first order"} to ${to ?? "the latest order"}` : "";
      const text =
        totals.orders === 0
          ? `${tenant.orgName} has no sales${range}.`
          : [
              `${tenant.orgName} sales by ${group_by}${range}: ${totals.orders} orders, ${totals.units} units, $${totals.revenue.toFixed(2)} in total.`,
              ...groups.map((g) => `${g.label}${g.detail ? ` (${g.detail})` : ""}: $${g.revenue.toFixed(2)}, ${g.orders} orders, ${g.units} units`),
              groupsNotShown > 0 ? `${groupsNotShown} more ${group_by === "month" ? "earlier months" : `${group_by}s`} not shown; the totals include them.` : "",
            ]
              .filter(Boolean)
              .join("\n");
      return { content: [{ type: "text", text }], structuredContent: result };
    }, { tenant }),
  );
}

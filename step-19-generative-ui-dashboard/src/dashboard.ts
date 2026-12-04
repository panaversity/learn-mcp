/**
 * Step 19: the dashboard, as data the model composes.
 *
 * The bootcamp's north star is generative UI: the person says what they want to
 * know, the model picks the screen, and the server fills it with live data. This
 * file is the server's half of that deal.
 *
 * There are two design choices worth reading before the code:
 *
 * 1. **The screen is data, not HTML.** `buildDashboard` returns a list of cards
 *    (`kpi`, `chart`, `table`, `report`) rather than a page. One widget
 *    (`widgets/dashboard.tsx`) knows how to draw each kind, so a new intent is a
 *    new composition of the same parts, not a new page to bundle and ship. The
 *    parts are small and described, which is what lets the model choose well.
 *
 * 2. **Everything stays inside the caller's company.** The tool that calls this
 *    runs inside `db.forTenant(orgId, ...)`, and every statement here takes the
 *    company as `$1`, exactly as the rest of the server does. Row-level security
 *    is the second lock. No intent, card or row ever names another company.
 *
 * The intents deliberately draw on all four stores the server already has:
 * Neon (sales), the caller's Durable Object (draft order), the queue tables
 * (import progress) and the Workflow's reports table. That is the point of the
 * step: one dashboard, fed by everything, chosen by intent.
 */
import type { Row } from "./db";
import {
  COUNT_IMPORT_FAILURES_SQL,
  IMPORT_FAILURES_SQL,
  LATEST_IMPORT_SQL,
  MAX_REPORTED_FAILURES,
  describeImport,
  type ImportStatus,
} from "./imports";
import { listOrdersQuery, salesSummaryQuery } from "./orders";
import { LATEST_REPORT_SQL, describeReportStatus, type ReportRecord } from "./reports";
import { questionQuery } from "./sales";
import type { Draft } from "./user-state";

/** ---------------------------------------------------------------------------
 * The intents: what a person can ask to see
 *
 * Ten of them, each one a real question a sales manager asks. `description` is
 * written for the model, not for a menu: it says when to choose this intent and
 * what it will show. The tool's enum lists these, so they are prompts too.
 * ------------------------------------------------------------------------- */

export const DASHBOARD_INTENTS = [
  "revenue_overview",
  "sales_trend",
  "top_products",
  "top_customers",
  "category_mix",
  "city_breakdown",
  "recent_orders",
  "draft_order",
  "import_status",
  "report_status",
] as const;

export type DashboardIntent = (typeof DASHBOARD_INTENTS)[number];

export type IntentGuide = {
  /** The screen's heading. */
  title: string;
  /** For the model: when this intent is the right screen. */
  description: string;
  /** Which card kinds it composes, in order. Used by the docs and the tests. */
  cards: DashboardCardKind[];
  /** Where the data comes from, for the architecture table in DASHBOARD.md. */
  source: "neon" | "durable object" | "queue" | "workflow";
};

export const DASHBOARD_INTENT_GUIDE: Record<DashboardIntent, IntentGuide> = {
  revenue_overview: {
    title: "Revenue overview",
    description:
      "The whole business at a glance: revenue, orders, average order value and customers, plus revenue per month. Use it when someone asks how the company is doing, for a general dashboard, or when they want one screen with the headline numbers.",
    cards: ["kpi", "chart"],
    source: "neon",
  },
  sales_trend: {
    title: "Sales trend",
    description:
      "Revenue and orders month by month, with the best and weakest month and the change from the first month to the last. Use it for 'how is the trend', 'are we growing', or a period comparison.",
    cards: ["chart", "report"],
    source: "neon",
  },
  top_products: {
    title: "Top products",
    description:
      "The products that earn the most, ranked by revenue, as a chart and a table with units and category. Use it for 'what sells best', 'where should we focus', or a product review.",
    cards: ["chart", "table"],
    source: "neon",
  },
  top_customers: {
    title: "Top customers",
    description:
      "The customers who spend the most, ranked by revenue, with order counts and cities. Use it for 'who are our best customers', account reviews, or a loyalty conversation.",
    cards: ["chart", "table"],
    source: "neon",
  },
  category_mix: {
    title: "Category mix",
    description:
      "Revenue, units and orders per product category, as a chart and a table. Use it when someone asks which part of the catalogue earns the most, or how the business is split.",
    cards: ["chart", "table"],
    source: "neon",
  },
  city_breakdown: {
    title: "Sales by city",
    description:
      "Orders, customers and revenue per city, as a table with a chart above it. Use it for 'where are our customers', regional comparisons, or planning a territory.",
    cards: ["chart", "table"],
    source: "neon",
  },
  recent_orders: {
    title: "Recent orders",
    description:
      "The newest orders for this company as a table: date, order, customer, city, units and total. Use it when someone wants to look at the order book rather than totals, or asks what came in lately.",
    cards: ["table"],
    source: "neon",
  },
  draft_order: {
    title: "Your draft order",
    description:
      "The signed-in user's draft order from their own Durable Object: the customer, every line and its quantity, and whether it is ready to submit. Use it when someone asks what is in their draft, or wants to review an order before saving it.",
    cards: ["report", "table"],
    source: "durable object",
  },
  import_status: {
    title: "Bulk import status",
    description:
      "Progress of the signed-in user's latest bulk order import: rows done, rows failed and why, and whether it has finished. Use it when someone asks how their import is going or which rows were rejected.",
    cards: ["report", "table"],
    source: "queue",
  },
  report_status: {
    title: "Year-end report status",
    description:
      "The latest year-end sales report run for this company: its current step, whether it is waiting for approval, and, once published, its totals by month. Use it when someone asks about the annual report, the workflow, or last year's numbers.",
    cards: ["report", "kpi", "table"],
    source: "workflow",
  },
};

/** ---------------------------------------------------------------------------
 * The cards: a small, closed vocabulary
 *
 * Four kinds, one props shape each, and the same three formats everywhere. The
 * widget library draws them and nothing else, which is how a "generated"
 * dashboard stays safe: the model chooses a composition, never markup.
 * ------------------------------------------------------------------------- */

export type CardFormat = "money" | "count" | "text";
export type DashboardCardKind = "kpi" | "chart" | "table" | "report";

export type DashboardCard =
  | {
      kind: "kpi";
      id: string;
      title: string;
      value: number | string;
      format: CardFormat;
      note?: string;
    }
  | {
      kind: "chart";
      id: string;
      title: string;
      /** Which key of each row is the label, which is the number. */
      label_key: string;
      value_key: string;
      format: CardFormat;
      rows: Row[];
      note?: string;
    }
  | {
      kind: "table";
      id: string;
      title: string;
      columns: { key: string; label: string; format: CardFormat }[];
      rows: Row[];
      note?: string;
    }
  | {
      kind: "report";
      id: string;
      title: string;
      body: string;
      facts?: { label: string; value: string }[];
      tone?: "info" | "warning";
    };

export type DashboardView = {
  title: string;
  subtitle: string;
  cards: DashboardCard[];
};

type DashboardQuery = <T extends Row = Row>(text: string, params?: unknown[]) => Promise<T[]>;

export type DashboardRequest = {
  intent: DashboardIntent;
  orgId: string;
  orgName: string;
  /** The caller, needed by the two reads that are per user (import, report). */
  userId: string;
  from?: string;
  to?: string;
  /** Already inside the company's transaction: see `forTenant` in src/db.ts. */
  query: DashboardQuery;
  /** The caller's Durable Object draft; a function, because it is another hop. */
  draft: () => Promise<Draft | null>;
};

/** ---------------------------------------------------------------------------
 * SQL this step adds
 * ------------------------------------------------------------------------- */

/**
 * The four headline numbers, over an optional period. They cannot be summed from
 * the month rows alone: `customers` counts distinct buyers across the whole
 * period, and an average order value needs the order count of the same period.
 */
export const DASHBOARD_TOTALS_SQL = `select
    coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 as revenue,
    count(distinct o.order_id)::int as orders,
    count(distinct o.customer_id)::int as customers,
    coalesce(sum(i.quantity), 0)::int as units
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 where o.org_id = $1
   and ($2::date is null or o.order_date >= $2::date)
   and ($3::date is null or o.order_date <= $3::date)`;

/** ---------------------------------------------------------------------------
 * Card builders
 * ------------------------------------------------------------------------- */

const kpi = (
  id: string,
  title: string,
  value: number | string,
  format: CardFormat,
  note?: string,
): DashboardCard => ({ kind: "kpi", id, title, value, format, ...(note ? { note } : {}) });

const chart = (
  id: string,
  title: string,
  labelKey: string,
  valueKey: string,
  format: CardFormat,
  rows: Row[],
  note?: string,
): DashboardCard => ({
  kind: "chart",
  id,
  title,
  label_key: labelKey,
  value_key: valueKey,
  format,
  rows,
  ...(note ? { note } : {}),
});

const table = (
  id: string,
  title: string,
  columns: { key: string; label: string; format: CardFormat }[],
  rows: Row[],
  note?: string,
): DashboardCard => ({ kind: "table", id, title, columns, rows, ...(note ? { note } : {}) });

const report = (
  id: string,
  title: string,
  body: string,
  extra: { facts?: { label: string; value: string }[]; tone?: "info" | "warning" } = {},
): DashboardCard => ({ kind: "report", id, title, body, ...extra });

const num = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const fixed = (value: number): number => Math.round(value * 100) / 100;

/** A number the model can quote, in the same shape the cards use. */
const money = (value: number): string =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);

const count = (value: number): string => new Intl.NumberFormat("en-US").format(value);

/** A markdown table for the text content, so a host without MCP Apps loses nothing. */
const markdownTable = (rows: Row[], columns: { key: string; label: string }[]): string => {
  if (rows.length === 0) return "_No rows for this company._";
  const head = `| ${columns.map((column) => column.label).join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map(
    (row) => `| ${columns.map((column) => String(row[column.key] ?? "—")).join(" | ")} |`,
  );
  return [head, divider, ...body].join("\n");
};

/** ---------------------------------------------------------------------------
 * buildDashboard: one intent in, one screen's worth of cards out
 * ------------------------------------------------------------------------- */

export async function buildDashboard({
  intent,
  orgId,
  orgName,
  userId,
  from,
  to,
  query,
  draft,
}: DashboardRequest): Promise<DashboardView> {
  const guide = DASHBOARD_INTENT_GUIDE[intent];
  const period = from || to ? `${from ?? "start"} to ${to ?? "today"}` : "the whole year so far";

  switch (intent) {
    case "revenue_overview": {
      const [totals] = await query<Row>(DASHBOARD_TOTALS_SQL, [orgId, from ?? null, to ?? null]);
      const revenue = num(totals?.revenue);
      const orders = num(totals?.orders);
      const months = salesSummaryQuery(orgId, "month", { from, to, limit: 12 });
      const monthRows = await query<Row>(months.text, months.params);

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          kpi("revenue", "Revenue", fixed(revenue), "money"),
          kpi("orders", "Orders", orders, "count"),
          kpi(
            "average-order-value",
            "Average order value",
            orders > 0 ? fixed(revenue / orders) : 0,
            "money",
            orders > 0 ? undefined : "No orders in this period.",
          ),
          kpi("customers", "Customers who bought", num(totals?.customers), "count"),
          chart("revenue-by-month", "Revenue by month", "month", "revenue", "money", monthRows),
        ],
      };
    }

    case "sales_trend": {
      const months = salesSummaryQuery(orgId, "month", { from, to, limit: 12 });
      const rows = await query<Row>(months.text, months.params);

      if (rows.length === 0) {
        return {
          title: guide.title,
          subtitle: `${orgName} · ${period}`,
          cards: [
            report(
              "no-sales",
              "No sales in this period",
              `${orgName} has no orders between ${from ?? "the start"} and ${to ?? "today"}. An admin can load the sample year with seed_my_company_data, or widen the dates.`,
              { tone: "warning" },
            ),
          ],
        };
      }

      const ranked = [...rows].sort((a, b) => num(b.revenue) - num(a.revenue));
      const best = ranked[0]!;
      const worst = ranked[ranked.length - 1]!;
      const first = rows[0]!;
      const last = rows[rows.length - 1]!;
      const change =
        num(first.revenue) > 0 ? ((num(last.revenue) - num(first.revenue)) / num(first.revenue)) * 100 : 0;

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          chart("revenue-by-month", "Revenue by month", "month", "revenue", "money", rows),
          report(
            "trend-reading",
            "What the trend says",
            [
              `${rows.length} month${rows.length === 1 ? " has" : "s have"} sales in this period.`,
              `Best month: ${String(best.month)} (${money(num(best.revenue))}, ${count(num(best.orders))} orders).`,
              `Weakest month: ${String(worst.month)} (${money(num(worst.revenue))}, ${count(num(worst.orders))} orders).`,
              `Revenue moved ${change >= 0 ? "up" : "down"} ${Math.abs(fixed(change))}% from ${String(first.month)} to ${String(last.month)}.`,
            ].join(" "),
            {
              facts: [
                { label: "Total revenue", value: money(rows.reduce((sum, row) => sum + num(row.revenue), 0)) },
                { label: "Total orders", value: count(rows.reduce((sum, row) => sum + num(row.orders), 0)) },
              ],
            },
          ),
        ],
      };
    }

    case "top_products": {
      const summary = salesSummaryQuery(orgId, "product", { from, to, limit: 8 });
      const rows = await query<Row>(summary.text, summary.params);
      const total = rows.reduce((sum, row) => sum + num(row.revenue), 0);

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          chart("products-by-revenue", "Revenue by product", "product", "revenue", "money", rows),
          table(
            "product-table",
            "Products ranked",
            [
              { key: "product", label: "Product", format: "text" },
              { key: "category", label: "Category", format: "text" },
              { key: "units_sold", label: "Units", format: "count" },
              { key: "orders", label: "Orders", format: "count" },
              { key: "revenue", label: "Revenue", format: "money" },
            ],
            rows,
            rows.length === 0
              ? "No products sold in this period."
              : `${money(fixed(total))} across the top ${rows.length} product${rows.length === 1 ? "" : "s"}.`,
          ),
        ],
      };
    }

    case "top_customers": {
      const summary = salesSummaryQuery(orgId, "customer", { from, to, limit: 8 });
      const rows = await query<Row>(summary.text, summary.params);

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          chart("customers-by-revenue", "Revenue by customer", "customer", "revenue", "money", rows),
          table(
            "customer-table",
            "Customers ranked",
            [
              { key: "customer", label: "Customer", format: "text" },
              { key: "city", label: "City", format: "text" },
              { key: "orders", label: "Orders", format: "count" },
              { key: "units", label: "Units", format: "count" },
              { key: "revenue", label: "Revenue", format: "money" },
            ],
            rows,
            rows.length === 0 ? "No customer bought in this period." : undefined,
          ),
        ],
      };
    }

    case "category_mix": {
      const question = questionQuery("revenue_by_category", orgId, 10);
      const rows = await query<Row>(question.text, question.params);

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          chart("categories-by-revenue", "Revenue by category", "category", "revenue", "money", rows),
          table(
            "category-table",
            "Categories",
            [
              { key: "category", label: "Category", format: "text" },
              { key: "units_sold", label: "Units", format: "count" },
              { key: "orders", label: "Orders", format: "count" },
              { key: "revenue", label: "Revenue", format: "money" },
            ],
            rows,
          ),
        ],
      };
    }

    case "city_breakdown": {
      const question = questionQuery("orders_by_city", orgId, 10);
      const rows = await query<Row>(question.text, question.params);

      return {
        title: guide.title,
        subtitle: `${orgName} · ${period}`,
        cards: [
          chart("cities-by-revenue", "Revenue by city", "city", "revenue", "money", rows),
          table(
            "city-table",
            "Cities",
            [
              { key: "city", label: "City", format: "text" },
              { key: "customers", label: "Customers", format: "count" },
              { key: "orders", label: "Orders", format: "count" },
              { key: "revenue", label: "Revenue", format: "money" },
            ],
            rows,
          ),
        ],
      };
    }

    case "recent_orders": {
      // One extra row tells us whether another page exists, without a second query.
      const pageSize = 20;
      const orderQuery = listOrdersQuery(orgId, { from, to, limit: pageSize });
      const fetched = await query<Row>(orderQuery.text, orderQuery.params);
      const rows = fetched.slice(0, pageSize);
      const hasMore = fetched.length > pageSize;

      return {
        title: guide.title,
        subtitle: `${orgName} · newest first`,
        cards: [
          table(
            "orders-table",
            "Orders",
            [
              { key: "order_date", label: "Date", format: "text" },
              { key: "order_id", label: "Order", format: "text" },
              { key: "customer", label: "Customer", format: "text" },
              { key: "city", label: "City", format: "text" },
              { key: "units", label: "Units", format: "count" },
              { key: "total", label: "Total", format: "money" },
            ],
            rows,
            rows.length === 0
              ? "This company has no orders yet."
              : `${rows.length} order${rows.length === 1 ? "" : "s"}${hasMore ? "; more pages exist, ask list_orders for the next one." : "; that is the newest page."}`,
          ),
        ],
      };
    }

    case "draft_order": {
      const current = await draft();

      if (!current || current.items.length === 0) {
        return {
          title: guide.title,
          subtitle: orgName,
          cards: [
            report(
              "empty-draft",
              "No draft order",
              `There is no draft order for ${orgName} right now. Use add_to_draft to start one, or open_order_form when the person would rather pick from lists.`,
            ),
          ],
        };
      }

      const rows = current.items.map((item, index) => ({
        line: index + 1,
        product_id: item.product_id,
        quantity: item.quantity,
      }));

      return {
        title: guide.title,
        subtitle: orgName,
        cards: [
          report(
            "draft-summary",
            "Draft order",
            `The draft for ${orgName} has ${current.items.length} line${current.items.length === 1 ? "" : "s"} and ${
              current.customer_id ? `customer ${current.customer_id}` : "no customer yet"
            }. Nothing is saved in the sales database until submit_draft. Last changed ${current.updated_at}.`,
            {
              tone: current.customer_id ? "info" : "warning",
              facts: [
                { label: "Customer", value: current.customer_id ?? "not chosen" },
                { label: "Lines", value: count(current.items.length) },
              ],
            },
          ),
          table(
            "draft-lines",
            "Lines",
            [
              { key: "line", label: "Line", format: "count" },
              { key: "product_id", label: "Product", format: "text" },
              { key: "quantity", label: "Quantity", format: "count" },
            ],
            rows,
          ),
        ],
      };
    }

    case "import_status": {
      // Per-user on purpose: you see your own imports, never a colleague's.
      const [latest] = await query<Row>(LATEST_IMPORT_SQL, [orgId, userId]);

      if (!latest) {
        return {
          title: guide.title,
          subtitle: orgName,
          cards: [
            report(
              "no-import",
              "No bulk import yet",
              `You have not started a bulk import in ${orgName}. Send CSV text to bulk_import_orders to start one, then ask again.`,
            ),
          ],
        };
      }

      const status = latest as unknown as ImportStatus;
      const [failureCount] = await query<Row>(COUNT_IMPORT_FAILURES_SQL, [orgId, status.import_id]);
      const failedTotal = num(failureCount?.failed);
      const failures =
        failedTotal > 0
          ? await query<Row>(IMPORT_FAILURES_SQL, [orgId, status.import_id, MAX_REPORTED_FAILURES])
          : [];
      const remaining = Math.max(0, status.total_rows - status.done_rows - status.failed_rows);

      return {
        title: guide.title,
        subtitle: `${orgName} · import ${status.import_id}`,
        cards: [
          report("import-summary", "Import progress", describeImport(status, failures), {
            tone: status.status === "refused" || status.status === "failed" ? "warning" : "info",
            facts: [
              { label: "Status", value: status.status.replaceAll("_", " ") },
              { label: "Done", value: `${count(status.done_rows)} of ${count(status.total_rows)}` },
              { label: "Failed", value: count(failedTotal) },
              { label: "Remaining", value: count(remaining) },
            ],
          }),
          table(
            "import-failures",
            "Rejected rows",
            [
              { key: "row_no", label: "Row", format: "count" },
              { key: "reason", label: "Reason", format: "text" },
            ],
            failures,
            failures.length === 0
              ? "No rejected rows so far."
              : `${count(failedTotal)} row${failedTotal === 1 ? "" : "s"} rejected; the first ${failures.length} are listed.`,
          ),
        ],
      };
    }

    case "report_status": {
      // Also per user: the report you started, or the one you last asked about.
      const [record] = await query<Row>(LATEST_REPORT_SQL, [orgId, userId]);

      if (!record) {
        return {
          title: guide.title,
          subtitle: orgName,
          cards: [
            report(
              "no-report",
              "No year-end report yet",
              `You have not started a sales report in ${orgName}. Call start_sales_report with a year to begin one; an admin approves it before it is published.`,
            ),
          ],
        };
      }

      const typed = record as unknown as ReportRecord;
      const summary = typed.summary;
      const cards: DashboardCard[] = [
        report("report-summary", `Year-end report ${typed.report_year}`, describeReportStatus(typed), {
          tone: typed.status === "refused" || typed.status === "failed" ? "warning" : "info",
          facts: [
            { label: "Status", value: typed.status.replaceAll("_", " ") },
            { label: "Year", value: String(typed.report_year) },
            { label: "Step", value: typed.current_step ?? "—" },
          ],
        }),
      ];

      if (summary) {
        cards.push(
          kpi("report-revenue", "Reported revenue", fixed(num(summary.totals.revenue)), "money"),
          kpi("report-orders", "Reported orders", num(summary.totals.orders), "count"),
          table(
            "report-months",
            "Revenue by month",
            [
              { key: "month", label: "Month", format: "text" },
              { key: "orders", label: "Orders", format: "count" },
              { key: "revenue", label: "Revenue", format: "money" },
            ],
            summary.by_month as unknown as Row[],
          ),
        );
      }

      return { title: guide.title, subtitle: `${orgName} · ${typed.report_year}`, cards };
    }
  }
}

/** ---------------------------------------------------------------------------
 * Text fallback
 *
 * A host without MCP Apps shows `content`. It has to stand on its own: the same
 * numbers, in the same order, with no reference to a screen the reader cannot
 * see.
 * ------------------------------------------------------------------------- */

export function dashboardText(view: DashboardView, company: string): string {
  const blocks: string[] = [`${view.title} for ${company} (${view.subtitle}).`];

  for (const card of view.cards) {
    switch (card.kind) {
      case "kpi": {
        const value = card.format === "money" ? money(num(card.value)) : card.format === "count" ? count(num(card.value)) : String(card.value);
        blocks.push(`- ${card.title}: ${value}${card.note ? ` (${card.note})` : ""}`);
        break;
      }
      case "chart": {
        blocks.push(`\n${card.title}:`);
        blocks.push(
          markdownTable(
            card.rows.map((row) => ({
              label: row[card.label_key],
              // The chart is a number with a unit; the text has to carry both.
              value:
                card.format === "money"
                  ? money(num(row[card.value_key]))
                  : card.format === "count"
                    ? count(num(row[card.value_key]))
                    : row[card.value_key],
            })),
            [
              { key: "label", label: "Row" },
              { key: "value", label: "Value" },
            ],
          ),
        );
        break;
      }
      case "table": {
        blocks.push(`\n${card.title}:`);
        blocks.push(markdownTable(card.rows, card.columns));
        if (card.note) blocks.push(card.note);
        break;
      }
      case "report": {
        blocks.push(`\n${card.title}: ${card.body}`);
        if (card.facts?.length) {
          blocks.push(card.facts.map((fact) => `${fact.label}: ${fact.value}`).join(" · "));
        }
        break;
      }
    }
  }

  blocks.push(
    "\nThis dashboard is also drawn as a screen in hosts that support MCP Apps; ask for another intent to change the screen.",
  );
  return blocks.join("\n");
}

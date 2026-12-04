/**
 * Step 09 + step 19: the widgets, as MCP resources.
 *
 * A tool and its screen are two separate registrations:
 *
 * - the tool declares `_meta.ui.resourceUri` (see src/index.ts), which tells the
 *   host "this result has a screen";
 * - the resource serves the page itself, with the MCP Apps mime type, which is
 *   how the host knows to render it in a sandboxed iframe instead of printing it.
 *
 * Step 19 adds `dashboard.html`: one page that draws whatever cards the server
 * sends. The three screens from step 09 stay, because a fixed screen is still the
 * right answer when the question is fixed (an order form should not be
 * reinvented every time someone places an order). The dashboard is for the open
 * questions.
 *
 * The pages are built from `widgets/*.tsx` by `npm run build:widgets`. Wrangler
 * imports each one as text (the `rules` entry in wrangler.jsonc), so the Worker
 * carries the finished HTML with it and serves no other files.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import dashboardHtml from "../widgets/dist/dashboard.html";
import orderFormHtml from "../widgets/dist/order-form.html";
import planHtml from "../widgets/dist/plan.html";
import ordersTableHtml from "../widgets/dist/orders-table.html";
import salesChartHtml from "../widgets/dist/sales-chart.html";

/**
 * The MCP Apps resource type, defined by the extension's specification. A host
 * that sees this mime type renders the resource in an iframe; any other mime
 * type is shown as plain text, so this string is what makes a widget a widget.
 */
export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

/** One stable URI per screen. Tools point at these, resources serve them. */
export const WIDGET_URIS = {
  dashboard: "ui://widgets/dashboard.html",
  plan: "ui://widgets/plan.html",
  orders: "ui://widgets/orders-table.html",
  chart: "ui://widgets/sales-chart.html",
  orderForm: "ui://widgets/order-form.html",
} as const;

const WIDGETS = [
  {
    name: "stockroom-plan",
    uri: WIDGET_URIS.plan,
    title: "Plan and usage",
    description:
      "This company's plan, its monthly call allowance and how much of it is used, with the plans it could move to. No checkout: payment happens on Stripe's page.",
    html: planHtml,
  },
  {
    name: "stockroom-dashboard",
    uri: WIDGET_URIS.dashboard,
    title: "Sales dashboard",
    description:
      "The intent-driven dashboard: KPI cards, charts, tables and a short written note, composed by the server for the intent the person asked for.",
    html: dashboardHtml,
  },
  {
    name: "stockroom-orders-table",
    uri: WIDGET_URIS.orders,
    title: "Orders table",
    description:
      "A page of this company's orders, newest first, with customer, city, units and total.",
    html: ordersTableHtml,
  },
  {
    name: "stockroom-sales-chart",
    uri: WIDGET_URIS.chart,
    title: "Sales chart",
    description:
      "Revenue bars grouped by month, product or customer, with the total for the rows shown.",
    html: salesChartHtml,
  },
  {
    name: "stockroom-order-form",
    uri: WIDGET_URIS.orderForm,
    title: "New order form",
    description:
      "An interactive order form filled with this company's customers and catalogue; Save calls create_order.",
    html: orderFormHtml,
  },
];

export function registerWidgetResources(server: McpServer): void {
  for (const widget of WIDGETS) {
    server.registerResource(
      widget.name,
      widget.uri,
      {
        title: widget.title,
        description: `${widget.description} Renders in hosts that support MCP Apps; other hosts use the tool's text instead.`,
        mimeType: WIDGET_MIME_TYPE,
        // The host draws its own card around the page; a border inside it would
        // double up. This is a hint, not a requirement.
        _meta: { ui: { prefersBorder: false } },
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: WIDGET_MIME_TYPE, text: widget.html }],
      }),
    );
  }
}

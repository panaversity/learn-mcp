import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
// Built by `npm run build:widgets` (scripts/build-widgets.mjs) into dist/,
// one self-contained HTML file per widget, imported here as text.
import orderFormHtml from "../../dist/widgets/order-form.html";
import ordersTableHtml from "../../dist/widgets/orders-table.html";
import salesChartHtml from "../../dist/widgets/sales-chart.html";
import taskStatusHtml from "../../dist/widgets/task-status.html";

/**
 * The widgets this server can show, by ui:// URI. A tool links to one with
 * `_meta.ui.resourceUri`; the host reads the resource and renders it in a
 * sandboxed iframe next to the tool's result.
 *
 * The HTML is the same for every company and holds no data: each widget gets
 * its data only from tool results, which are scoped to the caller's company.
 */
export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    title: "Orders table",
    description: "Table of the signed-in company's orders (list_orders): number, date, customer, lines, units, total, with Load more.",
    html: ordersTableHtml,
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    title: "Sales chart",
    description: "Chart of the signed-in company's revenue (get_sales_summary): columns per month, or ranked bars per product or customer.",
    html: salesChartHtml,
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    title: "Order form",
    description: "Order-entry form (open_order_form): the user picks customer, products and quantities and presses Create order, which calls create_order.",
    html: orderFormHtml,
  },
  // Step 14: a report being built in the background (generate_sales_report,
  // and start_sales_report as the fallback). It follows the report with
  // get_report_status until it is built, then shows it.
  taskStatus: {
    uri: "ui://stockroom/task-status.html",
    title: "Report status",
    description: "Progress of a sales report being built in the background (generate_sales_report), then the finished report: revenue, best month, top products and customers.",
    html: taskStatusHtml,
  },
} as const;

export function registerWidgetResources(server: McpServer): void {
  for (const widget of Object.values(WIDGETS)) {
    registerAppResource(
      server,
      widget.title,
      widget.uri,
      {
        description: widget.description,
        // No external origins: everything is inlined, so the host's default
        // block-all Content Security Policy is exactly what we want.
        _meta: { ui: { csp: {} } },
      },
      async () => ({
        contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html }],
      }),
    );
  }
}

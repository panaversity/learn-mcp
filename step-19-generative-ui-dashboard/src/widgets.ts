// Step 09/19 MCP Apps. Self-contained React widget bundles as `ui://` resources; tools linked via _meta.ui.resourceUri
// (registerAppTool). Standard @modelcontextprotocol/ext-apps only; no Claude/ChatGPT-specific. Tenant re-checked server-side.
// Widget HTML is bundled at build time (src/widget-html.generated.ts): Workers have no project filesystem at runtime.
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widget-html.generated.js";

export { RESOURCE_MIME_TYPE };

export const WIDGETS = {
  kpiCard: { uri: "ui://kpi-card", file: "kpi-card", tool: "get_sales_summary" },
  ordersTable: { uri: "ui://orders-table", file: "orders-table", tool: "list_orders" },
  salesChart: { uri: "ui://sales-chart", file: "sales-chart", tool: "get_sales_summary" },
  orderForm: { uri: "ui://order-form", file: "order-form", tool: "create_order" },
  report: { uri: "ui://sales-report", file: "sales-report", tool: "answer_business_question" },
} as const;

function widgetHtml(file: string): string {
  return WIDGET_HTML[file] ?? `<!doctype html><meta charset="utf-8"><div id="root">Widget not built. Run npm run build:widgets.</div>`;
}

export function registerWidgets(server: McpServer): void {
  const entries: Array<[string, string, string]> = [
    ["KpiCard", WIDGETS.kpiCard.uri, WIDGETS.kpiCard.file],
    ["OrdersTable", WIDGETS.ordersTable.uri, WIDGETS.ordersTable.file],
    ["SalesChart", WIDGETS.salesChart.uri, WIDGETS.salesChart.file],
    ["OrderForm", WIDGETS.orderForm.uri, WIDGETS.orderForm.file],
    ["SalesReport", WIDGETS.report.uri, WIDGETS.report.file],
  ];
  for (const [name, uri, file] of entries) {
    registerAppResource(server, name, uri, {}, async () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml(file) }] }));
  }
}

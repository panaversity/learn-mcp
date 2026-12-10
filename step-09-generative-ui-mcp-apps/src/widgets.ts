// Step 09 MCP Apps. Self-contained React widget bundles as `ui://` resources; tools linked via _meta.ui.resourceUri
// (registerAppTool). Standard @modelcontextprotocol/ext-apps only; no Claude/ChatGPT-specific. Tenant re-checked server-side.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widgets-html.gen.js";

export { RESOURCE_MIME_TYPE };

export const WIDGETS = {
  ordersTable: { uri: "ui://orders-table", file: "orders-table", tool: "list_orders" },
  salesChart: { uri: "ui://sales-chart", file: "sales-chart", tool: "get_sales_summary" },
  orderForm: { uri: "ui://order-form", file: "order-form", tool: "create_order" },
} as const;

function widgetHtml(file: string): string {
  // Prefer HTML embedded at build time: Cloudflare Workers has no runtime filesystem, and
  // `npm run build:widgets` always runs before bundling/deploy. Falls back to reading the
  // freshly built file (Node / wrangler dev) and then to a clear "not built" notice.
  const embedded = WIDGET_HTML[file];
  if (embedded) return embedded;
  const path = join(process.cwd(), "widgets", "dist", `${file}.html`);
  try { return readFileSync(path, "utf8"); } catch { return `<!doctype html><meta charset="utf-8"><div id="root">Widget not built. Run npm run build:widgets.</div>`; }
}

export function registerWidgets(server: McpServer): void {
  const entries: Array<[string, string, string]> = [
    ["OrdersTable", WIDGETS.ordersTable.uri, WIDGETS.ordersTable.file],
    ["SalesChart", WIDGETS.salesChart.uri, WIDGETS.salesChart.file],
    ["OrderForm", WIDGETS.orderForm.uri, WIDGETS.orderForm.file],
  ];
  for (const [name, uri, file] of entries) {
    registerAppResource(server, name, uri, {}, async () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml(file) }] }));
  }
}

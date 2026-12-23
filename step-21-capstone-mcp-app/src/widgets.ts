// MCP Apps: the four inventory widgets as `ui://` resources, linked from tools via _meta.ui.resourceUri.
// Standard @modelcontextprotocol/ext-apps only; the server re-checks the caller's company for every tool call.
// Widget HTML is bundled at build time (src/widget-html.generated.ts): Workers have no project filesystem at runtime.
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widget-html.generated.js";

export function registerWidgets(server: McpServer): void {
  const entries = [
    ["Stock table", "ui://inventory/stock", "stock-table"],
    ["Reorder form", "ui://inventory/reorder", "reorder-form"],
    ["Purchase order card", "ui://inventory/purchase-order", "purchase-order-card"],
    ["Inventory KPI dashboard", "ui://inventory/kpis", "inventory-kpi"],
  ] as const;
  for (const [name, uri, file] of entries) {
    registerAppResource(server, name, uri, {}, async () => {
      const html = WIDGET_HTML[file] ?? "<!doctype html><meta charset=\"utf-8\"><p>Widget bundle not built; run npm run build:widgets.</p>";
      return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] };
    });
  }
}

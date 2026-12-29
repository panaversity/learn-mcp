import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML, WIDGET_URIS, type WidgetName } from "./widgets.generated";

const WIDGET_TITLES: Record<WidgetName, string> = {
  directory: "Directory listing",
  "inventory-dashboard": "Inventory dashboard",
  "po-card": "Purchase order card",
  "reorder-form": "Reorder form",
  "stock-table": "Stock table",
  "event-feed": "Recent events",
  "report": "Job report",
  "plan": "Plan and usage"
};

const WIDGET_DESCRIPTIONS: Record<WidgetName, string> = {
  directory: "Stockroom Inventory directory submission details, supported screens and review materials. Use for directory listing preparation.",
  "inventory-dashboard": "Low-stock count, stock value, open and pending-approval purchase orders, and recent stock movements for the signed-in company; shown for get_inventory_dashboard. Pick it for 'how are we doing' questions; use stock-table for individual SKUs and po-card for one order.",
  "po-card": "One purchase order with its supplier, status, lines, totals, and approve or receive buttons; shown for get_purchase_order, create_purchase_order, approve_purchase_order and receive_purchase_order. Pick it when the user is working on a specific PO.",
  "reorder-form": "Low-stock items with editable order quantities and a button that asks create_purchase_order to build a PO; shown for find_low_stock and list_products with low_stock_only. Pick it when the user wants to decide what to reorder.",
  "stock-table": "Rows and columns, paged when the tool has more: products with on-hand and reorder points, suppliers with terms and lead times, or purchase orders. Pick it when the user wants individual records; use inventory-dashboard for totals.",
  "event-feed": "Newest-first feed of stock and purchase-order events; shown for event listing tools. Pick it for 'what happened recently' questions.",
  "report": "Status of a durable job with progress, the finished summary and any failures; shown for report and import status tools. Pick it when the user asks how background work is going.",
  "plan": "The company's plan, monthly usage allowance and units used so far this month; shown for get_my_plan. No checkout or payment form appears inside this widget."
};

export function registerWidgets(server: McpServer): void {
  for (const name of Object.keys(WIDGET_HTML) as WidgetName[]) {
    registerAppResource(
      server,
      WIDGET_TITLES[name],
      WIDGET_URIS[name],
      { description: WIDGET_DESCRIPTIONS[name] },
      async () => ({
        contents: [
          {
            uri: WIDGET_URIS[name],
            mimeType: RESOURCE_MIME_TYPE,
            text: WIDGET_HTML[name]
          }
        ]
      })
    );
  }
}

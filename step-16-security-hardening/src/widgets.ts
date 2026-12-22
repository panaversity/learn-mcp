import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML, WIDGET_URIS, type WidgetName } from "./widgets.generated";

const WIDGET_TITLES: Record<WidgetName, string> = {
  "event-feed": "Recent events",
  "orders-table": "Orders table",
  "sales-chart": "Sales chart",
  "order-form": "Order form",
  "task-status": "Report task status"
};

const WIDGET_DESCRIPTIONS: Record<WidgetName, string> = {
  "event-feed": "Newest-first feed of order and threshold events; shown for list_recent_events, with a button that starts a report task or opens a customer's orders.",
  "orders-table": "Table of sales orders with cursor paging; shown for list_orders results.",
  "sales-chart": "Bar chart of sales totals by month, product or customer; shown for get_sales_summary results.",
  "order-form": "Order entry form with customer and product pickers; shown for order_form and calls create_order through the host when submitted.",
  "task-status": "Progress of a sales report task, polled from get_report_status, then the finished report; shown for generate_sales_report results."
};

// Serves each built widget as a ui:// resource. Tools point at these URIs with
// _meta.ui.resourceUri; hosts that do not render apps simply keep the text result.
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

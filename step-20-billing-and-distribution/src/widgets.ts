import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML, WIDGET_URIS, type WidgetName } from "./widgets.generated";

const WIDGET_TITLES: Record<WidgetName, string> = {
  "kpi-card": "KPI card",
  "table": "Data table",
  "chart": "Chart",
  "form": "Order form",
  "report": "Job report",
  "event-feed": "Recent events",
  "plan": "Plan and usage"
};

// Written for the model, not the user: each one says what the widget shows,
// which tool renders it, and when to pick it over its neighbours.
const WIDGET_DESCRIPTIONS: Record<WidgetName, string> = {
  "kpi-card": "Scorecard of a period's revenue, orders and units, with the change against the previous period and progress against the company's sales target; shown for get_sales_kpis. Pick it for 'how are we doing' questions; use the chart when the user wants a trend or a ranking, not one scorecard.",
  "table": "Rows and columns, paged when the tool has more: orders from list_orders and cited policy passages from search_sales_policy. Pick it when the user wants individual records or citations; use the chart for totals and rankings.",
  "chart": "Bars of one measure per group (month, product, customer or a named business question); shown for get_sales_summary and answer_business_question. Pick it for trends and rankings; use the table for the underlying records and the KPI card for a scorecard.",
  "form": "Order entry form with customer and product pickers; shown for order_form and calls create_order through the host when submitted. Pick it when the user wants to enter or change an order interactively, or the customer and products are not settled.",
  "report": "Status of a durable job - a sales report or a bulk import - with progress, the finished summary and any failures; shown for generate_sales_report, get_report_status and get_import_status. Pick it when the user asks how background work is going or wants its result.",
  "event-feed": "Newest-first feed of order and threshold events, with buttons that start a report task or open a customer's orders; shown for list_recent_events. Pick it for 'what happened recently' questions, then follow up with the chart or the report.",
  "plan": "The company's plan, monthly usage unit allowance and units used so far this month; shown for get_my_plan. Pick it when the user asks about their plan, usage or limits. No checkout or payment form appears inside this widget."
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

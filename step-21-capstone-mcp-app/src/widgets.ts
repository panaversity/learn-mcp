/**
 * The four screens, as MCP resources.
 *
 * A tool and its screen are two separate registrations:
 *
 * - the tool declares `_meta.ui.resourceUri` (see src/index.ts), which tells the
 *   host "this result has a screen";
 * - the resource serves the page itself, with the MCP Apps mime type, which is
 *   how the host knows to render it in a sandboxed iframe instead of printing it.
 *
 * Three screens are fixed, because their question is fixed: the stock table, the
 * reorder form and a purchase order. The fourth is the dashboard, which draws
 * whatever cards the server sends, so one page answers five different intents.
 *
 * The pages are built from `widgets/*.tsx` by `npm run build:widgets`. Wrangler
 * imports each one as text (the `rules` entry in wrangler.jsonc), so the Worker
 * carries the finished HTML with it and serves no other files.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import dashboardHtml from "../widgets/dist/inventory-dashboard.html";
import poCardHtml from "../widgets/dist/po-card.html";
import reorderFormHtml from "../widgets/dist/reorder-form.html";
import stockTableHtml from "../widgets/dist/stock-table.html";

/**
 * The MCP Apps resource type. A host that sees this mime type renders the
 * resource in an iframe; any other mime type is shown as plain text, so this
 * string is what makes a widget a widget.
 */
export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

/** One stable URI per screen. Tools point at these, resources serve them. */
export const WIDGET_URIS = {
  stock: "ui://widgets/stock-table.html",
  reorderForm: "ui://widgets/reorder-form.html",
  purchaseOrder: "ui://widgets/po-card.html",
  dashboard: "ui://widgets/inventory-dashboard.html",
} as const;

const WIDGETS = [
  {
    name: "stockroom-stock-table",
    uri: WIDGET_URIS.stock,
    title: "Stock on hand",
    description:
      "Every product in this company with its on-hand count, reorder point, target level and status, plus a summary of what is low and what it is worth at cost.",
    html: stockTableHtml,
  },
  {
    name: "stockroom-reorder-form",
    uri: WIDGET_URIS.reorderForm,
    title: "Create a purchase order",
    description:
      "An interactive reorder form: pick a supplier, adjust the suggested quantities and save a purchase order. Saving calls create_purchase_order, so the write runs with the person's own token and company.",
    html: reorderFormHtml,
  },
  {
    name: "stockroom-purchase-order",
    uri: WIDGET_URIS.purchaseOrder,
    title: "Purchase order",
    description:
      "One purchase order as a document: its reference, supplier, status, lines and total, with buttons that call approve_purchase_order and receive_purchase_order.",
    html: poCardHtml,
  },
  {
    name: "stockroom-inventory-dashboard",
    uri: WIDGET_URIS.dashboard,
    title: "Stockroom dashboard",
    description:
      "The intent-driven dashboard: KPI cards, a chart, a table and a short written note, composed by the server for the intent the person asked for.",
    html: dashboardHtml,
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

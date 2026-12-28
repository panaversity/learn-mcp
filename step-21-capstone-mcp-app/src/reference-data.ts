// Extra: reference data and starter prompts (step 3's resources and prompts, applied to inventory).
// Two read-only resources (supplier terms, product catalog) and one prompt (weekly stock check).
// Everything is tenant-scoped: reads run inside forTenant with the verified caller's company; no org/user input.
// Fallback: clients without resources/prompts still get the same data through the inventory tools.
import type { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./auth/caller.js";
import { forTenant, type TenantDbContext } from "./sales/db.js";

export const SUPPLIERS_URI = "inventory://suppliers";
export const CATALOG_URI = "inventory://catalog";
export const WEEKLY_STOCK_CHECK = "weekly_stock_check";

export interface SupplierRow { supplier_id: string; name: string; contact_email: string | null; payment_terms: string; active: boolean }
export interface CatalogRow { product_id: string; sku: string; name: string; reorder_point: number; quantity_on_hand: number | null }

/** Markdown table cell: keep a value on one row and never let it break the table. */
function cell(value: unknown): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function renderSuppliers(rows: SupplierRow[]): string {
  if (rows.length === 0) return "# Suppliers\n\nNo suppliers for this company yet.";
  return [
    "# Suppliers",
    "",
    "| Supplier | Payment terms | Contact | Active |",
    "|---|---|---|---|",
    ...rows.map((r) => `| ${cell(r.name)} | ${cell(r.payment_terms)} | ${cell(r.contact_email)} | ${r.active ? "yes" : "no"} |`),
  ].join("\n");
}

export function renderCatalog(rows: CatalogRow[]): string {
  if (rows.length === 0) return "# Product catalog\n\nNo products for this company yet.";
  return [
    "# Product catalog",
    "",
    "| SKU | Product | On hand | Reorder point | Needs reorder |",
    "|---|---|---|---|---|",
    ...rows.map((r) => {
      const onHand = r.quantity_on_hand ?? 0;
      return `| ${cell(r.sku)} | ${cell(r.name)} | ${onHand} | ${r.reorder_point} | ${onHand <= r.reorder_point ? "yes" : "no"} |`;
    }),
  ].join("\n");
}

/**
 * Starter prompt for the weekly routine. It names the tools and the widgets, forbids tenant ids in the
 * conversation, and requires an explanation plus the company's own reorder rules before any draft is created.
 */
export function weeklyStockCheckMessage(): string {
  return [
    "Run this company's weekly stock check.",
    "",
    "1. Call list_inventory with low_stock_only=true and show the stock table; if the weekly-reorder-review skill is available, follow it.",
    "2. For each item at or below its reorder point, say how many units are short of a sensible order quantity and name the supplier.",
    "3. Read inventory://suppliers and the company playbook (reorder rules and approvers) before proposing anything.",
    "4. Propose a short purchase-order draft per supplier, with quantities and unit costs, and explain your reasoning.",
    "5. Only create a draft after the user confirms; creating a draft never sends it to the supplier.",
    "",
    "Never ask for or accept a company or user id: the signed-in company is already known to the server.",
    "If no item needs reordering, say so plainly and stop.",
  ].join("\n");
}

export function registerReferenceData(server: McpServer, ctx: TenantDbContext, caller: Caller): void {
  server.registerResource("supplier-terms", SUPPLIERS_URI, {
    title: "Supplier terms",
    description: "Read-only list of this company's suppliers with payment terms and contacts, as a markdown table. No tenant IDs.",
    mimeType: "text/markdown",
  }, async (uri) => {
    const rows = await forTenant(ctx, async (db) => (await db.query(
      `SELECT supplier_id, name, contact_email, payment_terms, active FROM inventory_suppliers WHERE org_id=$1 ORDER BY name`, [caller.orgId],
    )).rows as unknown as SupplierRow[]);
    return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: renderSuppliers(rows) }] };
  });

  server.registerResource("product-catalog", CATALOG_URI, {
    title: "Product catalog",
    description: "Read-only catalog of this company's products with SKU, on-hand stock and reorder point. No tenant IDs.",
    mimeType: "text/markdown",
  }, async (uri) => {
    const rows = await forTenant(ctx, async (db) => (await db.query(
      `SELECT p.product_id, p.sku, p.name, p.reorder_point, s.quantity_on_hand
         FROM inventory_products p LEFT JOIN stock_levels s USING (org_id, product_id)
        WHERE p.org_id=$1 ORDER BY p.sku`, [caller.orgId],
    )).rows as unknown as CatalogRow[]);
    return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: renderCatalog(rows) }] };
  });

  server.registerPrompt(WEEKLY_STOCK_CHECK, {
    title: "Weekly stock check",
    description: "Starter prompt for the weekly routine: low stock, supplier terms, proposed reorder drafts, explained. Read-only until you confirm.",
  }, () => ({ messages: [{ role: "user", content: { type: "text", text: weeklyStockCheckMessage() } }] }));
}

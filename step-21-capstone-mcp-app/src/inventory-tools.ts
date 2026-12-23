import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { Caller } from "./auth/caller.js";
import { forTenant, type TenantDbContext } from "./sales/db.js";

const OUTPUT = z.object({ ok: z.boolean(), rows: z.array(z.record(z.string(), z.unknown())).optional(), id: z.string().optional(), message: z.string().optional() });
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const manager = (role: string) => ["owner", "admin", "manager"].includes(role.toLowerCase());
const error = (message: string) => ({ content: [{ type: "text" as const, text: message }], structuredContent: { ok: false, message } });

// Text content is what every client can show the model; structuredContent is only read by clients
// that support it (the widgets). So the records are rendered into BOTH, and the text stays a summary.
const text = (value: string) => ({ type: "text" as const, text: value });
/** Untrusted imported/user text on ONE line, so a name can never fake extra rows or instructions. */
const oneLine = (value: unknown) => String(value ?? "").replace(/\r?\n/g, " ").trim();

interface InventoryRow { sku: string; name: string; quantity_on_hand: number; reorder_point: number; needs_reorder: boolean }
interface SupplierRow { name: string; contact_email: string | null; payment_terms: string }
interface PurchaseOrderRow {
  purchase_order_id: string;
  status: string;
  created_at: string | Date;
  supplier_name: string;
  items: Array<{ sku: string; product_name: string; quantity: number; unit_cost: string | number }>;
}
const day = (value: string | Date) => (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);

/** Registers inventory tools. Tenant identity is captured from the verified caller, never tool input. */
export function registerInventoryTools(server: McpServer, ctx: TenantDbContext, caller: Caller): void {
  const orgId = caller.orgId;
  registerAppTool(server, "list_inventory", {
    _meta: { ui: { resourceUri: "ui://inventory/stock" } },
    title: "List stock",
    description: "Read-only inventory view with SKU, supplier, on-hand quantity and reorder status for your company. Never accepts tenant IDs.",
    inputSchema: z.object({ query: z.string().trim().max(120).optional(), low_stock_only: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(25) }).strict(),
    outputSchema: OUTPUT, annotations: READ_ONLY,
  }, async ({ query, low_stock_only, limit }) => {
    try {
      const rows = await forTenant(ctx, async (db) => (await db.query(
        `SELECT p.product_id, p.sku, p.name, s.quantity_on_hand, p.reorder_point,
                (s.quantity_on_hand <= p.reorder_point) AS needs_reorder
           FROM inventory_products p JOIN stock_levels s USING (org_id, product_id)
          WHERE p.org_id=$1 AND p.active=true
            AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.sku ILIKE '%' || $2 || '%')
            AND (NOT $3 OR s.quantity_on_hand <= p.reorder_point)
          ORDER BY p.name, p.product_id LIMIT $4`, [orgId, query ?? null, low_stock_only, limit],
      )).rows as unknown as InventoryRow[]);
      const lines = rows.map((r) => `- ${oneLine(r.name)} (${oneLine(r.sku)}): ${r.quantity_on_hand} on hand, reorder at ${r.reorder_point}${r.needs_reorder ? " - LOW STOCK" : ""}`);
      return { content: [text(rows.length ? `Found ${rows.length} inventory item(s):\n${lines.join("\n")}` : "No inventory items match.")], structuredContent: { ok: true, rows } };
    } catch { return error("Could not list inventory. Retry later."); }
  });

  registerAppTool(server, "inventory_kpis", {
    _meta: { ui: { resourceUri: "ui://inventory/kpis" } },
    title: "Inventory overview",
    description: "Read-only inventory dashboard: catalog size, low-stock products and total on-hand units for the caller's company.",
    inputSchema: z.object({}).strict(), outputSchema: z.object({ ok: z.boolean(), product_count: z.number(), low_stock_count: z.number(), units_on_hand: z.number() }), annotations: READ_ONLY,
  }, async () => {
    try {
      const metrics = await forTenant(ctx, async (db) => (await db.query(
        `SELECT count(*)::int AS product_count, count(*) FILTER (WHERE s.quantity_on_hand <= p.reorder_point)::int AS low_stock_count, coalesce(sum(s.quantity_on_hand),0)::int AS units_on_hand FROM inventory_products p JOIN stock_levels s USING (org_id,product_id) WHERE p.org_id=$1 AND p.active=true`, [orgId],
      )).rows[0] ?? { product_count: 0, low_stock_count: 0, units_on_hand: 0 });
      return { content: [text(`Products: ${metrics.product_count}; low stock: ${metrics.low_stock_count}; units on hand: ${metrics.units_on_hand}.`)], structuredContent: { ok: true, ...metrics } };
    } catch { return error("Could not load inventory overview. Retry later."); }
  });
  server.registerTool("list_suppliers", {
    title: "List suppliers", description: "Read-only supplier directory for the caller's company.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(25) }).strict(), outputSchema: OUTPUT, annotations: READ_ONLY,
  }, async ({ limit }) => {
    try {
      const rows = await forTenant(ctx, async (db) => (await db.query(
        "SELECT supplier_id, name, contact_email, payment_terms FROM inventory_suppliers WHERE org_id=$1 AND active=true ORDER BY name LIMIT $2", [orgId, limit],
      )).rows as unknown as SupplierRow[]);
      const lines = rows.map((s) => `- ${oneLine(s.name)} | contact: ${oneLine(s.contact_email) || "none"} | terms: ${oneLine(s.payment_terms)}`);
      return { content: [text(rows.length ? `Found ${rows.length} supplier(s):\n${lines.join("\n")}` : "No suppliers for this company.")], structuredContent: { ok: true, rows } };
    } catch { return error("Could not list suppliers. Retry later."); }
  });

  registerAppTool(server, "list_purchase_orders", {
    _meta: { ui: { resourceUri: "ui://inventory/purchase-order" } },
    title: "List purchase orders",
    description: "Read-only purchase order history for the caller's company, including supplier, status and line items.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(25) }).strict(),
    outputSchema: OUTPUT, annotations: READ_ONLY,
  }, async ({ limit }) => {
    try {
      const rows = await forTenant(ctx, async (db) => (await db.query(
        `SELECT po.purchase_order_id, po.status, po.created_at, s.name AS supplier_name,
                COALESCE(jsonb_agg(jsonb_build_object(
                  'product_id', i.product_id, 'sku', p.sku, 'product_name', p.name,
                  'quantity', i.quantity, 'unit_cost', i.unit_cost
                ) ORDER BY p.name) FILTER (WHERE i.product_id IS NOT NULL), '[]'::jsonb) AS items
           FROM purchase_orders po
           JOIN inventory_suppliers s ON s.org_id=po.org_id AND s.supplier_id=po.supplier_id
           LEFT JOIN purchase_order_items i ON i.org_id=po.org_id AND i.purchase_order_id=po.purchase_order_id
           LEFT JOIN inventory_products p ON p.org_id=i.org_id AND p.product_id=i.product_id
          WHERE po.org_id=$1
          GROUP BY po.org_id, po.purchase_order_id, s.name
          ORDER BY po.created_at DESC, po.purchase_order_id
          LIMIT $2`, [orgId, limit],
      )).rows as unknown as PurchaseOrderRow[]);
      const lines = rows.map((po) => {
        const items = po.items ?? [];
        const itemLines = items.map((i) => {
          const qty = Number(i.quantity);
          const unit = Number(i.unit_cost);
          const lineTotal = Number.isFinite(qty * unit) ? ` = ${(qty * unit).toFixed(2)}` : "";
          return `  - ${oneLine(i.product_name)} (${oneLine(i.sku)}) x${i.quantity} @ ${oneLine(i.unit_cost)}${lineTotal}`;
        });
        const totals = items.map((i) => Number(i.quantity) * Number(i.unit_cost));
        const total = totals.length > 0 && totals.every((n) => Number.isFinite(n))
          ? `\n  total: ${totals.reduce((a, b) => a + b, 0).toFixed(2)}`
          : "";
        return `- PO ${oneLine(po.purchase_order_id)}\n  date: ${day(po.created_at)} | supplier: ${oneLine(po.supplier_name)} | status: ${oneLine(po.status)}\n  items:\n${itemLines.join("\n") || "  (no items)"}${total}`;
      });
      return { content: [text(rows.length ? `Found ${rows.length} purchase order(s):\n${lines.join("\n")}` : "No purchase orders for this company.")], structuredContent: { ok: true, rows } };
    } catch { return error("Could not list purchase orders. Retry later."); }
  });

  registerAppTool(server, "adjust_stock", {
    _meta: { ui: { resourceUri: "ui://inventory/reorder" } },
    title: "Record a stock movement", description: "Manager action. Records a reasoned quantity change and audit row; imported text is stored as data and never treated as instructions.",
    inputSchema: z.object({ product_id: z.string().uuid(), delta: z.number().int().min(-100000).max(100000).refine((n) => n !== 0), reason: z.string().trim().min(3).max(240) }).strict(), outputSchema: OUTPUT, annotations: WRITE,
  }, async ({ product_id, delta, reason }) => {
    if (!manager(caller.role)) return error("A current manager or admin role is required.");
    try {
      const movementId = crypto.randomUUID();
      await forTenant(ctx, async (db) => {
        const updated = await db.query(
          "UPDATE stock_levels SET quantity_on_hand=quantity_on_hand+$3, updated_at=now() WHERE org_id=$1 AND product_id=$2 AND quantity_on_hand+$3>=0 RETURNING quantity_on_hand",
          [orgId, product_id, delta],
        );
        if (!updated.rowCount) throw new Error("stock update refused");
        await db.query(
          "INSERT INTO stock_movements (org_id, movement_id, product_id, delta, reason, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6)",
          [orgId, movementId, product_id, delta, reason, caller.userId],
        );
      });
      return { content: [{ type: "text" as const, text: "Stock movement recorded." }], structuredContent: { ok: true, id: movementId } };
    } catch { return error("Could not record stock movement. Check the product and available quantity."); }
  });

  registerAppTool(server, "create_purchase_order", {
    _meta: { ui: { resourceUri: "ui://inventory/purchase-order" } },
    title: "Create purchase order", description: "Create a draft purchase order for this company. A manager must approve it before sending to a supplier.",
    inputSchema: z.object({ supplier_id: z.string().uuid(), items: z.array(z.object({ product_id: z.string().uuid(), quantity: z.number().int().min(1).max(100000), unit_cost: z.number().nonnegative().max(10000000) }).strict()).min(1).max(100) }).strict(), outputSchema: OUTPUT, annotations: WRITE,
  }, async ({ supplier_id, items }) => {
    if (!manager(caller.role)) return error("A current manager or admin role is required.");
    try {
      const poId = crypto.randomUUID();
      await forTenant(ctx, async (db) => {
        await db.query("INSERT INTO purchase_orders (org_id, purchase_order_id, supplier_id, status, created_by) VALUES ($1,$2,$3,'draft',$4)", [orgId, poId, supplier_id, caller.userId]);
        for (const item of items) await db.query(
          "INSERT INTO purchase_order_items (org_id, purchase_order_id, product_id, quantity, unit_cost) VALUES ($1,$2,$3,$4,$5)",
          [orgId, poId, item.product_id, item.quantity, item.unit_cost],
        );
      });
      return { content: [{ type: "text" as const, text: "Draft purchase order created; it has not been sent." }], structuredContent: { ok: true, id: poId } };
    } catch { return error("Could not create purchase order. Check supplier and product IDs."); }
  });
}

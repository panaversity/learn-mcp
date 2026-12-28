import { McpServer } from "@modelcontextprotocol/server";
import type { AuthInfo, RequestStateCodec, ServerContext } from "@modelcontextprotocol/server";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { z } from "zod";
import { resolveAuthenticatedTenant, type MembershipEnv } from "./membership";
import { requireRole } from "./tenant";
import { recordAuditEvent, withTenantAuditDb, withTenantDb } from "./db";
import { getCachedSupplierList, type SupplierCache } from "./supplier-cache";

export type ToolExtra = ServerContext;
export interface InventoryEnv extends MembershipEnv { SUPPLIER_CACHE?: SupplierCache; }

export async function getPrincipal(env: MembershipEnv, organizationId: string, extra: ToolExtra) {
  const authInfo = extra.http?.authInfo as (AuthInfo & { extra?: { subject?: unknown } }) | undefined;
  const subject = authInfo?.extra?.subject;
  if (typeof subject !== "string" || !subject) throw new Error("UNAUTHENTICATED: verified user identity is missing");
  return resolveAuthenticatedTenant(env, subject, organizationId);
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown error";
  const safe = /^(UNAUTHENTICATED|FORBIDDEN|TENANT_NOT_PROVISIONED|AUTH_DB_NOT_CONFIGURED|DATABASE_NOT_CONFIGURED|CONFIRMATION_REQUIRED)/.test(message)
    ? message
    : /23505/.test(message) ? "A record with the same unique identifier already exists."
    : "The operation could not be completed. Check the input values and try again.";
  return { resultType: "complete" as const, isError: true, content: [{ type: "text" as const, text: safe }] };
}
function toolOk(value: unknown) {
  return { resultType: "complete" as const, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
const orgInput = z.string().min(1).max(128);
const idInput = z.string().uuid();
interface MovementConfirmationState {
  purpose: "stock_movement_confirmation";
  organizationId: string;
  operationId: string;
  argsHash: string;
}

async function hashMovementArguments(args: Record<string, unknown>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(args)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const movementConfirmationSchema = z.object({
  confirmed: z.boolean().meta({ title: "Confirm stock movement" }),
});

export function registerInventoryTools(server: McpServer, env: InventoryEnv, stateCodec: RequestStateCodec<MovementConfirmationState>) {
  server.registerTool("list_products", {
    description: "List or search active products in one organization. organization_id is checked against the signed-in user's membership.",
    inputSchema: z.object({ organization_id: orgInput, search: z.string().max(120).optional(), limit: z.number().int().min(1).max(100).default(50) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id, search, limit }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const result = await withTenantDb(env, principal, (client) => client.query(
        `SELECT id, sku, name, description, unit, reorder_point::text AS reorder_point, active
         FROM products WHERE active = true
         AND ($1::text IS NULL OR sku ILIKE '%' || $1 || '%' OR name ILIKE '%' || $1 || '%')
         ORDER BY name ASC LIMIT $2`, [search ?? null, limit]));
      return toolOk(result.rows);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("create_product", {
    description: "Create a product for the selected organization. Manager permission is required.",
    inputSchema: z.object({
      organization_id: orgInput, sku: z.string().trim().min(1).max(80),
      name: z.string().trim().min(1).max(180), description: z.string().max(2000).optional(),
      unit: z.string().trim().min(1).max(24).default("unit"),
      reorder_point: z.number().min(0).max(1_000_000).default(0),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ organization_id, sku, name, description, unit, reorder_point }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      requireRole(principal, ["manager"]);
      const result = await withTenantAuditDb(env, principal, "product.created", "product", (client) => client.query(
        `INSERT INTO products (company_id, sku, name, description, unit, reorder_point)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, sku, name, unit, reorder_point::text AS reorder_point`,
        [principal.companyId, sku, name, description ?? null, unit, reorder_point]));
      return toolOk(result.rows[0]);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("get_stock_balances", {
    description: "Show current on-hand stock and reorder warnings for the selected organization.",
    _meta: { ui: { resourceUri: "ui://stockroom/stock-table.html" } },
    inputSchema: z.object({ organization_id: orgInput, only_reorder: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(100) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id, only_reorder, limit }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const result = await withTenantDb(env, principal, (client) => client.query(
        `SELECT product_id, sku, name, unit, reorder_point::text AS reorder_point,
                quantity_on_hand::text AS quantity_on_hand, needs_reorder
         FROM stock_balances WHERE ($1::boolean = false OR needs_reorder = true)
         ORDER BY needs_reorder DESC, name ASC LIMIT $2`, [only_reorder, limit]));
      return toolOk(result.rows);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("record_stock_movement", {
    description: "Record a stock receipt, sale, return or signed adjustment. The server elicits explicit confirmation before changing the stock ledger; retries are HMAC-bound and idempotent.",
    inputSchema: z.object({
      organization_id: orgInput, product_id: idInput,
      movement_type: z.enum(["receipt", "sale", "adjustment", "return"]),
      quantity_delta: z.number().finite().refine((value) => value !== 0, "quantity_delta cannot be zero"),
      reference: z.string().max(160).optional(), notes: z.string().max(1000).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ organization_id, product_id, movement_type, quantity_delta, reference, notes }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const argsHash = await hashMovementArguments({
        organization_id, product_id, movement_type, quantity_delta,
        reference: reference ?? null, notes: notes ?? null,
      });
      const state = extra.mcpReq.requestState<MovementConfirmationState>();
      if (state && (
        state.purpose !== "stock_movement_confirmation" ||
        state.organizationId !== organization_id ||
        state.argsHash !== argsHash ||
        !state.operationId
      )) {
        throw new Error("FORBIDDEN: confirmation state does not match this stock movement");
      }

      const confirmationView = inputResponse(extra.mcpReq.inputResponses, "confirm");
      if (confirmationView.kind === "elicit" && confirmationView.action !== "accept") {
        return {
          resultType: "complete" as const,
          isError: true,
          content: [{ type: "text" as const, text: "Stock movement cancelled; no inventory change was made." }],
        };
      }

      const confirmation = acceptedContent(extra.mcpReq.inputResponses, "confirm", movementConfirmationSchema);
      if (!state || confirmation?.confirmed !== true) {
        const pendingState: MovementConfirmationState = state ?? {
          purpose: "stock_movement_confirmation",
          organizationId: organization_id,
          operationId: crypto.randomUUID(),
          argsHash,
        };
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: "Confirm this stock movement? " + movement_type + " quantity delta " + quantity_delta + " for product " + product_id + ".",
              requestedSchema: movementConfirmationSchema,
            }),
          },
          requestState: await stateCodec.mint(pendingState, extra),
        });
      }

      const created = await withTenantDb(env, principal, async (client) => {
        const existing = await client.query(
          `SELECT id, product_id, movement_type, quantity_delta::text AS quantity_delta, created_at
           FROM stock_movements WHERE company_id = $1 AND operation_id = $2 LIMIT 1`,
          [principal.companyId, state.operationId],
        );
        if (existing.rows[0]) return existing.rows[0];

        const result = await client.query(
          `INSERT INTO stock_movements
           (company_id, product_id, movement_type, quantity_delta, reference, notes, created_by, operation_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (company_id, operation_id) WHERE operation_id IS NOT NULL DO NOTHING
           RETURNING id, product_id, movement_type, quantity_delta::text AS quantity_delta, created_at`,
          [principal.companyId, product_id, movement_type, quantity_delta, reference ?? null, notes ?? null, principal.userId, state.operationId],
        );
        if (result.rows[0]) {
          const row = result.rows[0] as { id: string; movement_type: string; quantity_delta: string };
          await recordAuditEvent(client, principal, "stock_movement.recorded", "stock_movement", row.id, {
            operation_id: state.operationId,
            movement_type: row.movement_type,
            quantity_delta: row.quantity_delta,
          });
          return row;
        }
        const duplicate = await client.query(
          `SELECT id, product_id, movement_type, quantity_delta::text AS quantity_delta, created_at
           FROM stock_movements WHERE company_id = $1 AND operation_id = $2 LIMIT 1`,
          [principal.companyId, state.operationId],
        );
        if (!duplicate.rows[0]) throw new Error("STOCK_MOVEMENT_WRITE_FAILED");
        return duplicate.rows[0];
      });
      return toolOk(created);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("list_suppliers", {
    description: "List active suppliers in the selected organization. Results are cached for up to 60 seconds per company.",
    inputSchema: z.object({ organization_id: orgInput, limit: z.number().int().min(1).max(100).default(50) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id, limit }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const cached = await getCachedSupplierList(env.SUPPLIER_CACHE, principal.companyId, limit, async () => {
        const result = await withTenantDb(env, principal, (client) => client.query(
          "SELECT id, name, email, phone, active FROM suppliers WHERE active = true ORDER BY name LIMIT $1", [limit]));
        return result.rows;
      });
      return toolOk({ source: cached.source, suppliers: cached.rows });
    } catch (error) { return toolError(error); }
  });

  server.registerTool("create_supplier", {
    description: "Create a supplier for the selected organization. Manager permission is required.",
    inputSchema: z.object({
      organization_id: orgInput, name: z.string().trim().min(1).max(180),
      email: z.string().email().max(254).optional(), phone: z.string().max(40).optional(),
      notes: z.string().max(1000).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ organization_id, name, email, phone, notes }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      requireRole(principal, ["manager"]);
      const result = await withTenantAuditDb(env, principal, "supplier.created", "supplier", (client) => client.query(
        `INSERT INTO suppliers (company_id, name, email, phone, notes)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, email, phone, active`,
        [principal.companyId, name, email ?? null, phone ?? null, notes ?? null]));
      return toolOk(result.rows[0]);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("list_purchase_orders", {
    description: "List purchase orders and their status for the selected organization.",
    _meta: { ui: { resourceUri: "ui://stockroom/purchase-order-card.html" } },
    inputSchema: z.object({
      organization_id: orgInput,
      status: z.enum(["draft", "submitted", "partially_received", "received", "cancelled"]).optional(),
      limit: z.number().int().min(1).max(100).default(50),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id, status, limit }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const result = await withTenantDb(env, principal, (client) => client.query(
        `SELECT po.id, po.order_number, po.status, po.created_at, s.name AS supplier_name,
                COUNT(poi.id)::int AS line_count
         FROM purchase_orders po JOIN suppliers s
           ON s.company_id = po.company_id AND s.id = po.supplier_id
         LEFT JOIN purchase_order_items poi
           ON poi.company_id = po.company_id AND poi.purchase_order_id = po.id
         WHERE ($1::text IS NULL OR po.status = $1)
         GROUP BY po.id, s.name ORDER BY po.created_at DESC LIMIT $2`,
        [status ?? null, limit]));
      return toolOk(result.rows);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("create_purchase_order", {
    description: "Create a draft purchase order with line items. Manager permission is required; sending/submitting orders is a separate action.",
    inputSchema: z.object({
      organization_id: orgInput, supplier_id: idInput,
      order_number: z.string().trim().min(1).max(80).optional(),
      notes: z.string().max(1000).optional(),
      items: z.array(z.object({
        product_id: idInput, quantity_ordered: z.number().positive().max(1_000_000),
        unit_cost: z.number().min(0).max(1_000_000).default(0),
      })).min(1).max(100),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ organization_id, supplier_id, order_number, notes, items }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      requireRole(principal, ["manager"]);
      const number = order_number ?? `PO-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const created = await withTenantAuditDb(env, principal, "purchase_order.draft_created", "purchase_order", async (client) => {
        const header = await client.query(
          `INSERT INTO purchase_orders (company_id, supplier_id, order_number, notes, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, order_number, status, created_at`,
          [principal.companyId, supplier_id, number, notes ?? null, principal.userId]);
        const order = header.rows[0] as { id: string; order_number: string; status: string };
        for (const item of items) {
          await client.query(
            `INSERT INTO purchase_order_items
             (company_id, purchase_order_id, product_id, quantity_ordered, unit_cost)
             VALUES ($1, $2, $3, $4, $5)`,
            [principal.companyId, order.id, item.product_id, item.quantity_ordered, item.unit_cost]);
        }
        return { ...order, item_count: items.length };
      });
      return toolOk(created);
    } catch (error) { return toolError(error); }
  });

  server.registerTool("open_reorder_form", {
    description: "Open an interactive draft purchase-order form for a selected organization. Does not create or send an order; manager membership is required.",
    _meta: { ui: { resourceUri: "ui://stockroom/reorder-form.html" } },
    inputSchema: z.object({
      organization_id: orgInput,
      supplier_id: idInput.optional(),
      product_id: idInput.optional(),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id, supplier_id, product_id }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      requireRole(principal, ["manager"]);
      return toolOk({ organization_id, supplier_id: supplier_id ?? "", product_id: product_id ?? "" });
    } catch (error) { return toolError(error); }
  });

  server.registerTool("get_inventory_summary", {
    description: "Return inventory KPIs: active products, products at/below reorder point, and open purchase orders.",
    _meta: { ui: { resourceUri: "ui://stockroom/kpi-dashboard.html" } },
    inputSchema: z.object({ organization_id: orgInput }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ organization_id }, extra: ToolExtra) => {
    try {
      const principal = await getPrincipal(env, organization_id, extra);
      const result = await withTenantDb(env, principal, (client) => client.query(
        `SELECT
          (SELECT COUNT(*)::int FROM products WHERE active = true) AS active_products,
          (SELECT COUNT(*)::int FROM stock_balances WHERE needs_reorder = true) AS low_stock_products,
          (SELECT COUNT(*)::int FROM purchase_orders WHERE status IN ('draft', 'submitted', 'partially_received')) AS open_purchase_orders`));
      return toolOk(result.rows[0]);
    } catch (error) { return toolError(error); }
  });
}

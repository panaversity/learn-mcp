import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { readScope, writeScope } from "./scopes";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { getCompanySettings, type SettingsKv } from "./company-settings";
import type { ToolTenantContext } from "./tenant";
import { WIDGET_URIS } from "./widgets.generated";
import { confirmDestructiveAction, createConfirmations, type ConfirmationCodec } from "./confirmations";
import { checkWriteLimit } from "./user-state";
import { untrusted } from "./untrusted";
import { listSuppliersCached, getSupplierCached } from "./supplier-cache";
import {
  listProducts,
  getProductStock,
  listPurchaseOrders,
  getPurchaseOrder,
  getInventoryDashboard,
  recordStockMovement,
  createPurchaseOrder,
  approvePurchaseOrder,
  receivePurchaseOrder,
  cancelPurchaseOrder,
  setPurchaseOrderApprovalRun
} from "./inventory-queries";

type TextResult = {
  content: [{ type: "text"; text: string }];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
};

const REASON_VALUES = ["receipt", "sale", "adjustment", "write_off", "transfer"] as const;
const PO_STATUS_VALUES = ["draft", "pending_approval", "approved", "sent", "received", "cancelled"] as const;
const MANAGER_ROLES = ["manager", "owner"] as const;

export interface PoWorkflowParamsInput {
  tenant: { orgId: string; userId: string; requestId: string };
  poId: string;
  approverId: string;
  mode: "post_approval" | "approve";
  reminderIntervalMs?: number;
  deliveryTimeoutMs?: number;
}

export interface PoWorkflowBindingLike {
  create(options: { id: string; params: PoWorkflowParamsInput }): Promise<unknown>;
  get(id: string): Promise<{ sendEvent(event: { type: string; payload?: unknown }): Promise<unknown> }>;
}

export interface InventoryToolOptions {
  userState?: DurableObjectNamespace;
  confirmations?: ConfirmationCodec;
  poWorkflow?: PoWorkflowBindingLike;
}

const statusHistorySchema = z.array(z.object({
  status: z.string(),
  at: z.string(),
  by: z.string(),
  reason: z.string()
}));

const purchaseOrderSchema = z.object({
  po_id: z.string(),
  po_number: z.string().nullable(),
  supplier_id: z.string(),
  supplier_name: z.string(),
  status: z.string(),
  total_amount: z.string(),
  created_by: z.string(),
  approved_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  approved_at: z.string().nullable(),
  sent_at: z.string().nullable(),
  received_at: z.string().nullable(),
  expected_at: z.string().nullable(),
  notes: z.string(),
  approval_run_id: z.string().nullable(),
  status_history: statusHistorySchema,
  line_count: z.number()
});

const movementSummarySchema = z.object({
  movement_id: z.string(),
  product_id: z.string(),
  sku: z.string(),
  delta: z.number(),
  reason: z.string(),
  location_name: z.string(),
  occurred_at: z.string()
});

const supplierRowSchema = z.object({
  supplier_id: z.string(),
  name: z.string(),
  contact_email: z.string(),
  lead_time_days: z.number(),
  notes: z.string(),
  payment_terms: z.string(),
  return_terms: z.string(),
  product_count: z.number()
});

function ok(text: string, structured: unknown, widget?: keyof typeof WIDGET_URIS): TextResult {
  return {
    content: [{ type: "text", text }],
    structuredContent: structured as Record<string, unknown>,
    ...(widget ? { _meta: { ui: { resourceUri: WIDGET_URIS[widget] } } } : {})
  };
}

function err(message: string): TextResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function requireDb(databaseUrl: string | undefined): string {
  if (!databaseUrl) throw new Error("Inventory database is not configured. Bind HYPERDRIVE for this Worker.");
  return databaseUrl;
}

function asMessage(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const summary = safePostgresErrorSummary(error);
    return `Inventory request failed (${summary}).`;
  }
  if (error instanceof Error) return error.message || "Inventory request failed.";
  return "Inventory request failed.";
}

function canWrite(role: ToolTenantContext["role"]): boolean {
  return role === "staff" || role === "manager" || role === "owner";
}
function canManage(role: ToolTenantContext["role"]): boolean {
  return MANAGER_ROLES.includes(role as "manager" | "owner");
}

const limitSchema = z.number().int().min(1).max(100).default(20);
const confirmationTokenSchema = z.string().max(4096).optional()
  .describe("Only for clients without elicitation: the token returned by the first call, sent back unchanged with the same arguments.");

export function registerInventoryTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  settingsKv: SettingsKv,
  options: InventoryToolOptions = {}
): void {
  const db = () => requireDb(databaseUrl);
  const supportsElicitation = () => Boolean(server.server.getClientCapabilities()?.elicitation);
  const codec = () => options.confirmations ?? createConfirmations(tenant);
  const writeLimit = async () => options.userState
    ? checkWriteLimit(tenant, options.userState)
    : ({ allowed: true } as const);

  server.registerTool("list_products", {
    title: "List products",
    description: "List products for the signed-in company with on-hand totals and low-stock status. Filter by text query, category, or low stock only.",
    inputSchema: z.object({
      q: z.string().max(120).optional(),
      category: z.string().max(120).optional().describe("Filter to one exact category name (case-insensitive)."),
      lowStockOnly: z.boolean().optional(),
      low_stock_only: z.boolean().optional().describe("When true, return only products at or below their reorder point."),
      limit: limitSchema,
      offset: z.number().int().min(0).default(0)
    }).strict(),
    outputSchema: z.object({
      products: z.array(z.object({
        product_id: z.string(), sku: z.string(), name: z.string(), category: z.string(),
        supplier_id: z.string(), supplier_name: z.string(), unit_cost: z.string(),
        reorder_point: z.number(), description: z.string(), on_hand: z.number(), low_stock: z.boolean()
      })),
      count: z.number()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["stock-table"] } }
  }, async ({ q, category, lowStockOnly, low_stock_only, limit, offset }) => {
    try {
      const lowOnly = low_stock_only ?? lowStockOnly ?? false;
      const products = await listProducts(tenant, db(), { q, category, lowStockOnly: lowOnly, limit, offset });
      return ok(`Found ${products.length} product(s).`, { products, count: products.length }, "stock-table");
    } catch (error) {
      console.error("list_products failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("get_product_stock", {
    title: "Get product stock",
    description: "Show stock for one product by location plus recent stock movements for the signed-in company. Use before recording a movement or planning a reorder.",
    inputSchema: z.object({ productId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({
      product: z.object({ product_id: z.string(), sku: z.string(), name: z.string(), reorder_point: z.number() }).nullable(),
      locations: z.array(z.object({ product_id: z.string(), sku: z.string(), name: z.string(), location_id: z.string(), location_name: z.string(), on_hand: z.number(), reorder_point: z.number(), updated_at: z.string() })),
      recent_movements: z.array(movementSummarySchema)
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["stock-table"] } }
  }, async ({ productId }) => {
    try {
      const result = await getProductStock(tenant, db(), productId);
      if (!result.product) return ok("Product not found in this company.", result);
      return ok(`${result.product.name} has stock in ${result.locations.length} location(s).`, result, "stock-table");
    } catch (error) {
      console.error("get_product_stock failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("list_suppliers", {
    title: "List suppliers",
    description: "List suppliers for the signed-in company with contact, lead time, payment and return terms and notes. Use when choosing who to buy from.",
    inputSchema: z.object({ limit: limitSchema, offset: z.number().int().min(0).default(0) }).strict(),
    outputSchema: z.object({
      suppliers: z.array(supplierRowSchema),
      count: z.number()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope
  }, async ({ limit, offset }) => {
    try {
      const suppliers = await listSuppliersCached(tenant, db(), { limit, offset }, settingsKv);
      const termsPreview = suppliers.slice(0, 5).map((s) =>
        `${s.name}: payment ${untrusted("supplier", s.payment_terms || "not specified")} returns ${untrusted("supplier", s.return_terms || "not specified")}`
      );
      return ok(
        `Found ${suppliers.length} supplier(s).${termsPreview.length ? `\n${termsPreview.join("\n")}` : ""}`,
        { suppliers, count: suppliers.length }
      );
    } catch (error) {
      console.error("list_suppliers failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("get_supplier", {
    title: "Get supplier",
    description: "Show one supplier's terms, lead time and notes plus its current products and stock for the signed-in company.",
    inputSchema: z.object({ supplierId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({
      supplier: supplierRowSchema.extend({
        products: z.array(z.object({ product_id: z.string(), sku: z.string(), name: z.string(), on_hand: z.number(), reorder_point: z.number() }))
      }).nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope
  }, async ({ supplierId }) => {
    try {
      const supplier = await getSupplierCached(tenant, db(), supplierId, settingsKv);
      const noteText = supplier
        ? `\nNotes: ${untrusted("supplier", supplier.notes || "none")}\nPayment terms: ${untrusted("supplier", supplier.payment_terms || "not specified")}\nReturn terms: ${untrusted("supplier", supplier.return_terms || "not specified")}`
        : "";
      return ok(
        supplier ? `${supplier.name} supplies ${supplier.product_count} product(s). Lead time ${supplier.lead_time_days} day(s).${noteText}` : "Supplier not found in this company.",
        { supplier }
      );
    } catch (error) {
      console.error("get_supplier failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("list_purchase_orders", {
    title: "List purchase orders",
    description: "List purchase orders for the signed-in company with status, totals and approval/receipt timestamps, optionally filtered by status.",
    inputSchema: z.object({ status: z.enum(PO_STATUS_VALUES).optional(), limit: limitSchema, offset: z.number().int().min(0).default(0) }).strict(),
    outputSchema: z.object({
      purchaseOrders: z.array(purchaseOrderSchema),
      count: z.number()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope
  }, async ({ status, limit, offset }) => {
    try {
      const purchaseOrders = await listPurchaseOrders(tenant, db(), { status, limit, offset });
      return ok(`Found ${purchaseOrders.length} purchase order(s).`, { purchaseOrders, count: purchaseOrders.length });
    } catch (error) {
      console.error("list_purchase_orders failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("get_purchase_order", {
    title: "Get purchase order",
    description: "Show one purchase order, its lines and its full status, approval and receipt history for the signed-in company.",
    inputSchema: z.object({ poId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({
      purchaseOrder: purchaseOrderSchema.extend({
        lines: z.array(z.object({ product_id: z.string(), sku: z.string(), name: z.string(), quantity: z.number(), unit_cost: z.string(), line_total: z.string() }))
      }).nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["po-card"] } }
  }, async ({ poId }) => {
    try {
      const purchaseOrder = await getPurchaseOrder(tenant, db(), poId);
      const noteText = purchaseOrder?.notes ? `\nNotes: ${untrusted("po", purchaseOrder.notes)}` : "";
      return ok(
        purchaseOrder ? `Purchase order ${purchaseOrder.po_number ?? purchaseOrder.po_id} is ${purchaseOrder.status}, total ${purchaseOrder.total_amount}.${noteText}` : "Purchase order not found in this company.",
        { purchaseOrder },
        purchaseOrder ? "po-card" : undefined
      );
    } catch (error) {
      console.error("get_purchase_order failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("get_inventory_dashboard", {
    title: "Get inventory dashboard",
    description: "Show the company's inventory summary: product count, low-stock count, open purchase orders, orders pending approval, stock value, and recent movements.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      product_count: z.number(), low_stock_count: z.number(), open_po_count: z.number(),
      pending_approval_count: z.number(), stock_value: z.string(),
      recent_movements: z.array(movementSummarySchema)
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["inventory-dashboard"] } }
  }, async () => {
    try {
      const dashboard = await getInventoryDashboard(tenant, db());
      return ok(`Inventory dashboard: ${dashboard.product_count} products, ${dashboard.low_stock_count} low stock, ${dashboard.open_po_count} open POs (${dashboard.pending_approval_count} pending approval).`, dashboard, "inventory-dashboard");
    } catch (error) {
      console.error("get_inventory_dashboard failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("record_stock_movement", {
    title: "Record stock movement",
    description: "Record stock received, sold, adjusted, written off, or transferred for one product at one location. Write-offs above the company's approval threshold ask for confirmation. Requires a staff, manager, or owner role.",
    inputSchema: z.object({
      productId: z.string().min(1).max(120),
      locationId: z.string().min(1).max(120),
      delta: z.number().int().refine((v) => v !== 0, "delta must not be 0"),
      reason: z.enum(REASON_VALUES),
      note: z.string().max(500).default(""),
      confirmationToken: confirmationTokenSchema
    }).strict(),
    outputSchema: z.object({ movement_id: z.string(), product_id: z.string(), location_id: z.string(), on_hand: z.number() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ productId, locationId, delta, reason, note, confirmationToken }, ctx) => {
    if (!canWrite(tenant.role)) return err("This action requires a staff, manager, or owner role.");
    try {
      const connectionString = db();
      const settings = await getCompanySettings(tenant, connectionString, settingsKv);
      if (reason === "write_off" && delta < 0) {
        const estimatedValue = Math.abs(delta) * (await productUnitCost(connectionString, tenant.orgId, productId));
        if (estimatedValue > settings.approvalThreshold) {
          const confirmation = await confirmDestructiveAction({
            ctx,
            codec: codec(),
            supportsElicitation: supportsElicitation(),
            tool: "record_stock_movement",
            action: `Writing off ${Math.abs(delta)} unit(s) of ${productId} at ${locationId} removes about ${estimatedValue.toFixed(2)} of stock value, above the company threshold of ${settings.approvalThreshold}.`,
            expected: productId,
            args: { productId, locationId, delta, reason, note },
            token: confirmationToken,
            closing: "The stock count and write-off movement are recorded immediately."
          });
          if (!confirmation.proceed) return confirmation.result;
        }
      }
      const limited = await writeLimit();
      if (!limited.allowed) return err(limited.message);
      const result = await recordStockMovement(tenant, connectionString, { productId, locationId, delta, reason, note, actorUserId: tenant.userId });
      return ok(`Recorded movement ${result.movement_id}. New on-hand at location: ${result.on_hand}.`, { ...result, product_id: productId, location_id: locationId });
    } catch (error) {
      console.error("record_stock_movement failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("create_purchase_order", {
    title: "Create purchase order",
    description: "Create a purchase order for one supplier priced from the company's verified product costs. Totals above the company approval threshold start as pending_approval and need confirmation. Returns the po-card widget.",
    inputSchema: z.object({
      supplierId: z.string().min(1).max(120),
      lines: z.array(z.object({ productId: z.string().min(1).max(120), quantity: z.number().int().min(1).max(100000), unitCost: z.number().min(0).max(1000000).optional() })).min(1).max(50),
      notes: z.string().max(2000).default(""),
      confirmationToken: confirmationTokenSchema
    }).strict(),
    outputSchema: z.object({
      po_id: z.string(),
      po_number: z.string(),
      status: z.string(),
      total_amount: z.string(),
      approvalThreshold: z.number(),
      needsApproval: z.boolean()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["po-card"] } }
  }, async ({ supplierId, lines, notes, confirmationToken }, ctx) => {
    if (!canWrite(tenant.role)) return err("This action requires a staff, manager, or owner role.");
    try {
      const connectionString = db();
      const settings = await getCompanySettings(tenant, connectionString, settingsKv);
      const estimate = await estimateOrderTotal(tenant.orgId, connectionString, supplierId, lines.map((l) => ({ productId: l.productId, quantity: l.quantity })));
      if (estimate > settings.approvalThreshold) {
        const confirmation = await confirmDestructiveAction({
          ctx,
          codec: codec(),
          supportsElicitation: supportsElicitation(),
          tool: "create_purchase_order",
          action: `Creating a purchase order for supplier ${supplierId} estimated at ${estimate.toFixed(2)} is above the approval threshold of ${settings.approvalThreshold}. It will start in pending_approval.`,
          expected: supplierId,
          args: { supplierId, lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })), notes },
          token: confirmationToken,
          closing: "A manager or owner must still approve it before it can be sent."
        });
        if (!confirmation.proceed) return confirmation.result;
      }
      const limited = await writeLimit();
      if (!limited.allowed) return err(limited.message);
      const result = await createPurchaseOrder(tenant, connectionString, {
        supplierId,
        createdBy: tenant.userId,
        lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
        notes,
        approvalThreshold: settings.approvalThreshold
      });
      return ok(
        `Created purchase order ${result.po_number} (${result.status}, total ${result.total_amount}).`,
        {
          po_id: result.po_id,
          po_number: result.po_number,
          status: result.status,
          total_amount: result.total_amount,
          approvalThreshold: settings.approvalThreshold,
          needsApproval: result.status === "pending_approval"
        },
        "po-card"
      );
    } catch (error) {
      console.error("create_purchase_order failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("approve_purchase_order", {
    title: "Approve purchase order",
    description: "Approve a draft or pending-approval purchase order with sealed confirmation and start its durable send/delivery-tracking workflow. Requires a manager or owner role.",
    inputSchema: z.object({ poId: z.string().min(1).max(120), confirmationToken: confirmationTokenSchema }).strict(),
    outputSchema: z.object({
      po_id: z.string(),
      status: z.string(),
      approval_run_id: z.string().nullable(),
      trackingStarted: z.boolean()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["po-card"] } }
  }, async ({ poId, confirmationToken }, ctx) => {
    if (!canManage(tenant.role)) return err("403 Forbidden: approve_purchase_order requires the manager or owner role.");
    try {
      const confirmation = await confirmDestructiveAction({
        ctx,
        codec: codec(),
        supportsElicitation: supportsElicitation(),
        tool: "approve_purchase_order",
        action: `Approving purchase order ${poId} authorizes placing this order with its supplier.`,
        expected: poId,
        args: { poId },
        token: confirmationToken,
        closing: "The order will move to approved and be sent to the supplier, and tracked until delivery."
      });
      if (!confirmation.proceed) return confirmation.result;
      const limited = await writeLimit();
      if (!limited.allowed) return err(limited.message);

      const connectionString = db();
      let result: { po_id: string; status: string };
      let runId: string | null = null;
      if (options.poWorkflow) {
        runId = `po-track-${poId}-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
        await setPurchaseOrderApprovalRun(tenant, connectionString, poId, runId);
        await options.poWorkflow.create({
          id: runId,
          params: {
            tenant: { orgId: tenant.orgId, userId: tenant.userId, requestId: runId },
            poId,
            approverId: tenant.userId,
            mode: "approve"
          }
        });
        result = { po_id: poId, status: "approval_started" };
      } else {
        result = await approvePurchaseOrder(tenant, connectionString, { poId, approvedBy: tenant.userId });
      }
      return ok(
        `${runId ? `Started the approval, send and delivery-tracking workflow ${runId} for purchase order ${poId}.` : `Approved purchase order ${poId}.`}`,
        { po_id: result.po_id, status: result.status, approval_run_id: runId, trackingStarted: runId !== null },
        "po-card"
      );
    } catch (error) {
      console.error("approve_purchase_order failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("receive_purchase_order", {
    title: "Receive purchase order",
    description: "Receive an approved or sent purchase order into a location, increasing stock and recording receipt movements and a delivery-received event. Requires a manager or owner role.",
    inputSchema: z.object({ poId: z.string().min(1).max(120), locationId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({ po_id: z.string(), status: z.string(), movements_created: z.number(), workflowNotified: z.boolean() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["po-card"] } }
  }, async ({ poId, locationId }) => {
    if (!canManage(tenant.role)) return err("403 Forbidden: receive_purchase_order requires the manager or owner role.");
    try {
      const connectionString = db();
      const existing = await getPurchaseOrder(tenant, connectionString, poId);
      const result = await receivePurchaseOrder(tenant, connectionString, { poId, locationId, actorUserId: tenant.userId });
      let workflowNotified = false;
      const runId = existing?.approval_run_id;
      if (runId && options.poWorkflow) {
        try {
          await (await options.poWorkflow.get(runId)).sendEvent({ type: "delivery-received", payload: { poId } });
          workflowNotified = true;
        } catch {
          workflowNotified = false;
        }
      }
      return ok(`Received purchase order ${poId}. ${result.movements_created} stock movement(s) recorded.`, { ...result, workflowNotified }, "po-card");
    } catch (error) {
      console.error("receive_purchase_order failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });

  server.registerTool("cancel_purchase_order", {
    title: "Cancel purchase order",
    description: "Cancel a draft, pending-approval, approved, or sent purchase order that has not been received. Sealed confirmation required. Requires a manager or owner role.",
    inputSchema: z.object({ poId: z.string().min(1).max(120), confirmationToken: confirmationTokenSchema }).strict(),
    outputSchema: z.object({ po_id: z.string(), status: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    scopeChallenge: writeScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["po-card"] } }
  }, async ({ poId, confirmationToken }, ctx) => {
    if (!canManage(tenant.role)) return err("403 Forbidden: cancel_purchase_order requires the manager or owner role.");
    try {
      const confirmation = await confirmDestructiveAction({
        ctx,
        codec: codec(),
        supportsElicitation: supportsElicitation(),
        tool: "cancel_purchase_order",
        action: `Cancelling purchase order ${poId} closes it so no further stock is received against it.`,
        expected: poId,
        args: { poId },
        token: confirmationToken
      });
      if (!confirmation.proceed) return confirmation.result;
      const limited = await writeLimit();
      if (!limited.allowed) return err(limited.message);
      const result = await cancelPurchaseOrder(tenant, db(), { poId, actorUserId: tenant.userId });
      return ok(`Cancelled purchase order ${result.po_id}.`, result, "po-card");
    } catch (error) {
      console.error("cancel_purchase_order failed:", safePostgresErrorSummary(error));
      return err(asMessage(error));
    }
  });
}

async function productUnitCost(connectionString: string, orgId: string, productId: string): Promise<number> {
  return forTenant({ orgId }, connectionString, async (client) => {
    const result = await client.query<{ unit_cost: string }>(
      "SELECT unit_cost::text AS unit_cost FROM public.products WHERE product_id = $1",
      [productId]
    );
    if (!result.rows[0]) throw new Error("Product not found in this company.");
    return Number(result.rows[0].unit_cost);
  });
}

async function estimateOrderTotal(
  orgId: string,
  connectionString: string,
  supplierId: string,
  lines: Array<{ productId: string; quantity: number }>
): Promise<number> {
  return forTenant({ orgId }, connectionString, async (client) => {
    let total = 0;
    const seen = new Set<string>();
    for (const line of lines) {
      if (seen.has(line.productId)) continue;
      seen.add(line.productId);
      const result = await client.query<{ unit_cost: string; supplier_id: string }>(
        "SELECT unit_cost::text AS unit_cost, supplier_id FROM public.products WHERE product_id = $1",
        [line.productId]
      );
      if (!result.rows[0]) throw new Error(`Product ${line.productId} was not found in this company.`);
      if (result.rows[0].supplier_id !== supplierId) {
        throw new Error(`Product ${line.productId} belongs to a different supplier.`);
      }
      total += line.quantity * Number(result.rows[0].unit_cost);
    }
    return total;
  });
}

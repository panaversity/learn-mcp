import type { Client } from "pg";
import { forTenant } from "./postgres";
import { insertOutboxEvent } from "./event-outbox";
import type { ToolTenantContext } from "./tenant";

export type InventoryTenant = Pick<ToolTenantContext, "orgId">;

export interface ProductRow {
  product_id: string;
  sku: string;
  name: string;
  category: string;
  supplier_id: string;
  supplier_name: string;
  unit_cost: string;
  reorder_point: number;
  description: string;
  on_hand: number;
  low_stock: boolean;
}

export interface StockRow {
  product_id: string;
  sku: string;
  name: string;
  location_id: string;
  location_name: string;
  on_hand: number;
  reorder_point: number;
  updated_at: string;
}

export interface StockMovementSummary {
  movement_id: string;
  product_id: string;
  sku: string;
  delta: number;
  reason: string;
  location_name: string;
  occurred_at: string;
}

export interface SupplierProductRow {
  product_id: string;
  sku: string;
  name: string;
  on_hand: number;
  reorder_point: number;
}

export interface SupplierHeaderRow {
  supplier_id: string;
  name: string;
  contact_email: string;
  lead_time_days: number;
  notes: string;
  payment_terms: string;
  return_terms: string;
  product_count: number;
}

export type SupplierRow = SupplierHeaderRow;

export interface StatusHistoryEntry {
  status: string;
  at: string;
  by: string;
  reason: string;
}

export interface PurchaseOrderRow {
  po_id: string;
  po_number: string | null;
  supplier_id: string;
  supplier_name: string;
  status: string;
  total_amount: string;
  created_by: string;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  sent_at: string | null;
  received_at: string | null;
  expected_at: string | null;
  notes: string;
  approval_run_id: string | null;
  status_history: StatusHistoryEntry[];
  line_count: number;
}

export interface PurchaseOrderLineRow {
  product_id: string;
  sku: string;
  name: string;
  quantity: number;
  unit_cost: string;
  line_total: string;
}

export interface DashboardRow {
  product_count: number;
  low_stock_count: number;
  open_po_count: number;
  pending_approval_count: number;
  stock_value: string;
  recent_movements: StockMovementSummary[];
}

function toInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export function toStatusHistory(value: unknown): StatusHistoryEntry[] {
  const raw = typeof value === "string"
    ? (() => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          return [];
        }
      })()
    : value;
  if (!Array.isArray(raw)) return [];
  const entries: StatusHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.status !== "string" || typeof record.at !== "string") continue;
    entries.push({
      status: record.status,
      at: record.at,
      by: typeof record.by === "string" ? record.by : "",
      reason: typeof record.reason === "string" ? record.reason : ""
    });
  }
  return entries;
}

export function historyWith(current: StatusHistoryEntry[], entry: StatusHistoryEntry): string {
  return JSON.stringify([...current, entry]);
}

const PO_SELECT = `po.po_id, po.po_number, po.supplier_id, s.name AS supplier_name, po.status,
  po.total_amount::text AS total_amount, po.created_by, po.approved_by,
  po.created_at::text, po.updated_at::text,
  po.approved_at::text AS approved_at, po.sent_at::text AS sent_at,
  po.received_at::text AS received_at, po.expected_at::text AS expected_at,
  po.notes, po.approval_run_id, po.status_history`;

const PO_GROUP_BY = `po.po_id, po.po_number, po.supplier_id, s.name, po.status, po.total_amount,
  po.created_by, po.approved_by, po.created_at, po.updated_at, po.approved_at, po.sent_at,
  po.received_at, po.expected_at, po.notes, po.approval_run_id, po.status_history`;

function mapPurchaseOrder(row: Omit<PurchaseOrderRow, "status_history" | "line_count"> & { status_history: unknown; line_count: number }): PurchaseOrderRow {
  return {
    ...row,
    line_count: toInt(row.line_count),
    status_history: toStatusHistory(row.status_history)
  };
}

export async function listProducts(
  tenant: InventoryTenant,
  connectionString: string,
  options: { q?: string; category?: string; lowStockOnly?: boolean; limit: number; offset: number }
): Promise<ProductRow[]> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const q = options.q?.trim() ?? "";
    const category = options.category?.trim() ?? "";
    const result = await client.query<ProductRow>(
      `SELECT
         p.product_id,
         p.sku,
         p.name,
         p.category,
         p.supplier_id,
         s.name AS supplier_name,
         p.unit_cost::text AS unit_cost,
         p.reorder_point,
         p.description,
         COALESCE(sum(sl.on_hand), 0)::int AS on_hand,
         (COALESCE(sum(sl.on_hand), 0) <= p.reorder_point) AS low_stock
       FROM public.products p
       JOIN public.suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
       LEFT JOIN public.stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
       WHERE ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%' OR p.category ILIKE '%' || $1 || '%')
         AND ($5 = '' OR p.category ILIKE $5)
       GROUP BY p.product_id, p.sku, p.name, p.category, p.supplier_id, s.name, p.unit_cost, p.reorder_point, p.description
       HAVING ($2::boolean IS FALSE OR COALESCE(sum(sl.on_hand), 0) <= p.reorder_point)
       ORDER BY (COALESCE(sum(sl.on_hand), 0) <= p.reorder_point) DESC, p.name ASC, p.product_id ASC
       LIMIT $3 OFFSET $4`,
      [q, options.lowStockOnly === true, options.limit, options.offset, category]
    );
    return result.rows.map((row) => ({
      ...row,
      reorder_point: toInt(row.reorder_point),
      on_hand: toInt(row.on_hand),
      low_stock: Boolean(row.low_stock)
    }));
  });
}

export async function getProductStock(
  tenant: InventoryTenant,
  connectionString: string,
  productId: string
): Promise<{
  product: { product_id: string; sku: string; name: string; reorder_point: number } | null;
  locations: StockRow[];
  recent_movements: StockMovementSummary[];
}> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const product = await client.query<{ product_id: string; sku: string; name: string; reorder_point: number }>(
      `SELECT product_id, sku, name, reorder_point FROM public.products WHERE product_id = $1`,
      [productId]
    );
    if (product.rowCount === 0) return { product: null, locations: [], recent_movements: [] };
    const locations = await client.query<StockRow>(
      `SELECT sl.product_id, p.sku, p.name, sl.location_id, l.name AS location_name, sl.on_hand, p.reorder_point, sl.updated_at::text
       FROM public.stock_levels sl
       JOIN public.products p ON p.org_id = sl.org_id AND p.product_id = sl.product_id
       JOIN public.locations l ON l.org_id = sl.org_id AND l.location_id = sl.location_id
       WHERE sl.product_id = $1
       ORDER BY l.name ASC, sl.location_id ASC`,
      [productId]
    );
    const movements = await client.query<StockMovementSummary>(
      `SELECT sm.movement_id, sm.product_id, p.sku, sm.delta, sm.reason, l.name AS location_name, sm.occurred_at::text
       FROM public.stock_movements sm
       JOIN public.products p ON p.org_id = sm.org_id AND p.product_id = sm.product_id
       JOIN public.locations l ON l.org_id = sm.org_id AND l.location_id = sm.location_id
       WHERE sm.product_id = $1
       ORDER BY sm.occurred_at DESC, sm.movement_id DESC
       LIMIT 10`,
      [productId]
    );
    return {
      product: { ...product.rows[0], reorder_point: toInt(product.rows[0].reorder_point) },
      locations: locations.rows.map((row) => ({ ...row, on_hand: toInt(row.on_hand), reorder_point: toInt(row.reorder_point) })),
      recent_movements: movements.rows.map((row) => ({ ...row, delta: toInt(row.delta) }))
    };
  });
}

const SUPPLIER_SELECT = `s.supplier_id, s.name, s.contact_email, s.lead_time_days, s.notes,
  s.payment_terms, s.return_terms, COUNT(p.product_id)::int AS product_count`;
const SUPPLIER_GROUP = `s.supplier_id, s.name, s.contact_email, s.lead_time_days, s.notes, s.payment_terms, s.return_terms`;

function mapSupplier(row: SupplierRow): SupplierRow {
  return { ...row, lead_time_days: toInt(row.lead_time_days), product_count: toInt(row.product_count) };
}

export async function listSuppliers(
  tenant: InventoryTenant,
  connectionString: string,
  options: { limit: number; offset: number }
): Promise<SupplierRow[]> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const result = await client.query<SupplierRow>(
      `SELECT ${SUPPLIER_SELECT}
       FROM public.suppliers s
       LEFT JOIN public.products p ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
       GROUP BY ${SUPPLIER_GROUP}
       ORDER BY s.name ASC, s.supplier_id ASC
       LIMIT $1 OFFSET $2`,
      [options.limit, options.offset]
    );
    return result.rows.map(mapSupplier);
  });
}

export async function getSupplierHeader(
  tenant: InventoryTenant,
  connectionString: string,
  supplierId: string
): Promise<SupplierHeaderRow | null> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const supplier = await client.query<SupplierRow>(
      `SELECT ${SUPPLIER_SELECT}
       FROM public.suppliers s
       LEFT JOIN public.products p ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
       WHERE s.supplier_id = $1
       GROUP BY ${SUPPLIER_GROUP}`,
      [supplierId]
    );
    if (supplier.rowCount === 0) return null;
    return mapSupplier(supplier.rows[0]);
  });
}

export async function getSupplierProducts(
  tenant: InventoryTenant,
  connectionString: string,
  supplierId: string
): Promise<SupplierProductRow[]> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const products = await client.query<SupplierProductRow>(
      `SELECT p.product_id, p.sku, p.name, COALESCE(sum(sl.on_hand), 0)::int AS on_hand, p.reorder_point
       FROM public.products p
       LEFT JOIN public.stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
       WHERE p.supplier_id = $1
       GROUP BY p.product_id, p.sku, p.name, p.reorder_point
       ORDER BY p.name ASC`,
      [supplierId]
    );
    return products.rows.map((row) => ({ ...row, on_hand: toInt(row.on_hand), reorder_point: toInt(row.reorder_point) }));
  });
}

export async function getSupplier(
  tenant: InventoryTenant,
  connectionString: string,
  supplierId: string
): Promise<(SupplierRow & { products: SupplierProductRow[] }) | null> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const supplier = await client.query<SupplierRow>(
      `SELECT ${SUPPLIER_SELECT}
       FROM public.suppliers s
       LEFT JOIN public.products p ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
       WHERE s.supplier_id = $1
       GROUP BY ${SUPPLIER_GROUP}`,
      [supplierId]
    );
    if (supplier.rowCount === 0) return null;
    const products = await client.query<SupplierProductRow>(
      `SELECT p.product_id, p.sku, p.name, COALESCE(sum(sl.on_hand), 0)::int AS on_hand, p.reorder_point
       FROM public.products p
       LEFT JOIN public.stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
       WHERE p.supplier_id = $1
       GROUP BY p.product_id, p.sku, p.name, p.reorder_point
       ORDER BY p.name ASC`,
      [supplierId]
    );
    return {
      ...mapSupplier(supplier.rows[0]),
      products: products.rows.map((row) => ({ ...row, on_hand: toInt(row.on_hand), reorder_point: toInt(row.reorder_point) }))
    };
  });
}

export async function listPurchaseOrders(
  tenant: InventoryTenant,
  connectionString: string,
  options: { status?: string; limit: number; offset: number }
): Promise<PurchaseOrderRow[]> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const status = options.status?.trim() ?? "";
    const result = await client.query(
      `SELECT ${PO_SELECT}, COUNT(pol.product_id)::int AS line_count
       FROM public.purchase_orders po
       JOIN public.suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
       LEFT JOIN public.purchase_order_lines pol ON pol.org_id = po.org_id AND pol.po_id = po.po_id
       WHERE ($1 = '' OR po.status = $1)
       GROUP BY ${PO_GROUP_BY}
       ORDER BY po.created_at DESC, po.po_id DESC
       LIMIT $2 OFFSET $3`,
      [status, options.limit, options.offset]
    );
    return result.rows.map((row) => mapPurchaseOrder(row as Parameters<typeof mapPurchaseOrder>[0]));
  });
}

export async function getPurchaseOrder(
  tenant: InventoryTenant,
  connectionString: string,
  poId: string
): Promise<(PurchaseOrderRow & { lines: PurchaseOrderLineRow[] }) | null> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const po = await client.query(
      `SELECT ${PO_SELECT}, COUNT(pol.product_id)::int AS line_count
       FROM public.purchase_orders po
       JOIN public.suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
       LEFT JOIN public.purchase_order_lines pol ON pol.org_id = po.org_id AND pol.po_id = po.po_id
       WHERE po.po_id = $1
       GROUP BY ${PO_GROUP_BY}`,
      [poId]
    );
    if (po.rowCount === 0) return null;
    const lines = await client.query<PurchaseOrderLineRow>(
      `SELECT pol.product_id, p.sku, p.name, pol.quantity, pol.unit_cost::text AS unit_cost,
              (pol.quantity * pol.unit_cost)::text AS line_total
       FROM public.purchase_order_lines pol
       JOIN public.products p ON p.org_id = pol.org_id AND p.product_id = pol.product_id
       WHERE pol.po_id = $1
       ORDER BY p.name ASC`,
      [poId]
    );
    return {
      ...mapPurchaseOrder(po.rows[0] as Parameters<typeof mapPurchaseOrder>[0]),
      lines: lines.rows.map((row) => ({ ...row, quantity: toInt(row.quantity) }))
    };
  });
}

export async function getInventoryDashboard(
  tenant: InventoryTenant,
  connectionString: string
): Promise<DashboardRow> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const summary = await client.query<{
      product_count: number;
      low_stock_count: number;
      open_po_count: number;
      pending_approval_count: number;
      stock_value: string;
    }>(
      `WITH product_stock AS (
         SELECT p.product_id, p.unit_cost, p.reorder_point, COALESCE(sum(sl.on_hand), 0)::int AS on_hand
         FROM public.products p
         LEFT JOIN public.stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
         GROUP BY p.product_id, p.unit_cost, p.reorder_point
       )
       SELECT
         COUNT(*)::int AS product_count,
         COUNT(*) FILTER (WHERE on_hand <= reorder_point)::int AS low_stock_count,
         (SELECT COUNT(*)::int FROM public.purchase_orders WHERE status IN ('draft', 'pending_approval', 'approved', 'sent')) AS open_po_count,
         (SELECT COUNT(*)::int FROM public.purchase_orders WHERE status = 'pending_approval') AS pending_approval_count,
         COALESCE(sum(on_hand * unit_cost), 0)::text AS stock_value
       FROM product_stock`
    );
    const movements = await client.query<StockMovementSummary>(
      `SELECT sm.movement_id, sm.product_id, p.sku, sm.delta, sm.reason, l.name AS location_name, sm.occurred_at::text
       FROM public.stock_movements sm
       JOIN public.products p ON p.org_id = sm.org_id AND p.product_id = sm.product_id
       JOIN public.locations l ON l.org_id = sm.org_id AND l.location_id = sm.location_id
       ORDER BY sm.occurred_at DESC, sm.movement_id DESC
       LIMIT 8`
    );
    const row = summary.rows[0];
    return {
      product_count: toInt(row.product_count),
      low_stock_count: toInt(row.low_stock_count),
      open_po_count: toInt(row.open_po_count),
      pending_approval_count: toInt(row.pending_approval_count),
      stock_value: row.stock_value ?? "0",
      recent_movements: movements.rows.map((m) => ({ ...m, delta: toInt(m.delta) }))
    };
  });
}

export async function recordStockMovement(
  tenant: InventoryTenant,
  connectionString: string,
  input: { productId: string; locationId: string; delta: number; reason: string; note: string; actorUserId: string }
): Promise<{ movement_id: string; on_hand: number }> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const product = await client.query("SELECT 1 FROM public.products WHERE product_id = $1", [input.productId]);
    if (product.rowCount === 0) throw new Error("Product not found in this company.");
    const location = await client.query("SELECT 1 FROM public.locations WHERE location_id = $1", [input.locationId]);
    if (location.rowCount === 0) throw new Error("Location not found in this company.");
    const existing = await client.query<{ on_hand: number }>(
      `SELECT on_hand FROM public.stock_levels WHERE product_id = $1 AND location_id = $2 FOR UPDATE`,
      [input.productId, input.locationId]
    );
    const current = existing.rowCount ? toInt(existing.rows[0].on_hand) : 0;
    const next = current + input.delta;
    if (next < 0) throw new Error(`Movement would make stock negative (current ${current}, delta ${input.delta}).`);
    if (existing.rowCount === 0) {
      await client.query(
        `INSERT INTO public.stock_levels (org_id, product_id, location_id, on_hand, updated_at)
         VALUES ($1, $2, $3, $4, now())`,
        [tenant.orgId, input.productId, input.locationId, next]
      );
    } else {
      await client.query(
        `UPDATE public.stock_levels SET on_hand = $1, updated_at = now() WHERE org_id = $2 AND product_id = $3 AND location_id = $4`,
        [next, tenant.orgId, input.productId, input.locationId]
      );
    }
    const movementId = `mov_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await client.query(
      `INSERT INTO public.stock_movements (org_id, movement_id, product_id, location_id, delta, reason, note, actor_user_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [tenant.orgId, movementId, input.productId, input.locationId, input.delta, input.reason, input.note, input.actorUserId]
    );
    if (input.delta < 0) {
      const agg = await client.query<{ on_hand: number; reorder_point: number; sku: string; name: string }>(
        `SELECT p.sku, p.name, p.reorder_point, COALESCE(sum(sl.on_hand), 0)::int AS on_hand
         FROM public.products p
         LEFT JOIN public.stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
         WHERE p.product_id = $1
         GROUP BY p.product_id, p.sku, p.name, p.reorder_point`,
        [input.productId]
      );
      const stats = agg.rows[0];
      if (stats) {
        const totalOnHand = toInt(stats.on_hand);
        const reorderPoint = toInt(stats.reorder_point);
        if (reorderPoint > 0 && totalOnHand <= reorderPoint) {
          await insertOutboxEvent(client, {
            orgId: tenant.orgId,
            eventId: `stock.low:${movementId}:${input.productId}`,
            name: "stock.low",
            userId: input.actorUserId,
            requestId: movementId,
            payload: {
              product_id: input.productId,
              sku: stats.sku,
              name: stats.name,
              on_hand: totalOnHand,
              reorder_point: reorderPoint,
              location_id: input.locationId,
              delta: input.delta,
              movement_id: movementId
            }
          });
        }
      }
    }
    return { movement_id: movementId, on_hand: next };
  });
}

export async function createPurchaseOrder(
  tenant: InventoryTenant,
  connectionString: string,
  input: {
    supplierId: string;
    createdBy: string;
    lines: Array<{ productId: string; quantity: number; unitCost?: number }>;
    notes?: string;
    status?: "draft" | "pending_approval";
    approvalThreshold?: number;
  }
): Promise<{ po_id: string; status: string; total_amount: string; po_number: string }> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const supplier = await client.query("SELECT 1 FROM public.suppliers WHERE supplier_id = $1", [input.supplierId]);
    if (supplier.rowCount === 0) throw new Error("Supplier not found in this company.");
    if (!input.lines.length) throw new Error("A purchase order needs at least one line.");
    const quantities = new Map<string, number>();
    for (const line of input.lines) {
      quantities.set(line.productId, (quantities.get(line.productId) ?? 0) + line.quantity);
    }
    let total = 0;
    const pricedLines: Array<{ productId: string; quantity: number; unitCost: number }> = [];
    for (const [productId, quantity] of quantities) {
      const product = await client.query<{ supplier_id: string; unit_cost: string }>(
        "SELECT supplier_id, unit_cost::text AS unit_cost FROM public.products WHERE product_id = $1",
        [productId]
      );
      if (product.rowCount === 0) throw new Error(`Product ${productId} was not found in this company.`);
      if (product.rows[0].supplier_id !== input.supplierId) {
        throw new Error(`Product ${productId} belongs to a different supplier.`);
      }
      if (product.rows[0].unit_cost === undefined) {
        throw new Error(`Product ${productId} price is not configured.`);
      }
      const unitCost = Number(product.rows[0].unit_cost);
      if (!Number.isFinite(unitCost) || unitCost < 0) throw new Error(`Product ${productId} price is not configured.`);
      total += quantity * unitCost;
      pricedLines.push({ productId, quantity, unitCost });
    }
    const status = input.status ?? (input.approvalThreshold !== undefined && total > input.approvalThreshold ? "pending_approval" : "draft");
    const poId = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const poNumber = `PO-${poId.slice(3).toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const history = historyWith([], { status, at: nowIso, by: input.createdBy, reason: "created" });
    await client.query(
      `INSERT INTO public.purchase_orders (org_id, po_id, po_number, supplier_id, status, total_amount, created_by, notes, status_history, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now(), now())`,
      [tenant.orgId, poId, poNumber, input.supplierId, status, total.toFixed(2), input.createdBy, (input.notes ?? "").slice(0, 2000), history]
    );
    for (const line of pricedLines) {
      await client.query(
        `INSERT INTO public.purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant.orgId, poId, line.productId, line.quantity, line.unitCost.toFixed(2)]
      );
    }
    return { po_id: poId, status, total_amount: total.toFixed(2), po_number: poNumber };
  });
}

export async function setPurchaseOrderApprovalRun(
  tenant: InventoryTenant,
  connectionString: string,
  poId: string,
  approvalRunId: string
): Promise<void> {
  await forTenant(tenant, connectionString, async (client: Client) => {
    await client.query(
      "UPDATE public.purchase_orders SET approval_run_id = $1, updated_at = now() WHERE org_id = $2 AND po_id = $3",
      [approvalRunId, tenant.orgId, poId]
    );
  });
}

export async function approvePurchaseOrder(
  tenant: InventoryTenant,
  connectionString: string,
  input: { poId: string; approvedBy: string; approvalRunId?: string }
): Promise<{ po_id: string; status: string }> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const po = await client.query<{ status: string; po_number: string | null; supplier_id: string; total_amount: string; status_history: unknown }>(
      "SELECT status, po_number, supplier_id, total_amount::text AS total_amount, status_history FROM public.purchase_orders WHERE po_id = $1 FOR UPDATE",
      [input.poId]
    );
    if (po.rowCount === 0) throw new Error("Purchase order not found in this company.");
    if (po.rows[0].status !== "draft" && po.rows[0].status !== "pending_approval") {
      throw new Error(`Only draft or pending_approval purchase orders can be approved (current: ${po.rows[0].status}).`);
    }
    const nowIso = new Date().toISOString();
    await client.query(
      `UPDATE public.purchase_orders
       SET status = 'approved', approved_by = $1, approved_at = now(),
           approval_run_id = COALESCE($4, approval_run_id), status_history = $5::jsonb, updated_at = now()
       WHERE org_id = $2 AND po_id = $3`,
      [
        input.approvedBy,
        tenant.orgId,
        input.poId,
        input.approvalRunId ?? null,
        historyWith(toStatusHistory(po.rows[0].status_history), { status: "approved", at: nowIso, by: input.approvedBy, reason: "approved" })
      ]
    );
    await insertOutboxEvent(client, {
      orgId: tenant.orgId,
      eventId: `po.approved:${input.poId}`,
      name: "po.approved",
      userId: input.approvedBy,
      requestId: input.approvalRunId ?? input.poId,
      payload: {
        po_id: input.poId,
        po_number: po.rows[0].po_number ?? input.poId,
        supplier_id: po.rows[0].supplier_id,
        status: "approved",
        total_amount: po.rows[0].total_amount,
        approved_by: input.approvedBy
      }
    });
    return { po_id: input.poId, status: "approved" };
  });
}

export async function receivePurchaseOrder(
  tenant: InventoryTenant,
  connectionString: string,
  input: { poId: string; locationId: string; actorUserId: string }
): Promise<{ po_id: string; status: string; movements_created: number }> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const po = await client.query<{ status: string; po_number: string | null; status_history: unknown }>(
      "SELECT status, po_number, status_history FROM public.purchase_orders WHERE po_id = $1 FOR UPDATE",
      [input.poId]
    );
    if (po.rowCount === 0) throw new Error("Purchase order not found in this company.");
    if (po.rows[0].status !== "approved" && po.rows[0].status !== "sent") {
      throw new Error(`Only approved or sent purchase orders can be received (current: ${po.rows[0].status}).`);
    }
    const location = await client.query("SELECT 1 FROM public.locations WHERE location_id = $1", [input.locationId]);
    if (location.rowCount === 0) throw new Error("Location not found in this company.");
    const lines = await client.query<{ product_id: string; quantity: number }>(
      "SELECT product_id, quantity FROM public.purchase_order_lines WHERE po_id = $1 ORDER BY product_id",
      [input.poId]
    );
    let movements = 0;
    for (const line of lines.rows) {
      const qty = toInt(line.quantity);
      const existing = await client.query<{ on_hand: number }>(
        "SELECT on_hand FROM public.stock_levels WHERE product_id = $1 AND location_id = $2 FOR UPDATE",
        [line.product_id, input.locationId]
      );
      const current = existing.rowCount ? toInt(existing.rows[0].on_hand) : 0;
      const next = current + qty;
      if (existing.rowCount === 0) {
        await client.query(
          `INSERT INTO public.stock_levels (org_id, product_id, location_id, on_hand, updated_at) VALUES ($1, $2, $3, $4, now())`,
          [tenant.orgId, line.product_id, input.locationId, next]
        );
      } else {
        await client.query(
          `UPDATE public.stock_levels SET on_hand = $1, updated_at = now() WHERE org_id = $2 AND product_id = $3 AND location_id = $4`,
          [next, tenant.orgId, line.product_id, input.locationId]
        );
      }
      const movementId = `mov_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await client.query(
        `INSERT INTO public.stock_movements (org_id, movement_id, product_id, location_id, delta, reason, note, actor_user_id, occurred_at)
         VALUES ($1, $2, $3, $4, $5, 'receipt', $6, $7, now())`,
        [tenant.orgId, movementId, line.product_id, input.locationId, qty, `Received from ${input.poId}`, input.actorUserId]
      );
      movements++;
    }
    const nowIso = new Date().toISOString();
    await client.query(
      `UPDATE public.purchase_orders
       SET status = 'received', received_at = now(), status_history = $3::jsonb, updated_at = now()
       WHERE org_id = $1 AND po_id = $2`,
      [
        tenant.orgId,
        input.poId,
        historyWith(toStatusHistory(po.rows[0].status_history), { status: "received", at: nowIso, by: input.actorUserId, reason: "delivery received" })
      ]
    );
    await insertOutboxEvent(client, {
      orgId: tenant.orgId,
      eventId: `delivery.received:${input.poId}`,
      name: "delivery.received",
      userId: input.actorUserId,
      requestId: input.poId,
      payload: {
        po_id: input.poId,
        po_number: po.rows[0].po_number ?? input.poId,
        status: "received",
        location_id: input.locationId,
        movements_created: movements,
        received_by: input.actorUserId
      }
    });
    return { po_id: input.poId, status: "received", movements_created: movements };
  });
}

export async function cancelPurchaseOrder(
  tenant: InventoryTenant,
  connectionString: string,
  input: { poId: string; actorUserId?: string }
): Promise<{ po_id: string; status: string }> {
  return forTenant(tenant, connectionString, async (client: Client) => {
    const po = await client.query<{ status: string; status_history: unknown }>(
      "SELECT status, status_history FROM public.purchase_orders WHERE po_id = $1 FOR UPDATE",
      [input.poId]
    );
    if (po.rowCount === 0) throw new Error("Purchase order not found in this company.");
    if (po.rows[0].status === "received" || po.rows[0].status === "cancelled") {
      throw new Error(`Cannot cancel a ${po.rows[0].status} purchase order.`);
    }
    const nowIso = new Date().toISOString();
    await client.query(
      `UPDATE public.purchase_orders SET status = 'cancelled', status_history = $3::jsonb, updated_at = now() WHERE org_id = $1 AND po_id = $2`,
      [
        tenant.orgId,
        input.poId,
        historyWith(toStatusHistory(po.rows[0].status_history), { status: "cancelled", at: nowIso, by: input.actorUserId ?? "", reason: "cancelled" })
      ]
    );
    return { po_id: input.poId, status: "cancelled" };
  });
}

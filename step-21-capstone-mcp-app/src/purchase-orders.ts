import type { Client } from "pg";
import { findSupplierIdByName, SupplierNotFoundError } from "./suppliers";
import { recordStockMovement } from "./stock";

export interface NewPurchaseOrderItem {
  productName: string;
  quantity: number;
}

export interface NewPurchaseOrderInput {
  orgId: string;
  userId: string;
  supplierName: string;
  items: NewPurchaseOrderItem[];
}

export interface CreatedPurchaseOrderLine {
  productName: string;
  quantity: number;
  unitCost: string;
  lineTotal: string;
}

export interface CreatedPurchaseOrder {
  poId: string;
  supplierName: string;
  items: CreatedPurchaseOrderLine[];
  orderTotal: string;
}

export class PurchaseOrderValidationError extends Error {}

// Transaction boundaries are owned by db.ts's forTenant(), which also
// sets the tenant this transaction runs under - not here. Either every
// row is inserted - the PO header and every line - or none are: an
// unknown supplier or product name rolls the whole call back.
export async function createPurchaseOrder(
  client: Client,
  input: NewPurchaseOrderInput,
): Promise<CreatedPurchaseOrder> {
  if (input.items.length === 0) {
    throw new PurchaseOrderValidationError("A purchase order needs at least one item.");
  }

  let supplierId: string;
  try {
    supplierId = await findSupplierIdByName(client, input.orgId, input.supplierName);
  } catch (error) {
    if (error instanceof SupplierNotFoundError) {
      throw new PurchaseOrderValidationError(error.message);
    }
    throw error;
  }

  const po = await client.query<{ po_id: string }>(
    "insert into purchase_orders (org_id, supplier_id, created_by) values ($1, $2, $3) returning po_id",
    [input.orgId, supplierId, input.userId],
  );
  const poId = po.rows[0]!.po_id;

  const lines: CreatedPurchaseOrderLine[] = [];
  let orderTotal = 0;
  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i]!;
    const product = await client.query<{ product_id: string; name: string; unit_cost: string }>(
      "select product_id, name, unit_cost from products where org_id = $1 and name ilike $2",
      [input.orgId, item.productName],
    );
    const row = product.rows[0];
    if (!row) {
      throw new PurchaseOrderValidationError(`No product named "${item.productName}".`);
    }
    await client.query(
      "insert into purchase_order_items (org_id, po_id, line_no, product_id, quantity, unit_cost) values ($1, $2, $3, $4, $5, $6)",
      [input.orgId, poId, i + 1, row.product_id, item.quantity, row.unit_cost],
    );
    const lineTotal = Number(row.unit_cost) * item.quantity;
    orderTotal += lineTotal;
    lines.push({
      productName: row.name,
      quantity: item.quantity,
      unitCost: row.unit_cost,
      lineTotal: lineTotal.toFixed(2),
    });
  }

  return { poId, supplierName: input.supplierName, items: lines, orderTotal: orderTotal.toFixed(2) };
}

export interface PurchaseOrderListRow {
  poId: string;
  supplierName: string;
  status: string;
  createdAt: string;
  itemCount: number;
  orderTotal: string;
}

export async function listPurchaseOrders(client: Client, orgId: string, limit: number): Promise<PurchaseOrderListRow[]> {
  const result = await client.query<{
    po_id: string;
    supplier_name: string;
    status: string;
    created_at: string;
    item_count: string;
    order_total: string;
  }>(
    `select
       po.po_id,
       s.name as supplier_name,
       po.status,
       to_char(po.created_at, 'YYYY-MM-DD') as created_at,
       count(poi.line_no) as item_count,
       sum(poi.quantity * poi.unit_cost) as order_total
     from purchase_orders po
     join suppliers s on s.org_id = po.org_id and s.supplier_id = po.supplier_id
     join purchase_order_items poi on poi.org_id = po.org_id and poi.po_id = po.po_id
     where po.org_id = $1
     group by po.po_id, s.name, po.status, po.created_at
     order by po.po_id desc
     limit $2`,
    [orgId, limit],
  );
  return result.rows.map((row) => ({
    poId: row.po_id,
    supplierName: row.supplier_name,
    status: row.status,
    createdAt: row.created_at,
    itemCount: Number(row.item_count),
    orderTotal: row.order_total,
  }));
}

export class PurchaseOrderNotFoundError extends Error {}

// Approving a PO is a status change plus - once it ships - the actual
// stock receipt. This step doesn't model Workflows' wait-for-delivery
// pattern (see NOTES.md's "extras we left out"): approval here means
// "the manager signed off and the stock is now expected," recorded
// immediately as a receipt movement, not a multi-day wait for a
// supplier's own confirmation.
export async function approvePurchaseOrder(client: Client, orgId: string, poId: string): Promise<void> {
  const po = await client.query<{ status: string }>(
    "select status from purchase_orders where org_id = $1 and po_id = $2",
    [orgId, poId],
  );
  const row = po.rows[0];
  if (!row) throw new PurchaseOrderNotFoundError(`No purchase order with ID "${poId}" for your company.`);
  if (row.status !== "draft" && row.status !== "submitted") {
    throw new PurchaseOrderValidationError(`Purchase order ${poId} is already ${row.status}.`);
  }

  const items = await client.query<{ product_id: string; quantity: number }>(
    "select product_id, quantity from purchase_order_items where org_id = $1 and po_id = $2",
    [orgId, poId],
  );
  for (const item of items.rows) {
    await recordStockMovement(client, orgId, item.product_id, item.quantity, "receipt");
  }
  await client.query("update purchase_orders set status = 'received' where org_id = $1 and po_id = $2", [orgId, poId]);
}

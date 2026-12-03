import type { Client } from "pg";

export interface ProductListFilters {
  orgId: string;
  nameContains?: string;
  lowStockOnly?: boolean;
  cursor?: string;
  limit: number;
}

export interface ProductRow {
  productId: string;
  sku: string;
  name: string;
  quantityOnHand: number;
  reorderPoint: number;
  reorderQuantity: number;
}

export interface ProductListResult {
  products: ProductRow[];
  nextCursor: string | null;
}

function encodeCursor(productId: string): string {
  return Buffer.from(productId, "utf8").toString("base64");
}

function decodeCursor(cursor: string): string {
  return Buffer.from(cursor, "base64").toString("utf8");
}

// Stock on hand is never a stored counter, always sum(quantity_delta)
// over this product's own movements (see 0003_purchase_orders.sql) -
// computed here with a correlated subquery rather than a join, so a
// product with zero movements still gets a row (coalesce to 0), not
// one silently dropped by an inner join.
export async function listProducts(client: Client, filters: ProductListFilters): Promise<ProductListResult> {
  const afterProductId = filters.cursor ? decodeCursor(filters.cursor) : null;
  const result = await client.query<{
    product_id: string;
    sku: string;
    name: string;
    quantity_on_hand: string;
    reorder_point: number;
    reorder_quantity: number;
  }>(
    `select
       p.product_id, p.sku, p.name, p.reorder_point, p.reorder_quantity,
       coalesce((select sum(sm.quantity_delta) from stock_movements sm
                 where sm.org_id = p.org_id and sm.product_id = p.product_id), 0) as quantity_on_hand
     from products p
     where p.org_id = $1
       and ($2::text is null or p.name ilike '%' || $2 || '%')
       and ($3::bigint is null or p.product_id > $3)
     order by p.product_id
     limit $4`,
    [filters.orgId, filters.nameContains ?? null, afterProductId, filters.limit + 1],
  );
  const hasMore = result.rows.length > filters.limit;
  const page = result.rows.slice(0, filters.limit).map((row) => ({
    productId: row.product_id,
    sku: row.sku,
    name: row.name,
    quantityOnHand: Number(row.quantity_on_hand),
    reorderPoint: row.reorder_point,
    reorderQuantity: row.reorder_quantity,
  }));
  // lowStockOnly filters in application code, after paging, the same
  // simplification get_sales_summary's own teaching code accepts
  // elsewhere - a real product would push this into the WHERE clause
  // instead of risking a short page.
  const filtered = filters.lowStockOnly ? page.filter((p) => p.quantityOnHand <= p.reorderPoint) : page;
  return {
    products: filtered,
    nextCursor: hasMore ? encodeCursor(page[page.length - 1]!.productId) : null,
  };
}

export async function recordStockMovement(
  client: Client,
  orgId: string,
  productId: string,
  quantityDelta: number,
  reason: "count" | "sale" | "receipt" | "adjustment",
): Promise<string> {
  const result = await client.query<{ movement_id: string }>(
    "insert into stock_movements (org_id, product_id, quantity_delta, reason) values ($1, $2, $3, $4) returning movement_id",
    [orgId, productId, quantityDelta, reason],
  );
  return result.rows[0]!.movement_id;
}

export class ProductNotFoundError extends Error {}

// Used by bulk_import_stock_count: a stock count replaces the on-hand
// quantity rather than adding to it, so the recorded movement is the
// DIFFERENCE between the counted quantity and what the ledger already
// says is on hand - keeping the ledger-of-deltas design intact instead
// of special-casing "this one movement type is actually absolute."
export async function applyStockCount(client: Client, orgId: string, sku: string, quantityCounted: number): Promise<string> {
  const product = await client.query<{ product_id: string; quantity_on_hand: string }>(
    `select p.product_id,
            coalesce((select sum(sm.quantity_delta) from stock_movements sm
                      where sm.org_id = p.org_id and sm.product_id = p.product_id), 0) as quantity_on_hand
     from products p where p.org_id = $1 and p.sku = $2`,
    [orgId, sku],
  );
  const row = product.rows[0];
  if (!row) throw new ProductNotFoundError(`No product with SKU "${sku}".`);
  const delta = quantityCounted - Number(row.quantity_on_hand);
  return recordStockMovement(client, orgId, row.product_id, delta, "count");
}

export interface DashboardOverview {
  totalSkus: number;
  lowStockCount: number;
  pendingPurchaseOrders: number;
  stockValue: string;
}

export async function getDashboardOverview(client: Client, orgId: string): Promise<DashboardOverview> {
  const result = await client.query<{
    total_skus: string;
    low_stock_count: string;
    stock_value: string | null;
  }>(
    `select
       count(*) as total_skus,
       count(*) filter (
         where coalesce((select sum(sm.quantity_delta) from stock_movements sm
                         where sm.org_id = p.org_id and sm.product_id = p.product_id), 0) <= p.reorder_point
       ) as low_stock_count,
       coalesce(sum(
         p.unit_cost * coalesce((select sum(sm.quantity_delta) from stock_movements sm
                                 where sm.org_id = p.org_id and sm.product_id = p.product_id), 0)
       ), 0) as stock_value
     from products p
     where p.org_id = $1`,
    [orgId],
  );
  const pending = await client.query<{ count: string }>(
    "select count(*) from purchase_orders where org_id = $1 and status in ('draft', 'submitted', 'approved')",
    [orgId],
  );
  const row = result.rows[0]!;
  return {
    totalSkus: Number(row.total_skus),
    lowStockCount: Number(row.low_stock_count),
    pendingPurchaseOrders: Number(pending.rows[0]!.count),
    stockValue: row.stock_value ?? "0",
  };
}

import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";
import type { OrderImportRow } from "./order-import-message.js";
import type { OrderWriter } from "./order-import-store.js";

/** Deterministic order id from tenant, import and row; retries cannot duplicate an imported order. */
export function orderImportOrderId(orgId: string, importId: string, rowNumber: number): string {
  return `ordimp_${orgId}_${importId}_${rowNumber}`;
}

/** Writes through the existing normalized order schema; unknown tenant-local references fail permanently. */
export class PostgresOrderWriter implements OrderWriter {
  async writeOnce(db: TxQueryable, tenant: TenantContext, row: OrderImportRow, _idempotencyKey: string, importId: string): Promise<void> {
    const orgId = tenant.orgId;
    if (!orgId) throw new PermanentOrderImportError("FORBIDDEN: tenant org required.");
    const customer = await db.query("SELECT 1 AS ok FROM customers WHERE org_id=$1 AND customer_id=$2", [orgId, row.customerId]);
    if (customer.rows.length === 0) throw new PermanentOrderImportError("customer not found");
    const product = await db.query("SELECT unit_price::float8 AS unit_price FROM products WHERE org_id=$1 AND product_id=$2", [orgId, row.productId]);
    if (product.rows.length === 0) throw new PermanentOrderImportError("product not found");
    const unitPrice = Number(product.rows[0].unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new PermanentOrderImportError("invalid product price");

    const orderId = orderImportOrderId(orgId, importId, row.rowNumber);
    await db.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, orderId, row.customerId, new Date().toISOString()],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2,1,$3,$4,$5)
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [orgId, orderId, row.productId, row.quantity, unitPrice],
    );
  }
}

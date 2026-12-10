// Step 15: concrete `OrderWriter`. Idempotent per-row order creation against the EXISTING schema -- NO new tables.
// Schema used (verified in db/migrations): orders(org_id,order_id,customer_id,ordered_at) PK(org_id,order_id);
// order_items(org_id,order_id,line_no,product_id,quantity,unit_price) PK(org_id,order_id,line_no); unit_price numeric(12,2)
// snapshot from products; FKs keep references inside the same company; RLS forced (app.tenant_id) + explicit org filter.
// Idempotency WITHOUT schema change: order_id is DETERMINISTIC over (org_id, importId, rowNumber) == idempotencyKey;
// INSERT ... ON CONFLICT DO NOTHING. Consumer runs writeOnce + recordRowSucceeded in ONE forTenant transaction
// (order-import-consumer.processOneRow), so a retried delivery re-runs safely; `writeOnce` must never double-create.
// Unknown customer/product in this company -> PermanentOrderImportError (no partial write; nothing faked).
// NOTE: this does NOT emit `order.created`. The order-import contract has no eventCtx; order-import inserts orders
// directly, not through `createOrder`. (order.created for create_order uses the transactional outbox -> EVENT_QUEUE.)
import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";
import type { OrderImportRow } from "./order-import-message.js";
import type { OrderWriter } from "./order-import-store.js";

/** Deterministic order id from (org_id, importId, rowNumber); matches makeIdempotencyKey; org-scoped PK; text. */
export function orderImportOrderId(orgId: string, importId: string, rowNumber: number): string {
  return `ordimp_${orgId}_${importId}_${rowNumber}`;
}

export class PostgresOrderWriter implements OrderWriter {
  async writeOnce(db: TxQueryable, tenant: TenantContext, row: OrderImportRow, idempotencyKey: string, importId: string): Promise<void> {
    void idempotencyKey; // order id derived below from the same components; no extra idempotency table/schema needed
    const orgId = tenant.orgId;
    if (!orgId) throw new PermanentOrderImportError("FORBIDDEN: tenant org required.");

    // customer must exist in THIS company (RLS hides other orgs); not found -> permanent
    const cust = await db.query(`SELECT 1 AS ok FROM customers WHERE org_id=$1 AND customer_id=$2`, [orgId, row.customerId]);
    if (cust.rows.length === 0) throw new PermanentOrderImportError("customer not found");

    // product must exist in THIS company; snapshot current price (same rule as createOrder)
    const prod = await db.query(`SELECT unit_price::float8 AS unit_price FROM products WHERE org_id=$1 AND product_id=$2`, [orgId, row.productId]);
    if (prod.rows.length === 0) throw new PermanentOrderImportError("product not found");
    const unitPrice = Number(prod.rows[0].unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new PermanentOrderImportError("invalid product price");

    const orderId = orderImportOrderId(orgId, importId, row.rowNumber);
    const orderedAt = new Date().toISOString();

    await db.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, orderId, row.customerId, orderedAt],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2,1,$3,$4,$5)
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [orgId, orderId, row.productId, row.quantity, unitPrice],
    );
  }
}

import type { TenantContext } from "../tenant/tenant.js";
import type { TxQueryable } from "../sales/db.js";
import type { OrderImportRow } from "./order-import-message.js";
import type { OrderWriter } from "./order-import-store.js";
import { PermanentOrderImportError } from "./order-import-consumer.js";

/** Idempotent order writer. The unique import-row marker and order write commit in one tenant transaction. */
export class NeonOrderWriter implements OrderWriter {
  async writeOnce(db: TxQueryable, tenant: TenantContext, row: OrderImportRow, idempotencyKey: string, importId: string): Promise<void> {
    const orgId = tenant.orgId;
    const claimed = await db.query(
      `INSERT INTO order_import_processed (org_id,import_id,row_number,idempotency_key,accounted)
       VALUES ($1,$2,$3,$4,false) ON CONFLICT (org_id,import_id,row_number) DO NOTHING RETURNING 1`,
      [orgId, importId, row.rowNumber, idempotencyKey],
    );
    if (!claimed.rows.length) return;
    const customer = await db.query("SELECT 1 FROM customers WHERE org_id=$1 AND customer_id=$2", [orgId, row.customerId]);
    if (!customer.rows.length) throw new PermanentOrderImportError("customer not found");
    const product = await db.query("SELECT unit_price FROM products WHERE org_id=$1 AND product_id=$2", [orgId, row.productId]);
    if (!product.rows.length) throw new PermanentOrderImportError("product not found");
    const orderId = `ord_${crypto.randomUUID()}`;
    await db.query("INSERT INTO orders (org_id,order_id,customer_id,ordered_at) VALUES ($1,$2,$3,now())", [orgId, orderId, row.customerId]);
    await db.query(
      "INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ($1,$2,1,$3,$4,$5)",
      [orgId, orderId, row.productId, row.quantity, Number(product.rows[0].unit_price)],
    );
  }
}

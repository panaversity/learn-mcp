import { describe, expect, it } from "vitest";
import type { SqlClient } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { PostgresOrderWriter, orderImportOrderId } from "../src/orders/order-writer.js";
import { PermanentOrderImportError } from "../src/orders/order-import-consumer.js";
import type { OrderImportRow } from "../src/orders/order-import-message.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };
const ROW: OrderImportRow = { rowNumber: 7, customerId: "cust-1", productId: "prod-1", quantity: 3 };

// Fake db: customer found; product found with unit_price 9.99; records queries.
function fakeDb(opts: { customer?: boolean; product?: boolean; unitPrice?: number } = {}): { db: SqlClient; queries: Array<{ text: string; params: unknown[] }> } {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const db: SqlClient = {
    async query(text, params = []) {
      queries.push({ text, params });
      if (/FROM customers/i.test(text)) return { rows: opts.customer === false ? [] : [{ ok: 1 }] };
      if (/FROM products/i.test(text)) return { rows: opts.product === false ? [] : [{ unit_price: opts.unitPrice ?? 9.99 }] };
      return { rows: [] };
    },
  };
  return { db, queries };
}

describe("PostgresOrderWriter (concrete OrderWriter, existing schema, no new tables)", () => {
  const writer = new PostgresOrderWriter();

  it("writes one order + one line item with snapshot price, idempotent ON CONFLICT, org-scoped + RLS-filtered", async () => {
    const { db, queries } = fakeDb({ unitPrice: 9.99 });
    await writer.writeOnce(db, TENANT, ROW, JSON.stringify(["org-1", "imp-1", 7]), "imp-1");

    const orderInsert = queries.find((q) => /INSERT INTO orders/i.test(q.text))!;
    expect(orderInsert.text).toMatch(/ON CONFLICT \(org_id, order_id\) DO NOTHING/);
    expect(orderInsert.params[0]).toBe("org-1");
    expect(orderInsert.params[1]).toBe(orderImportOrderId("org-1", "imp-1", 7));
    expect(orderInsert.params[2]).toBe("cust-1");

    const itemInsert = queries.find((q) => /INSERT INTO order_items/i.test(q.text))!;
    expect(itemInsert.text).toMatch(/ON CONFLICT \(org_id, order_id, line_no\) DO NOTHING/);
    expect(itemInsert.params[2]).toBe("prod-1"); // product_id
    expect(itemInsert.params[3]).toBe(3);        // quantity
    expect(itemInsert.params[4]).toBe(9.99);     // snapshot unit_price

    // every read is org-filtered (RLS backstop)
    for (const q of queries.filter((q) => /FROM (customers|products)/i.test(q.text))) expect(q.params[0]).toBe("org-1");
  });

  it("deterministic order id == idempotency components; retry-safe", () => {
    expect(orderImportOrderId("org-1", "imp-1", 7)).toBe(orderImportOrderId("org-1", "imp-1", 7));
    expect(orderImportOrderId("org-1", "imp-1", 7)).not.toBe(orderImportOrderId("org-1", "imp-1", 8));
    expect(orderImportOrderId("org-1", "imp-1", 7)).not.toBe(orderImportOrderId("org-2", "imp-1", 7));
  });

  it("unknown customer or product in this company -> PermanentOrderImportError, no insert", async () => {
    const c = fakeDb({ customer: false });
    await expect(writer.writeOnce(c.db, TENANT, ROW, "k", "imp-1")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(c.queries.some((q) => /INSERT INTO/i.test(q.text))).toBe(false);

    const p = fakeDb({ product: false });
    await expect(writer.writeOnce(p.db, TENANT, ROW, "k", "imp-1")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(p.queries.some((q) => /INSERT INTO/i.test(q.text))).toBe(false);
  });
});

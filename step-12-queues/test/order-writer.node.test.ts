import { describe, expect, it } from "vitest";
import type { SqlClient } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { PostgresOrderWriter, orderImportOrderId } from "../src/orders/order-writer.js";
import { PermanentOrderImportError } from "../src/orders/order-import-consumer.js";
import type { OrderImportRow } from "../src/orders/order-import-message.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };
const ROW: OrderImportRow = { rowNumber: 7, customerId: "cust-1", productId: "prod-1", quantity: 3 };

function fakeDb(opts: { customer?: boolean; product?: boolean; unitPrice?: number } = {}) {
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

describe("PostgresOrderWriter", () => {
  it("writes a deterministic tenant-scoped order and line item idempotently", async () => {
    const { db, queries } = fakeDb();
    await new PostgresOrderWriter().writeOnce(db, TENANT, ROW, JSON.stringify(["org-1", "imp-1", 7]), "imp-1");
    const order = queries.find((query) => /INSERT INTO orders/i.test(query.text))!;
    expect(order.text).toMatch(/ON CONFLICT \(org_id, order_id\) DO NOTHING/);
    expect(order.params.slice(0, 3)).toEqual(["org-1", orderImportOrderId("org-1", "imp-1", 7), "cust-1"]);
    const item = queries.find((query) => /INSERT INTO order_items/i.test(query.text))!;
    expect(item.text).toMatch(/ON CONFLICT \(org_id, order_id, line_no\) DO NOTHING/);
    expect(item.params.slice(2)).toEqual(["prod-1", 3, 9.99]);
    for (const query of queries.filter((entry) => /FROM (customers|products)/i.test(entry.text))) expect(query.params[0]).toBe("org-1");
  });

  it("uses distinct deterministic ids for tenants and rows", () => {
    expect(orderImportOrderId("org-1", "imp-1", 7)).toBe(orderImportOrderId("org-1", "imp-1", 7));
    expect(orderImportOrderId("org-1", "imp-1", 7)).not.toBe(orderImportOrderId("org-1", "imp-1", 8));
    expect(orderImportOrderId("org-1", "imp-1", 7)).not.toBe(orderImportOrderId("org-2", "imp-1", 7));
  });

  it("rejects unknown tenant-local customers or products without inserting", async () => {
    const customer = fakeDb({ customer: false });
    await expect(new PostgresOrderWriter().writeOnce(customer.db, TENANT, ROW, "k", "imp-1")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(customer.queries.some((query) => /INSERT INTO/i.test(query.text))).toBe(false);
    const product = fakeDb({ product: false });
    await expect(new PostgresOrderWriter().writeOnce(product.db, TENANT, ROW, "k", "imp-1")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(product.queries.some((query) => /INSERT INTO/i.test(query.text))).toBe(false);
  });
});

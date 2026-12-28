// Step 06 — create_order: strict validation + atomic all-or-nothing transaction + tenant scoping.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { createOrder, OrderValidationError } from "../src/sales/sales.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

let connector: pg.Client;
let owner: pg.Client;
let bypass: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); owner = await connect(ownerUrl()); bypass = await connect(bypassUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); await owner?.end().catch(() => {}); await bypass?.end().catch(() => {}); });

async function countOrders(org: string): Promise<number> {
  const r = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [org]);
  return r.rows[0].n as number;
}

describe("create_order happy path + unit_price snapshot", () => {
  it("inserts order + order_items atomically; copies CURRENT product price into unit_price", async () => {
    const before = await countOrders(ORG_A);
    const result = await forTenant({ orgId: ORG_A, db: connector }, (db) =>
      createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "prod-1", quantity: 2 }, { productId: "prod-2", quantity: 3 }] }),
    );
    expect(result.org_id).toBe(ORG_A);
    expect(result.line_count).toBe(2);
    expect(result.total_quantity).toBe(5);
    // org-demo prod-1=39.99, prod-2=89.50; total = 2*39.99 + 3*89.50
    expect(result.order_total).toBeCloseTo(2 * 39.99 + 3 * 89.5, 2);
    // unit_price snapshot equals current list price at time of order
    expect(result.items[0].unit_price).toBeCloseTo(39.99, 2);
    expect(result.items[1].unit_price).toBeCloseTo(89.5, 2);
    expect(await countOrders(ORG_A)).toBe(before + 1);

    // persisted rows are tenant-scoped; line_no 1..n; org_id = caller
    const lines = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT line_no, product_id, quantity, unit_price::float8 AS unit_price FROM order_items WHERE org_id=$1 AND order_id=$2 ORDER BY line_no`, [ORG_A, result.order_id]);
      return r.rows;
    });
    expect(lines.map((l) => l.line_no)).toEqual([1, 2]);
    expect(lines.every((l) => Number.isFinite(l.unit_price))).toBe(true);

    // snapshot stays even if list price later changes
    await owner.query(`SELECT set_config('app.tenant_id',$1,false)`, [ORG_A]);
    await owner.query(`BEGIN`);
    await owner.query(`SELECT set_config('app.tenant_id',$1,true)`, [ORG_A]);
    await owner.query(`UPDATE products SET unit_price=999 WHERE org_id=$1 AND product_id='prod-1'`, [ORG_A]);
    await owner.query(`COMMIT`);
    const snap = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT unit_price::float8 AS p FROM order_items WHERE org_id=$1 AND order_id=$2 AND product_id='prod-1'`, [ORG_A, result.order_id]);
      return r.rows[0].p as number;
    });
    expect(snap).toBeCloseTo(39.99, 2); // historical snapshot preserved
    // restore price
    await owner.query(`BEGIN`); await owner.query(`SELECT set_config('app.tenant_id',$1,true)`, [ORG_A]);
    await owner.query(`UPDATE products SET unit_price=39.99 WHERE org_id=$1 AND product_id='prod-1'`, [ORG_A]); await owner.query(`COMMIT`);

    // cleanup created order
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      await db.query(`DELETE FROM order_items WHERE org_id=$1 AND order_id=$2`, [ORG_A, result.order_id]);
      await db.query(`DELETE FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, result.order_id]);
    });
  });
});

describe("create_order validation -> recoverable error + NOTHING written (atomic)", () => {
  it("unknown customer -> 'customer not found'; no order persisted", async () => {
    const before = await countOrders(ORG_A);
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "nope", items: [{ productId: "prod-1", quantity: 1 }] })),
    ).rejects.toMatchObject({ name: "OrderValidationError", field: "customer_id", message: "customer not found" });
    expect(await countOrders(ORG_A)).toBe(before);
  });

  it("unknown product -> 'product not found'; nothing persisted", async () => {
    const before = await countOrders(ORG_A);
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "nope", quantity: 1 }] })),
    ).rejects.toMatchObject({ field: "product_id", message: "product not found" });
    expect(await countOrders(ORG_A)).toBe(before);
  });

  it("non-positive / non-integer quantity -> error; nothing persisted", async () => {
    const before = await countOrders(ORG_A);
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      await expect(
        forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "prod-1", quantity }] })),
      ).rejects.toMatchObject({ field: "quantity" });
    }
    expect(await countOrders(ORG_A)).toBe(before);
  });

  it("empty items -> error; nothing persisted", async () => {
    const before = await countOrders(ORG_A);
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "cust-1", items: [] })),
    ).rejects.toMatchObject({ field: "items" });
    expect(await countOrders(ORG_A)).toBe(before);
  });

  it("ATOMIC rollback: a failure on a later line rolls back the order AND earlier lines", async () => {
    const before = await countOrders(ORG_A);
    // first line valid, second line invalid product -> whole transaction rolls back
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) =>
        createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "prod-1", quantity: 1 }, { productId: "ghost", quantity: 1 }] }),
      ),
    ).rejects.toMatchObject({ field: "product_id" });
    expect(await countOrders(ORG_A)).toBe(before); // no partial order, no orphan line
    const orphan = await bypass.query(`SELECT count(*)::int AS n FROM order_items WHERE org_id=$1 AND order_id NOT IN (SELECT order_id FROM orders WHERE org_id=$1)`, [ORG_A]);
    expect(orphan.rows[0].n).toBe(0);
  });

  it("ATOMIC rollback on DB error mid-transaction: nothing persists", async () => {
    const before = await countOrders(ORG_A);
    // force a constraint violation by injecting an invalid line after our validations, inside the txn
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => {
        await createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "prod-1", quantity: 1 }] });
        // now force a DB error in the same transaction
        await db.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'x',1,'prod-1',-5,1)`, [ORG_A]);
      }),
    ).rejects.toThrow();
    expect(await countOrders(ORG_A)).toBe(before);
  });
});

describe("create_order tenant scoping", () => {
  it("cannot create order for another company's customer (not found); org_id is NOT a tool input", async () => {
    const beforeB = await countOrders(ORG_B);
    // B-only customer
    await bypass.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'b-only','B','b@e.com','X') ON CONFLICT DO NOTHING`, [ORG_B]);
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "b-only", items: [{ productId: "prod-1", quantity: 1 }] })),
    ).rejects.toMatchObject({ field: "customer_id" });
    expect(await countOrders(ORG_B)).toBe(beforeB); // nothing written for B
  });

  it("created order always has org_id = verified caller; cannot be created for another company", async () => {
    const result = await forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId: "cust-1", items: [{ productId: "prod-1", quantity: 1 }] }));
    expect(result.org_id).toBe(ORG_A);
    // cannot see it as ORG_B
    const asB = await forTenant({ orgId: ORG_B, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, result.order_id]);
      return r.rows[0].n as number;
    });
    expect(asB).toBe(0);
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`DELETE FROM order_items WHERE org_id=$1 AND order_id=$2`, [ORG_A, result.order_id]); await db.query(`DELETE FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, result.order_id]); });
  });
});

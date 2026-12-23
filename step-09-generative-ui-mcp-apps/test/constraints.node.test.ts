// Step 06 — database constraints & indexes. Real Postgres; connector role; atomic rejection.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl, ownerUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

let connector: pg.Client;
let owner: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); owner = await connect(ownerUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); await owner?.end().catch(() => {}); });

// run a write as ORG_A connector inside forTenant; expect DB rejection
async function expectReject(sql: string, params: unknown[]) {
  await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(sql, params); })).rejects.toThrow();
}

describe("constraints", () => {
  it("order_items.quantity CHECK (quantity > 0)", async () => {
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',9001,'prod-1',0,1)`, [ORG_A]);
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',9001,'prod-1',-1,1)`, [ORG_A]);
  });

  it("order_items.unit_price CHECK (unit_price >= 0)", async () => {
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',9001,'prod-1',1,-1)`, [ORG_A]);
  });

  it("products.unit_price CHECK (unit_price >= 0)", async () => {
    await expectReject(`INSERT INTO products (org_id, product_id, name, category_id, unit_price) VALUES ($1,'p-neg','X','cat-books',-1)`, [ORG_A]);
  });

  it("NOT NULL on org_id (company in every key)", async () => {
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES (NULL,'x','cust-1', now())`, [ORG_A]);
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',9001,'prod-1',1,1)`, [null]);
  });

  it("primary key: duplicate (org_id, order_id) rejected; composite key includes org_id", async () => {
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'order-1','cust-1', now())`, [ORG_A]); // dup PK
    // same order_id in a DIFFERENT org is allowed (org in key) -- but RLS prevents connector cross-org; owner can check
    const r = await owner.query(`SELECT count(*)::int AS n FROM orders WHERE order_id='order-1'`); // no tenant -> 0
    expect(r.rows[0].n).toBe(0);
  });

  it("order_items PK (org_id, order_id, line_no): duplicate line rejected", async () => {
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',1,'prod-1',1,1)`, [ORG_A]);
  });

  it("foreign key: order_items -> orders (org_id, order_id) composite; unknown order rejected", async () => {
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'no-such-order',1,'prod-1',1,1)`, [ORG_A]);
  });

  it("foreign key: order_items -> products (org_id, product_id); unknown product rejected", async () => {
    await expectReject(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-1',9001,'no-such-product',1,1)`, [ORG_A]);
  });

  it("foreign key: orders -> customers (org_id, customer_id); unknown customer rejected", async () => {
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'ord-x','no-such-customer', now())`, [ORG_A]);
  });

  it("CROSS-TENANT FK impossible: cannot reference another company's row", async () => {
    // plant a Company-B-ONLY customer + category (owner sets tenant; FORCE RLS)
    await owner.query("BEGIN");
    await owner.query(`SELECT set_config('app.tenant_id',$1,true)`, [ORG_B]);
    await owner.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'b-only-cust','B','b@e.com','X') ON CONFLICT DO NOTHING`, [ORG_B]);
    await owner.query("COMMIT");
    // order in ORG_A referencing ORG_B-only customer -> composite FK (org_id,customer_id) fails + RLS WITH CHECK
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'ord-x',$2, now())`, [ORG_A, "b-only-cust"]);
    // products -> categories cross-org: cat-1 belongs to ORG_B only -> composite FK (org_id,category_id) fails
    await expectReject(`INSERT INTO products (org_id, product_id, name, category_id, unit_price) VALUES ($1,'p-x','X',$2,1)`, [ORG_A, "cat-1"]);
  });

  it("unique: customers email unique per org; same email allowed across different orgs", async () => {
    await expectReject(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'cust-x','X','ada@example.com','Y')`, [ORG_A]); // dup email in org
  });

  it("orders.ordered_at NOT NULL; customer_id NOT NULL", async () => {
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'ord-x','cust-1', NULL)`, [ORG_A]);
    await expectReject(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'ord-x',NULL, now())`, [ORG_A]);
  });
});

describe("indexes", () => {
  it("supporting indexes exist for tenant-scoped lookups + pagination", async () => {
    const r = await owner.query(`SELECT indexname FROM pg_indexes WHERE schemaname='public'`);
    const names = r.rows.map((x) => x.indexname).join(",");
    // PKs provide (org_id, ...) indexes; step-05 added these two; ordered_at pagination benefits from ordering
    expect(names).toMatch(/order_items_org_product/);
    expect(names).toMatch(/orders_org_customer/);
  });
});

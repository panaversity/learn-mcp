// forTenant(ctx, fn): one transaction, transaction-local set_config('app.tenant_id',$1,true), commit/rollback.
// Tenant comes from verified token; fails closed; pooled connection cannot leak tenant across calls.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

let client: pg.Client;
beforeAll(async () => { client = await connect(connectorUrl()); });
afterAll(async () => { await client?.end().catch(() => {}); });

const ORG_A = "org-demo";
const ORG_B = "org-other";

describe("forTenant sets transaction-local tenant from verified orgId", () => {
  it("sets app.tenant_id to the given org inside the transaction", async () => {
    const seen = await forTenant({ orgId: ORG_A, db: client }, async (db) => {
      const r = await db.query(`SELECT current_setting('app.tenant_id', true) AS tenant`);
      return r.rows[0].tenant;
    });
    expect(seen).toBe(ORG_A);
  });

  it("tenant is transaction-LOCAL: not visible outside, and reset between calls (no leak on a pooled connection)", async () => {
    await forTenant({ orgId: ORG_A, db: client }, async () => {});
    // outside any transaction, on the SAME physical connection, no tenant remains.
    // NOTE: PostgreSQL current_setting(..., true) returns '' (not NULL) when unset; org_id can't be '' -> still fails closed.
    const outside = await client.query(`SELECT current_setting('app.tenant_id', true) AS tenant`);
    expect(outside.rows[0].tenant === null || outside.rows[0].tenant === "" || outside.rows[0].tenant === undefined).toBe(true);
    // next call for a different org sees its own tenant, not the previous one
    const second = await forTenant({ orgId: ORG_B, db: client }, async (db) => {
      const r = await db.query(`SELECT current_setting('app.tenant_id', true) AS tenant`);
      return r.rows[0].tenant;
    });
    expect(second).toBe(ORG_B);
  });

  it("fails closed: empty/missing orgId throws and no transaction runs", async () => {
    await expect(forTenant({ orgId: "", db: client }, async () => "x")).rejects.toThrow();
    await expect(forTenant({ orgId: undefined as unknown as string, db: client }, async () => "x")).rejects.toThrow();
  });

  it("orgId is passed as a PARAMETER, not string-interpolated (injection-safe)", async () => {
    // a malicious org value can't break out; it just matches no rows
    const evil = "org-demo'; DROP TABLE orders; --";
    const n = await forTenant({ orgId: evil, db: client }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [evil]);
      return r.rows[0].n;
    });
    expect(n).toBe(0);
    // orders table still exists
    const check = await forTenant({ orgId: ORG_A, db: client }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]);
      return r.rows[0].n;
    });
    expect(check).toBeGreaterThanOrEqual(0);
  });
});

describe("all-or-nothing transactions", () => {
  it("COMMIT persists on success", async () => {
    const id = `ord_tx_ok_${Date.now()}`;
    await forTenant({ orgId: ORG_A, db: client }, async (db) => {
      await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,'cust-1', now())`, [ORG_A, id]);
    });
    const found = await forTenant({ orgId: ORG_A, db: client }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, id]);
      return r.rows[0].n;
    });
    expect(found).toBe(1);
    // cleanup
    await forTenant({ orgId: ORG_A, db: client }, async (db) => { await db.query(`DELETE FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, id]); });
  });

  it("ROLLBACK on error: nothing is persisted", async () => {
    const id = `ord_tx_fail_${Date.now()}`;
    await expect(
      forTenant({ orgId: ORG_A, db: client }, async (db) => {
        await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,'cust-1', now())`, [ORG_A, id]);
        throw new Error("boom"); // force rollback
      }),
    ).rejects.toThrow("boom");
    const found = await forTenant({ orgId: ORG_A, db: client }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_A, id]);
      return r.rows[0].n;
    });
    expect(found).toBe(0);
  });
});

describe("forTenant opens+closes a connection via factory (production Hyperdrive path)", () => {
  it("ctx.connect factory: opens pg client, sets tenant, runs, commits, closes", async () => {
    const { connectHyperdrive, connectPg } = await import("../src/sales/db.js");
    const connStr = connectorUrl();
    let opened = 0; let closed = 0;
    const seen = await forTenant(
      { orgId: ORG_A, connect: async () => { opened++; const c = await connectPg(connStr); const origEnd = c.end.bind(c); c.end = async () => { closed++; return origEnd(); }; return c; } },
      async (db) => { const r = await db.query(`SELECT current_setting('app.tenant_id', true) AS tenant`); return r.rows[0].tenant; },
    );
    expect(seen).toBe(ORG_A);
    expect(opened).toBe(1);
    expect(closed).toBe(1);
  });

  it("connectHyperdrive reads connectionString; hyperdriveTenant builds ctx", async () => {
    const { hyperdriveTenant, connectHyperdrive } = await import("../src/sales/db.js");
    const ctx = hyperdriveTenant({ connectionString: connectorUrl() }, ORG_A);
    expect(ctx.orgId).toBe(ORG_A);
    expect(typeof ctx.connect).toBe("function");
    const n = await forTenant(ctx, async (db) => { const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]); return r.rows[0].n; });
    expect(n).toBeGreaterThanOrEqual(0);
    const c = await connectHyperdrive({ connectionString: connectorUrl() }); await c.end();
  });
});

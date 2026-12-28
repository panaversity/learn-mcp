// Step 06 — ROW-LEVEL SECURITY data matrix (book lesson 19.12) + least-privilege roles + lesson-19.10 gaps.
// Acts as Company A (org-demo) as the CONNECTOR role against EVERY business table; must find nothing of Company B (org-other).
// Cross-tenant reads/writes are denied by the DATABASE, not just application code. RLS is FORCED on every business table.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "./pg-client.js";

const ORG_A = "org-demo";
const ORG_B = "org-other";
const BUSINESS_TABLES = ["categories", "products", "customers", "orders", "order_items"] as const;

let connector: pg.Client;
let owner: pg.Client;
let bypass: pg.Client;

beforeAll(async () => {
  connector = await connect(connectorUrl());
  owner = await connect(ownerUrl());
  bypass = await connect(bypassUrl());
});
afterAll(async () => {
  await connector?.end().catch(() => {});
  await owner?.end().catch(() => {});
  await bypass?.end().catch(() => {});
});

// ------------------------------------------------------------------ roles ----
describe("least-privilege database roles", () => {
  it("connector role has NOBYPASSRLS (rolbypassrls=false) and is not superuser", async () => {
    const r = await owner.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='stockroom_connector'`);
    expect(r.rows[0].rolbypassrls).toBe(false);
    expect(r.rows[0].rolsuper).toBe(false);
  });

  it("owner role has NOBYPASSRLS (FORCE still applies) and is not superuser", async () => {
    const r = await owner.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='stockroom_owner'`);
    expect(r.rows[0].rolbypassrls).toBe(false);
    expect(r.rows[0].rolsuper).toBe(false);
  });

  it("owner + connector have no TRUNCATE right on any business table", async () => {
    for (const table of BUSINESS_TABLES) {
      const r = await owner.query(`SELECT has_table_privilege('stockroom_owner',$1,'TRUNCATE') o, has_table_privilege('stockroom_connector',$1,'TRUNCATE') c`, [`public.${table}`]);
      expect(r.rows[0].o, `owner TRUNCATE ${table}`).toBe(false);
      expect(r.rows[0].c, `connector TRUNCATE ${table}`).toBe(false);
    }
  });

  it("connector can read+write business rows but canNOT change schema", async () => {
    // can write own-tenant row then delete it (inside forTenant)
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'ord_probe','cust-1', now())`, [ORG_A]);
      await db.query(`DELETE FROM orders WHERE org_id=$1 AND order_id='ord_probe'`, [ORG_A]);
    });
    // cannot create a table (no schema CREATE)
    await expect(
      connector.query(`CREATE TABLE connector_evil (id int)`),
    ).rejects.toThrow();
    // cannot drop a business table
    await expect(connector.query(`DROP TABLE orders`)).rejects.toThrow();
    // cannot TRUNCATE
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`TRUNCATE orders`); }),
    ).rejects.toThrow();
  });
});

// ------------------------------------------------------------- forced RLS ----
describe("FORCE row-level security on every business table", () => {
  it("relrowsecurity + relforcerowsecurity are both true on every business table", async () => {
    const tables = [...BUSINESS_TABLES, "flat_sales"];
    for (const table of tables) {
      const r = await owner.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname=$1`, [table]);
      expect(r.rows[0].relrowsecurity, `${table} RLS`).toBe(true);
      expect(r.rows[0].relforcerowsecurity, `${table} FORCE`).toBe(true);
    }
  });

  it("one policy FOR ALL roles with identical USING + WITH CHECK on org_id = current_setting('app.tenant_id', true)", async () => {
    const r = await owner.query(
      `SELECT polcmd, polpermissive, pg_get_expr(polqual, polrelid) qual, pg_get_expr(polwithcheck, polrelid) withcheck
         FROM pg_policy WHERE polrelid::regclass::text IN ('orders','order_items','customers','products','categories','staging.flat_sales','flat_sales')`,
    );
    expect(r.rows.length).toBeGreaterThanOrEqual(6);
    for (const p of r.rows) {
      expect(p.polcmd).toBe("*"); // FOR ALL
      expect(p.polpermissive).toBe(true);
      expect(p.qual).toContain("app.tenant_id");
      expect(p.qual).toContain("org_id");
      expect(p.withcheck).toContain("app.tenant_id");
      expect(p.withcheck).toContain("org_id");
    }
  });

  it("FAILS CLOSED: no app.tenant_id set -> zero rows on every business table (connector AND owner)", async () => {
    for (const table of BUSINESS_TABLES) {
      const connectorCount = await connector.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(connectorCount.rows[0].n, `connector ${table} no-tenant`).toBe(0);
      // owner is FORCED; it cannot see rows without a company either
      const ownerCount = await owner.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(ownerCount.rows[0].n, `owner ${table} no-tenant`).toBe(0);
    }
  });
});

// ------------------------------------------------------ data matrix (A vs B) ----
describe("data matrix: act as Company A against every table + tool; find nothing of Company B", () => {
  it("READ: Company A cannot read Company B rows in any business table", async () => {
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      for (const table of BUSINESS_TABLES) {
        const r = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [ORG_B]);
        expect(r.rows[0].n, `read ${table} as B`).toBe(0);
        // even without our explicit org filter, RLS hides Company B
        const raw = await db.query(`SELECT count(*)::int AS n FROM ${table}`);
        const mine = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [ORG_A]);
        expect(raw.rows[0].n, `raw count ${table} == own-org count`).toBe(mine.rows[0].n);
        // never see Company B's sentinel values
        const leaked = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [ORG_B]);
        expect(leaked.rows[0].n).toBe(0);
      }
    });
  });

  it("READ staging.flat_sales: Company A cannot read Company B staging rows", async () => {
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id=$1`, [ORG_B]);
      expect(r.rows[0].n).toBe(0);
    });
  });

  it("Company B really has rows (matrix is meaningful, not vacuously empty)", async () => {
    const r = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_B]);
    expect(r.rows[0].n).toBeGreaterThan(0);
  });

  it("WRITE: cannot INSERT a row for Company B (WITH CHECK), nothing persists", async () => {
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => {
        await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'x','cust-1', now())`, [ORG_B]);
      }),
    ).rejects.toThrow();
    // verify nothing was written for B
    const r = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id='x'`, [ORG_B]);
    expect(r.rows[0].n).toBe(0);
  });

  it("WRITE: cannot INSERT order_item referencing Company B's product/order (org in key/FK + WITH CHECK)", async () => {
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => {
        // reference org-B order/product under org-A tenant
        await db.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-other',1,'prod-1',1,1)`, [ORG_A]);
      }),
    ).rejects.toThrow();
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => {
        await db.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'o',1,'prod-1',1,1)`, [ORG_B]);
      }),
    ).rejects.toThrow();
  });

  it("WRITE: cannot UPDATE Company B rows; cannot move own row to Company B", async () => {
    // cannot update B's row (not even visible)
    const res = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`UPDATE customers SET name='hacked' WHERE org_id=$1 AND customer_id='cust-1'`, [ORG_B]);
      return r.rowCount ?? 0;
    });
    expect(res).toBe(0);
    // cannot move own row into B (WITH CHECK)
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => {
        await db.query(`UPDATE customers SET org_id=$1 WHERE org_id=$2 AND customer_id='cust-1'`, [ORG_B, ORG_A]);
      }),
    ).rejects.toThrow();
  });

  it("WRITE: cannot DELETE Company B rows", async () => {
    const res = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`DELETE FROM orders WHERE org_id=$1`, [ORG_B]);
      return r.rowCount ?? 0;
    });
    expect(res).toBe(0);
    const still = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_B]);
    expect(still.rows[0].n).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------- lesson 19.10 gaps ----
describe("closing the gaps row-level security does not cover", () => {
  it("identical 'not found': missing row vs other-company row return the same", async () => {
    const { createOrder, OrderValidationError } = await import("../src/sales/sales.js");
    // plant a Company-B-only customer; Company A must not be able to tell it exists
    await bypass.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'b-only-cust','B','b@example.com','X') ON CONFLICT DO NOTHING`, [ORG_B]);
    async function attempt(customerId: string) {
      try {
        await forTenant({ orgId: ORG_A, db: connector }, (db) => createOrder(db, ORG_A, { customerId, items: [{ productId: "prod-1", quantity: 1 }] }));
        return null;
      } catch (e) { return e instanceof OrderValidationError ? `${e.field}:${e.message}` : "other"; }
    }
    const missing = await attempt("no-such-customer");        // no row anywhere
    const otherTenant = await attempt("b-only-cust");         // row exists, but in Company B
    expect(missing).toBe("customer_id:customer not found");
    expect(otherTenant).toBe(missing);                        // identical; can't tell which case it is
  });

  it("only the narrow audited Stripe lookup SECURITY DEFINER functions are reachable by connector", async () => {
    // Step 21 keeps the two narrow billing lookups (session/subscription -> org_id only) as audited
    // SECURITY DEFINER functions granted to the connector. No other SECURITY DEFINER function may exist.
    const r = await owner.query(
      `SELECT n.nspname AS schema, p.proname AS name
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog','information_schema')
        ORDER BY 1,2`,
    );
    expect(r.rows).toEqual([
      { schema: "public", name: "stripe_checkout_org" },
      { schema: "public", name: "stripe_subscription_org" },
    ]);
  });

  it("no connector-readable views unless security_invoker; no materialized views", async () => {
    const views = await owner.query(`SELECT count(*)::int AS n FROM pg_views WHERE schemaname NOT IN ('pg_catalog','information_schema')`);
    expect(views.rows[0].n).toBe(0); // we create no views at all
    const matviews = await owner.query(`SELECT count(*)::int AS n FROM pg_matviews WHERE schemaname NOT IN ('pg_catalog','information_schema')`);
    expect(matviews.rows[0].n).toBe(0);
  });

  it("org_id is in every key/FK (company in every key); cross-tenant FK impossible", async () => {
    const r = await owner.query(`
      SELECT count(*)::int AS n FROM pg_constraint c
      WHERE contype='f' AND conrelid::regclass::text IN ('orders','order_items','products')
        AND NOT EXISTS (
          SELECT 1 FROM unnest(conkey) k JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k WHERE a.attname='org_id'
        )`);
    expect(r.rows[0].n).toBe(0);
  });
});

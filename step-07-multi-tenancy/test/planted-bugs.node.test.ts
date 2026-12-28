// Step 06 — PLANTED BUGS. Prove the data matrix + query check actually CATCH bugs, then remove them.
//   Bug A: a policy whose WITH CHECK is true            -> matrix (cross-tenant write test) catches it
//   Bug B: a query outside forTenant (no tenant set)    -> matrix catches it (fail-closed hides even own rows / no tenant)
//   Bug C: a tool query with no org_id in its WHERE     -> matrix canNOT catch it (RLS still hides other tenant);
//                                                          a check of the queries themselves catches it
// Bugs are created inside rolled-back transactions or restored in `finally`; nothing is left in the DB.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { assertAllOrgScoped, assertOrgScopedSql, referencesBusinessTable, QueryScopeError } from "../src/sales/query-check.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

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

// a tiny "matrix" predicate reused below: can Company A insert into Company B / see B's rows?
async function canWriteCrossTenant(): Promise<boolean> {
  const probe = `ord_probe_bugA_${Math.random().toString(36).slice(2)}`;
  try {
    await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,'cust-1', now())`, [ORG_B, probe]);
    });
  } catch {
    return false; // WITH CHECK rejected
  }
  // it inserted for B -> leak; clean up
  await owner.query(`SELECT set_config('app.tenant_id',$1,false)`, [ORG_B]);
  // cleanup as bypass to be safe
  await bypass.query(`DELETE FROM orders WHERE org_id=$1 AND order_id=$2`, [ORG_B, probe]);
  return true;
}

// ---------------------------------------------------------------- BUG A ----
describe("Planted bug A: policy WITH CHECK (true) -> matrix catches cross-tenant write", () => {
  it("correct policy blocks; planted WITH CHECK(true) would allow; then restore", async () => {
    // baseline: correct policy blocks cross-tenant write
    expect(await canWriteCrossTenant()).toBe(false);

    const POLICY = `public_orders_tenant_isolation`;
    const correctWithCheck = `org_id = current_setting('app.tenant_id', true)`;
    try {
      // plant bug A (committed so a separate connector session sees it)
      await owner.query(`DROP POLICY IF EXISTS ${POLICY} ON public.orders`);
      await owner.query(
        `CREATE POLICY ${POLICY} ON public.orders FOR ALL USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (true)`,
      );
      // matrix-style check now FAILS: Company A can write into Company B
      expect(await canWriteCrossTenant()).toBe(true);
    } finally {
      // remove the bug; restore correct policy
      await owner.query(`DROP POLICY IF EXISTS ${POLICY} ON public.orders`);
      await owner.query(`CREATE POLICY ${POLICY} ON public.orders FOR ALL USING (${correctWithCheck}) WITH CHECK (${correctWithCheck})`);
    }
    // after restore, blocked again
    expect(await canWriteCrossTenant()).toBe(false);
  });
});

// ---------------------------------------------------------------- BUG B ----
describe("Planted bug B: query outside forTenant -> matrix catches it", () => {
  it("a business query run OUTSIDE forTenant sees no rows at all (no tenant set; fail closed)", async () => {
    // inside forTenant: own rows visible
    const insideCount = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]);
      return r.rows[0].n as number;
    });
    expect(insideCount).toBeGreaterThan(0);
    // same query OUTSIDE forTenant (no transaction / no set_config): sees NOTHING -> matrix assertion fails
    const outside = await connector.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]);
    expect(outside.rows[0].n).toBe(0);
    // and a matrix checking "own data present AND other tenant absent" would report the missing own data
  });
});

// ---------------------------------------------------------------- BUG C ----
describe("Planted bug C: business query with no org_id in WHERE", () => {
  it("the data matrix canNOT catch it (RLS still hides the other company)", async () => {
    // a planted query with no org_id filter, run inside forTenant as Company A:
    const leakedB = await forTenant({ orgId: ORG_A, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE customer_id=$1`, ["cust-1"]); // NO org_id
      // also total orders visible to Company A with no org filter:
      const all = await db.query(`SELECT count(*)::int AS n FROM orders`);
      return { leakedB: r.rows[0].n as number, visibleTotal: all.rows[0].n as number };
    });
    // Company B's order for cust-1 is hidden by RLS; matrix still passes -> cannot catch C
    const bCount = await forTenant({ orgId: ORG_B, db: connector }, async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_B]);
      return r.rows[0].n as number;
    });
    expect(bCount).toBeGreaterThan(0);
    expect(leakedB.visibleTotal).toBeGreaterThan(0); // saw own rows
    // cannot directly prove no leak of B here; that's the point of the separate query check
  });

  it("a check of the queries themselves DOES catch it", async () => {
    const planted = `SELECT * FROM orders WHERE customer_id=$1`; // no org_id
    expect(referencesBusinessTable(planted)).toBe(true);
    expect(() => assertOrgScopedSql(planted)).toThrow(QueryScopeError);
    expect(() => assertAllOrgScoped([planted])).toThrow(/org_id/);
  });

  it("C on a BYPASSRLS role would leak (proves the check matters); org filter is what protects", async () => {
    // as a BYPASSRLS test role, a query without org_id WOULD return other tenants' rows...
    const leaked = await bypass.query(`SELECT count(*)::int AS n FROM orders`);
    const onlyA = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]);
    expect(leaked.rows[0].n).toBeGreaterThan(onlyA.rows[0].n); // no-org query would over-return
    // ...which is exactly what the org_id query check forbids, and RLS prevents for the connector role.
  });
});

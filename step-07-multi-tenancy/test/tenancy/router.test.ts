import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { databaseUrlFor, placementOf, TenantDatabaseUnavailable } from "../../src/db/router";
import { callTool, postMcp, readBody } from "../helpers/mcp";
import { ownerCounts, removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

/**
 * The tenant router (prompt 4): shared-tier companies use the shared database,
 * a dedicated company its own, and no tool knows which. Catalog rows are
 * written here as the owner role, as `npm run tenant:set-tier` would.
 */
const ownerUrl = env.TEST_OWNER_DATABASE_URL;
const enterpriseOwnerUrl = env.TEST_ENTERPRISE_OWNER_DATABASE_URL;

async function setTier(orgId: string, binding: string | null): Promise<void> {
  await withDb(ownerUrl, async (db) => {
    if (binding === null) await db.query("delete from tenants where org_id = $1", [orgId]);
    else {
      await db.query(
        `insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2)
         on conflict (org_id) do update set tier = 'dedicated', database_binding = excluded.database_binding`,
        [orgId, binding],
      );
    }
  });
}

describe("databaseUrlFor", () => {
  it("returns the shared database for the HYPERDRIVE binding", () => {
    expect(databaseUrlFor(env, { databaseBinding: "HYPERDRIVE" })).toBe(env.HYPERDRIVE.connectionString);
  });

  it("refuses a binding that doesn't exist or isn't a Hyperdrive name, instead of falling back", () => {
    for (const name of ["HYPERDRIVE_NOPE", "DB", "BETTER_AUTH_SECRET", "hyperdrive", ""]) {
      expect(() => databaseUrlFor(env, { databaseBinding: name }), name).toThrow(TenantDatabaseUnavailable);
    }
  });
});

describe.skipIf(!ownerUrl)("tenants catalog and placement", () => {
  let shared: SignedIn;
  let misplaced: SignedIn;

  beforeAll(async () => {
    [shared, misplaced] = await Promise.all([signIn("Router Shared"), signIn("Router Misplaced")]);
    // A catalog row naming a binding this deployment doesn't have.
    await setTier(misplaced.orgId, "HYPERDRIVE_MISSING");
  }, 60_000);

  afterAll(async () => {
    if (misplaced) await setTier(misplaced.orgId, null);
  });

  it("a company with no catalog row is on the shared tier", async () => {
    expect(await placementOf(env, shared.orgId)).toEqual({ tier: "shared", databaseBinding: "HYPERDRIVE" });
  });

  it("the Worker's role sees only its own company's catalog row, and can't change any", async () => {
    await withDb(env.HYPERDRIVE.connectionString, async (db) => {
      await db.query("begin");
      try {
        await db.query("select set_config('app.tenant_id', $1, true)", [shared.orgId]);
        expect((await db.query("select org_id from tenants")).rows).toEqual([]); // misplaced's row is hidden
        await expect(db.query("insert into tenants (org_id, tier) values ($1, 'shared')", [shared.orgId])).rejects.toMatchObject({ code: "42501" });
      } finally {
        await db.query("rollback");
      }
      await db.query("begin");
      try {
        await db.query("select set_config('app.tenant_id', $1, true)", [misplaced.orgId]);
        expect((await db.query("select org_id, database_binding from tenants")).rows).toEqual([{ org_id: misplaced.orgId, database_binding: "HYPERDRIVE_MISSING" }]);
        await expect(db.query("update tenants set database_binding = 'HYPERDRIVE' where org_id = $1", [misplaced.orgId])).rejects.toMatchObject({ code: "42501" });
      } finally {
        await db.query("rollback");
      }
    });
  });

  it("a company whose database isn't configured is refused (503), never sent to the shared database", async () => {
    const res = await postMcp(misplaced.token, "tools/call", { name: "list_orders", arguments: {} }, "list_orders");
    expect(res.status).toBe(503);
    expect(JSON.stringify(await readBody(res))).toContain("isn't set up on this server");
    // Everyone else is unaffected.
    expect((await callTool(shared.token, "get_current_user")).result?.isError).toBeFalsy();
  });
});

describe.skipIf(!ownerUrl || !enterpriseOwnerUrl)("shared and dedicated tenants through the same tools", () => {
  let shared: SignedIn;
  let dedicated: SignedIn;

  beforeAll(async () => {
    [shared, dedicated] = await Promise.all([signIn("Tier Shared Co"), signIn("Tier Dedicated Co")]);
    await setTier(dedicated.orgId, "HYPERDRIVE_ENTERPRISE");
    // Each company's data only in its own tier's database.
    await Promise.all([seedCompany(ownerUrl, shared.orgId), seedCompany(enterpriseOwnerUrl, dedicated.orgId)]);
  }, 90_000);

  afterAll(async () => {
    await Promise.all([
      shared && removeCompany(ownerUrl, shared.orgId),
      dedicated && removeCompany(enterpriseOwnerUrl, dedicated.orgId),
      dedicated && setTier(dedicated.orgId, null),
    ]);
  }, 90_000);

  it("the catalog sends the dedicated company to its own database", async () => {
    expect(await placementOf(env, dedicated.orgId)).toEqual({ tier: "dedicated", databaseBinding: "HYPERDRIVE_ENTERPRISE" });
  });

  it("both companies get their own orders from the same tool", async () => {
    for (const company of [shared, dedicated]) {
      const page = await callTool(company.token, "list_orders", { limit: 3 });
      expect(page.result?.isError, company.orgId).toBeFalsy();
      expect((page.result?.structuredContent?.orders as unknown[]).length).toBe(3);
    }
  });

  it("a dedicated company's write lands in its own database, and nothing of it in the shared one", async () => {
    const before = await ownerCounts(enterpriseOwnerUrl, dedicated.orgId);
    const created = await callTool(dedicated.token, "create_order", {
      customer: "Harbor Street Mart",
      items: [{ product: "Barcode Scanner", quantity: 1 }],
    });
    expect(created.result?.isError).toBeFalsy();
    expect((await ownerCounts(enterpriseOwnerUrl, dedicated.orgId)).orders).toBe(before.orders + 1);
    expect(await ownerCounts(ownerUrl, dedicated.orgId)).toEqual({ categories: 0, products: 0, customers: 0, orders: 0, order_items: 0 });
  });

  it("the shared company's rows never reach the dedicated database", async () => {
    expect(await ownerCounts(enterpriseOwnerUrl, shared.orgId)).toEqual({ categories: 0, products: 0, customers: 0, orders: 0, order_items: 0 });
  });
});

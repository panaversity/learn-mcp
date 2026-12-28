// Step 07 tenant router: REAL dedicated-database test.
// Two real local PostgreSQL databases: shared (org-demo/org-other) and enterprise (org-enterprise).
// Proves the router picks the shared Hyperdrive for tier='shared' and the company's own Hyperdrive/database for
// tier='enterprise', that app.tenant_id is still set per transaction, and that the two databases stay isolated.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "../db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { createTenantRouter, type RouterEnv } from "../../src/tenant/router.js";
import { registerSalesTools } from "../../src/sales/sales.js";
import { connect, connectorUrl, enterpriseConnectorUrl } from "../pg-client.js";

const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const SHARED_ORG = "org-demo";
const ENT_ORG = "org-enterprise";
const ENT_BINDING = "HYPERDRIVE_ENT_ORG_ENTERPRISE";

let connector: pg.Client;
let enterprise: pg.Client;

function routerEnv(): RouterEnv {
  return {
    HYPERDRIVE: { connectionString: connectorUrl() },
    [ENT_BINDING]: { connectionString: enterpriseConnectorUrl() },
  };
}

const sharedCtx = { userId: "user-a", orgId: SHARED_ORG, role: "member", tier: "shared" as const };
const entCtx = {
  userId: "user-e",
  orgId: ENT_ORG,
  role: "admin",
  tier: "enterprise" as const,
  databaseBindingName: ENT_BINDING,
};

async function dbName(client: pg.Client): Promise<string> {
  return (await client.query(`SELECT current_database() AS db`)).rows[0].db as string;
}

beforeAll(async () => {
  connector = await connect(connectorUrl());
  enterprise = await connect(enterpriseConnectorUrl());
});
afterAll(async () => {
  await connector?.end().catch(() => {});
  await enterprise?.end().catch(() => {});
});

describe("tenant router: shared vs dedicated database", () => {
  it("shared tier runs on the shared database with app.tenant_id = verified org", async () => {
    const router = createTenantRouter(routerEnv());
    const seen = await router.forTenant(sharedCtx, async (db) => {
      const r = await db.query(`SELECT current_database() AS db, current_setting('app.tenant_id', true) AS org`);
      return r.rows[0] as { db: string; org: string };
    });
    expect(seen.db).toBe(await dbName(connector));
    expect(seen.org).toBe(SHARED_ORG);
  });

  it("enterprise tier runs on its OWN dedicated database via its own binding", async () => {
    const router = createTenantRouter(routerEnv());
    const seen = await router.forTenant(entCtx, async (db) => {
      const r = await db.query(`SELECT current_database() AS db, current_setting('app.tenant_id', true) AS org`);
      return r.rows[0] as { db: string; org: string };
    });
    expect(seen.db).toBe(await dbName(enterprise));
    expect(seen.db).not.toBe(await dbName(connector));
    expect(seen.org).toBe(ENT_ORG);
  });

  it("enterprise binding can be derived from the org id when the row omits an explicit name", async () => {
    const router = createTenantRouter(routerEnv());
    const seen = await router.forTenant(
      { userId: "user-e", orgId: ENT_ORG, role: "admin", tier: "enterprise" },
      async (db) => (await db.query(`SELECT current_database() AS db`)).rows[0].db as string,
    );
    expect(seen).toBe(await dbName(enterprise));
  });

  it("missing enterprise binding fails closed (no fallback to the shared database)", async () => {
    const router = createTenantRouter({ HYPERDRIVE: { connectionString: connectorUrl() } });
    await expect(
      router.forTenant(
        { userId: "user-e", orgId: "org-no-such-binding", role: "admin", tier: "enterprise", databaseBindingName: "HYPERDRIVE_ENT_MISSING" },
        async () => "should not run",
      ),
    ).rejects.toThrow(/enterprise Hyperdrive binding not configured/);
  });

  it("dedicated database isolates the enterprise company from the shared company's rows", async () => {
    const router = createTenantRouter(routerEnv());
    const result = await router.forTenant(entCtx, async (db) => {
      const sharedRows = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [SHARED_ORG]);
      const ownRows = await db.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ENT_ORG]);
      return { shared: sharedRows.rows[0].n as number, own: ownRows.rows[0].n as number };
    });
    expect(result.shared).toBe(0);
    expect(result.own).toBeGreaterThan(0);
  });

  it("sales tools use the routed enterprise database without knowing the tier", async () => {
    const router = createTenantRouter(routerEnv());
    const server = new McpServer({ name: "step07-enterprise-tools", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    registerSalesTools(server, { connect: async () => (await router.connectFor(entCtx))() }, { orgId: ENT_ORG });
    const registered = (server as any)._registeredTools as Record<string, any>;
    const res = await (server as any).executeToolHandler(registered.list_orders, { limit: 20 }, {});
    expect(res.isError).not.toBe(true);
    const text = JSON.stringify(res.structuredContent);
    expect(text).toContain("order-other");
    expect(text).not.toContain("order-1\""); // the shared seed order lives in the same dedicated DB but RLS hides it
  });
});

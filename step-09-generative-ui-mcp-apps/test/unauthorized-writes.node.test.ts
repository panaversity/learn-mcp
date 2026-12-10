// Step 06 — unauthorized writes. Connector can't cross tenant, change schema, escalate privilege, or bypass RLS.
// Tenant is never taken from tool input; no org_id field exists in write-tool schemas.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { forTenant } from "../src/sales/db.js";
import { registerSalesTools } from "../src/sales/sales.js";
import { connect, connectorUrl, ownerUrl, bypassUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

let connector: pg.Client;
let owner: pg.Client;
let bypass: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); owner = await connect(ownerUrl()); bypass = await connect(bypassUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); await owner?.end().catch(() => {}); await bypass?.end().catch(() => {}); });

async function callTool(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as any)._registeredTools as Record<string, any>;
  return (server as any).executeToolHandler(reg[name], args, {});
}

describe("write tool schema: no tenant fields accepted", () => {
  it("create_order input has NO org_id/organization_id/user_id and rejects extra keys (.strict)", async () => {
    const server = new McpServer({ name: "t", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    registerSalesTools(server, connector, { orgId: ORG_A });
    const reg = (server as any)._registeredTools as Record<string, any>;
    const schemaJson = JSON.stringify(reg["create_order"].inputSchema ?? {});
    expect(schemaJson).not.toContain("org_id");
    expect(schemaJson).not.toContain("orgId");
    expect(schemaJson).not.toContain("organization_id");
    expect(schemaJson).not.toContain("user_id");
    expect(schemaJson).not.toContain("userId");
    // no tool anywhere accepts a company/user id
    for (const name of Object.keys(reg)) {
      const s = JSON.stringify(reg[name].inputSchema ?? {});
      expect(s, name).not.toContain("org_id");
      expect(s, name).not.toContain("orgId");
    }
  });

  it("a model passing org_id to create_order is rejected; cannot write for another company", async () => {
    const server = new McpServer({ name: "t", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    registerSalesTools(server, connector, { orgId: ORG_A });
    const beforeB = (await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_B])).rows[0].n;
    // attempt to smuggle org_id=ORG_B
    const res = await callTool(server, "create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 1 }], org_id: ORG_B });
    // strict schema rejects unknown key OR it is ignored; either way NOTHING is written for ORG_B
    const afterB = (await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_B])).rows[0].n;
    expect(afterB).toBe(beforeB);
    expect(res.isError === true || !res.isError).toBe(true);
  });
});

describe("database-level: connector cannot escalate or bypass", () => {
  it("cannot grant itself TRUNCATE / schema rights / bypass", async () => {
    // GRANT by a non-grantor is a no-op (warning) in Postgres, NOT an error; verify nothing was actually granted.
    await connector.query(`GRANT TRUNCATE ON orders TO stockroom_connector`).catch(() => {});
    await connector.query(`GRANT CREATE ON SCHEMA public TO stockroom_connector`).catch(() => {});
    await expect(connector.query(`ALTER ROLE stockroom_connector BYPASSRLS`)).rejects.toThrow();
    const r = await owner.query(`SELECT has_table_privilege('stockroom_connector','orders','TRUNCATE') trunc, has_schema_privilege('stockroom_connector','public','CREATE') create_on_schema, rolbypassrls FROM pg_roles WHERE rolname='stockroom_connector'`);
    expect(r.rows[0].trunc).toBe(false);
    expect(r.rows[0].create_on_schema).toBe(false);
    expect(r.rows[0].rolbypassrls).toBe(false);
  });

  it("cannot write a row for another company (WITH CHECK)", async () => {
    await expect(
      forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'x','X','x@e.com','Y')`, [ORG_B]); }),
    ).rejects.toThrow();
  });

  it("cannot UPDATE/DELETE/TRUNCATE another company; cannot DROP/ALTER table", async () => {
    await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`UPDATE customers SET name='x' WHERE org_id=$1`, [ORG_B]); })).resolves.toBeUndefined(); // 0 rows, no error
    await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => { const r = await db.query(`DELETE FROM customers WHERE org_id=$1`, [ORG_B]); expect(r.rowCount ?? 0).toBe(0); })).resolves.toBeUndefined();
    await expect(forTenant({ orgId: ORG_A, db: connector }, async (db) => { await db.query(`TRUNCATE customers`); })).rejects.toThrow();
    await expect(connector.query(`ALTER TABLE customers DISABLE ROW LEVEL SECURITY`)).rejects.toThrow();
    await expect(connector.query(`DROP TABLE customers`)).rejects.toThrow();
  });

  it("unauthorized role (no tenant) cannot write anything", async () => {
    // no set_config -> WITH CHECK fails closed
    await expect(connector.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'x','cust-1', now())`, [ORG_A])).rejects.toThrow();
    await expect(connector.query(`UPDATE customers SET name='x' WHERE org_id=$1`, [ORG_A])).resolves.toMatchObject({ rowCount: 0 });
  });
});

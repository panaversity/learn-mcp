// Step 06 — check of the QUERIES THEMSELVES (not just data). Every business query issued by every tool must be
// org-scoped (org_id), on top of row-level security. Captures the real SQL emitted by each tool (as the connector
// role) and asserts org_id; also runs a no-org query as a BYPASSRLS role to show it would leak without RLS.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../src/sales/sales.js";
import { assertAllOrgScoped, referencesBusinessTable } from "../src/sales/query-check.js";
import { connect, connectorUrl, bypassUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";

let connector: pg.Client;
let bypass: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); bypass = await connect(bypassUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); await bypass?.end().catch(() => {}); });

async function callTool(server: McpServer, name: string, args: Record<string, unknown>) {
  const reg = (server as any)._registeredTools as Record<string, any>;
  return (server as any).executeToolHandler(reg[name], args, {});
}

describe("every tool's actual SQL is org-scoped", () => {
  it("captures SQL from all tools as Company A and asserts org_id on every business query", async () => {
    const captured: string[] = [];
    const recording = { query: (text: string, params?: unknown[]) => { captured.push(text); return connector.query(text, params as any[]) as any; } };
    const server = new McpServer({ name: "qc", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    registerSalesTools(server, recording, { orgId: ORG_A });

    await callTool(server, "describe_schema", { includeStaging: true });
    await callTool(server, "answer_business_question", { question: "monthly_revenue", from: "2026-01-01", to: "2026-12-31", limit: 20 });
    await callTool(server, "compare_designs", { comparison: "customer_details" });
    await callTool(server, "list_orders", { limit: 20 });
    await callTool(server, "get_sales_summary", { group_by: "month" });
    await callTool(server, "create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 1 }] });

    const business = captured.filter(referencesBusinessTable);
    expect(business.length).toBeGreaterThan(0);
    // THE CHECK: no business query without org_id
    expect(assertAllOrgScoped(captured)).toBeGreaterThan(0);
    // explicitly: nothing captured lacks org_id when it touches a business table
    for (const sql of business) expect(sql).toMatch(/org_id/i);
    // no cross-tenant: Company B sentinels never appear in emitted SQL
    for (const sql of captured) expect(sql).not.toContain(ORG_B);
  });
});

describe("companion: a no-org query would leak without RLS (matrix can't see it)", () => {
  it("BYPASSRLS role + no org filter over-returns; org filter + RLS protects connector", async () => {
    const leaked = await bypass.query(`SELECT count(*)::int AS n FROM orders`);
    const scopedBypass = await bypass.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1`, [ORG_A]);
    expect(leaked.rows[0].n).toBeGreaterThan(scopedBypass.rows[0].n);
    // the query check forbids the no-org form regardless
  });
});

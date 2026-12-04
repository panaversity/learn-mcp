// Real local MCP-server integration + real PostgreSQL. No mocks for DB. No remote. No org/user tool inputs.
// @modelcontextprotocol/server@2.4.0 McpServer has no listTools/callTool; use _registeredTools + executeToolHandler.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools, type Queryable } from "../src/sales/sales.js";

const { Client } = pg;
const url = process.env.DATABASE_URL;
const d = url ? describe : describe.skip;

let client: pg.Client;
let server: McpServer;
const caller = { userId: "user-a", orgId: "org-demo", role: "member" as const };

beforeAll(async () => {
  if (!url) return;
  client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  server = new McpServer({ name: "step05-test", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  const db: Queryable = { query: (text, params) => client.query(text, params as any[]) as any };
  registerSalesTools(server, db, caller);
});
afterAll(async () => { if (client) await client.end().catch(() => {}); });

function tools(): Array<{ name: string; annotations?: any; inputSchema?: any }> {
  const reg = (server as any)._registeredTools as Record<string, { name?: string; annotations?: any; inputSchema?: any }>;
  return Object.entries(reg).map(([name, t]) => ({ name, annotations: t.annotations, inputSchema: t.inputSchema }));
}

async function call(name: string, args: Record<string, unknown>) {
  const reg = (server as any)._registeredTools as Record<string, any>;
  const tool = reg[name];
  return (server as any).executeToolHandler(tool, args, {});
}

d("MCP server integration", () => {
  it("registers describe_schema, answer_business_question, compare_designs", () => {
    const names = tools().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["describe_schema", "answer_business_question", "compare_designs"]));
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const t = tools().find((x) => x.name === name)!;
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
      const s = JSON.stringify(t.inputSchema ?? {});
      expect(s).not.toContain("org_id");
      expect(s).not.toContain("orgId");
      expect(s).not.toContain("userId");
    }
  });

  it("calls describe_schema against real PostgreSQL, scoped to verified caller org", async () => {
    const res = await call("describe_schema", { includeStaging: true });
    const sc = res.structuredContent ?? {};
    expect(JSON.stringify(sc)).toContain("order_items");
    expect(JSON.stringify(sc)).not.toContain("org-other");
  });

  it("calls answer_business_question monthly_revenue against real PostgreSQL", async () => {
    const res = await call("answer_business_question", { question: "monthly_revenue", from: "2026-01-01", to: "2026-12-31", limit: 20 });
    expect(res.isError).not.toBe(true);
    expect(JSON.stringify(res)).toContain("monthly_revenue");
  });

  it("calls compare_designs against real PostgreSQL", async () => {
    const res = await call("compare_designs", { comparison: "customer_details" });
    expect(res.isError).not.toBe(true);
    expect(JSON.stringify(res)).toContain("customer_details");
  });

  it("read-only: no DB writes through tools", async () => {
    const before = await client.query("SELECT count(*)::int n FROM order_items");
    await call("answer_business_question", { question: "top_products", limit: 5 });
    const after = await client.query("SELECT count(*)::int n FROM order_items");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

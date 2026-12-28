// Real local MCP-server integration + real PostgreSQL. No mocks for DB. No remote. No org/user tool inputs.
// Step 06: CONNECTOR role; every tool runs inside forTenant; tenant from verified caller only.
// @modelcontextprotocol/server@2.4.0 McpServer has no listTools/callTool; use _registeredTools + executeToolHandler.
import { afterAll, beforeAll, expect, it } from "vitest";
import { describeDb as describe } from "./db-vitest.js";
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../src/sales/sales.js";
import { connect, connectorUrl } from "./pg-client.js";

let client: pg.Client;
let server: McpServer;
const caller = { userId: "user-a", orgId: "org-demo", role: "member" as const };

beforeAll(async () => {
  client = await connect(connectorUrl());
  server = new McpServer({ name: "step06-test", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
  registerSalesTools(server, client, caller); // a pre-connected SqlClient; forTenant manages the transaction
});
afterAll(async () => { if (client) await client.end().catch(() => {}); });

function tools(): Array<{ name: string; annotations?: any; inputSchema?: any }> {
  const reg = (server as any)._registeredTools as Record<string, { name?: string; annotations?: any; inputSchema?: any }>;
  return Object.entries(reg).map(([name, t]) => ({ name, annotations: t.annotations, inputSchema: t.inputSchema }));
}

async function call(name: string, args: Record<string, unknown>) {
  const reg = (server as any)._registeredTools as Record<string, any>;
  return (server as any).executeToolHandler(reg[name], args, {});
}

const d = describe;

d("MCP server integration", () => {
  it("registers read-only tools + create_order; no org/user ids in any schema", () => {
    const names = tools().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["describe_schema", "answer_business_question", "compare_designs", "list_orders", "get_sales_summary", "create_order"]));
    for (const name of ["describe_schema", "answer_business_question", "compare_designs", "list_orders", "get_sales_summary"]) {
      const t = tools().find((x) => x.name === name)!;
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
    }
    // create_order is a write, not read-only
    const co = tools().find((x) => x.name === "create_order")!;
    expect(co.annotations?.readOnlyHint).toBe(false);
    expect(co.annotations?.destructiveHint).toBe(false);
    for (const t of tools()) {
      const s = JSON.stringify(t.inputSchema ?? {});
      expect(s, t.name).not.toContain("org_id");
      expect(s, t.name).not.toContain("orgId");
      expect(s, t.name).not.toContain("userId");
      expect(s, t.name).not.toContain("organization");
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

  it("calls list_orders with cursor pagination", async () => {
    const res = await call("list_orders", { limit: 1 });
    expect(res.isError).not.toBe(true);
    const sc = res.structuredContent ?? {};
    expect(sc).toHaveProperty("orders");
    expect(sc).toHaveProperty("next_cursor");
  });

  it("repeats each result in the text block, because ChatGPT's connector ignores structuredContent", async () => {
    const listed = await call("list_orders", { limit: 1 });
    const listText = listed.content?.[0]?.text ?? "";
    const firstOrder = listed.structuredContent.orders[0];
    expect(listText).toContain(firstOrder.order_id);
    expect(listText).toContain("next_cursor");
    expect(listText).toContain(String(firstOrder.order_total));

    const summary = await call("get_sales_summary", { group_by: "product" });
    const summaryText = summary.content?.[0]?.text ?? "";
    expect(summaryText).toContain("totals");
    expect(summaryText).toContain(summary.structuredContent.groups[0].key);

    const schema = await call("describe_schema", { includeStaging: true });
    expect(schema.content?.[0]?.text ?? "").toContain("order_items");

    const created = await call("create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 1 }] });
    const createdText = created.content?.[0]?.text ?? "";
    expect(createdText).toContain(created.structuredContent.order_id);
    expect(createdText).toContain(String(created.structuredContent.order_total));
  });

  it("calls get_sales_summary", async () => {
    const res = await call("get_sales_summary", { group_by: "month" });
    expect(res.isError).not.toBe(true);
    expect(JSON.stringify(res)).toContain("group_by");
  });

  it("calls create_order (atomic) and returns created order; nothing cross-tenant", async () => {
    const res = await call("create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 1 }] });
    expect(res.isError).not.toBe(true);
    const sc = res.structuredContent ?? {};
    expect(sc.org_id).toBe("org-demo");
    expect(sc.order_id).toBeTruthy();
  });

  it("create_order invalid input -> recoverable error, not thrown", async () => {
    const res = await call("create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 0 }] });
    expect(res.isError).toBe(true);
  });

  it("read-only tools write nothing", async () => {
    const countBefore = await forTenantCount();
    await call("answer_business_question", { question: "top_products", limit: 5 });
    await call("list_orders", { limit: 5 });
    await call("get_sales_summary", { group_by: "product" });
    const countAfter = await forTenantCount();
    expect(countAfter).toBe(countBefore);
  });
});

async function forTenantCount(): Promise<number> {
  // count own-org rows as connector inside a tenant-scoped read
  const { forTenant } = await import("../src/sales/db.js");
  return forTenant({ orgId: "org-demo", db: client }, async (db) => (await db.query("SELECT count(*)::int n FROM order_items WHERE org_id=$1", ["org-demo"])).rows[0].n as number);
}

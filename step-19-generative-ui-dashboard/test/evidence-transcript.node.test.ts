// Capture a GENUINE MCP transcript as test evidence (not a screenshot, not fabricated).
// tools/list + tools/call results from a real McpServer + real PostgreSQL connector + forTenant, as Company A.
import { writeFileSync, mkdirSync } from "node:fs";
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);
import type pg from "pg";
import { McpServer } from "@modelcontextprotocol/server";
import { registerSalesTools } from "../src/sales/sales.js";
import { connect, connectorUrl } from "./pg-client.js";

let client: pg.Client;
beforeAll(async () => { client = await connect(connectorUrl()); });
afterAll(async () => { await client?.end().catch(() => {}); });

describe("genuine MCP transcript evidence", () => {
  it("captures tools/list + sample tools/call output", async () => {
    const server = new McpServer({ name: "stockroom-inventory-step-06", version: "0.0.0" }, { capabilities: { tools: { listChanged: false } } });
    registerSalesTools(server, client, { orgId: "org-demo", userId: "user-a" });
    const reg = (server as any)._registeredTools as Record<string, any>;

    const toolsList = Object.entries(reg).map(([name, t]) => ({ name, title: t.title, description: t.description, annotations: t.annotations }));
    const call = async (name: string, args: Record<string, unknown>) => (server as any).executeToolHandler(reg[name], args, {});

    const listOrdersRes = await call("list_orders", { limit: 5 });
    const summaryRes = await call("get_sales_summary", { group_by: "customer" });
    const createRes = await call("create_order", { customer_id: "cust-1", items: [{ product_id: "prod-1", quantity: 1 }] });

    const transcript = {
      note: "GENUINE local run; real PostgreSQL 17 connector role; tenant org-demo; not a deployed/Claude/ChatGPT screenshot.",
      server: { name: "stockroom-inventory-step-06", version: "0.0.0", transport: "streamable-http /mcp (auth required in production)" },
      "tools/list": toolsList,
      "tools/call list_orders": listOrdersRes,
      "tools/call get_sales_summary": summaryRes,
      "tools/call create_order": createRes,
    };

    mkdirSync(new URL("../evidence", import.meta.url).pathname.replace(/^\//, ""), { recursive: true });
    const out = new URL("../evidence/mcp-transcript.json", import.meta.url).pathname.replace(/^\//, "");
    writeFileSync(out, JSON.stringify(transcript, null, 2));

    expect(toolsList.map((t) => t.name)).toEqual(expect.arrayContaining(["list_orders", "get_sales_summary", "create_order", "answer_business_question", "describe_schema", "compare_designs"]));
    expect(listOrdersRes.isError).not.toBe(true);
    expect(createRes.isError).not.toBe(true);
    // no cross-tenant leak
    expect(JSON.stringify(transcript)).not.toContain("org-other");
  });
});

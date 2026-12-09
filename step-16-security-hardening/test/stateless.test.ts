import type { CallToolResult } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { withErrorHandling } from "../src/tools/errors";
import { callTool, type ToolResponse } from "./helpers/mcp";
import { signIn } from "./helpers/sign-in";

// From step 4 every /mcp request needs a real access token. Each test file
// signs a fresh user in once, through the same OAuth flow Claude uses.
let token = "";
beforeAll(async () => {
  ({ token } = await signIn());
});

describe("stateless /mcp", () => {
  // The factory must build a new McpServer on every call, so nothing about
  // one request can be left behind for the next.
  it("builds a new McpServer for every request", () => {
    const tenant = { userId: "u1", orgId: "o1", orgName: "Test Co", role: "member" as const, tier: "shared" as const, databaseBinding: "HYPERDRIVE", requestId: "r1" };
    expect(createServer(tenant)).not.toBe(createServer(tenant));
  });

  // Input validation happens before any database call, so these need no Neon.
  it("rejects input that breaks the schema with a message the model can act on", async () => {
    const errorText = (res: ToolResponse) => {
      expect(res.result?.isError).toBe(true);
      return res.result?.content?.[0]?.text ?? "";
    };

    // The model can only pick a named question, never send its own SQL.
    expect(errorText(await callTool(token, "answer_business_question", { question: "select * from orders" }))).toContain("monthly_revenue");
    expect(errorText(await callTool(token, "answer_business_question", { question: "top_products", limit: 500 }))).toContain("at most 25");
    expect(errorText(await callTool(token, "describe_schema", { table: "staging.flat_sales" }))).toContain("order_items");
    expect(errorText(await callTool(token, "compare_designs", { comparison: "everything" }))).toContain("customer_cities");
  });

  it("turns a database failure into a retryable error without leaking details", async () => {
    const failing = withErrorHandling("answer_business_question", async () => {
      throw new Error("connect ECONNREFUSED internal-detail");
    });
    // Step 16: a handler may also answer input_required; this one can only fail.
    const result = (await failing({})) as CallToolResult;
    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("Try the same call again");
    expect(text).not.toContain("internal-detail");
  });
});

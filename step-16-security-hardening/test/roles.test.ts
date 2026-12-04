import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";

/**
 * The role check, end to end through the MCP layer: the tool itself refuses a
 * member, so a model cannot talk its way into the admin answer.
 *
 * The auth instance and the database are stubbed because this test is about the
 * tool's decision, not about OAuth or Neon.
 */
const stubAuth = {
  $context: Promise.resolve({
    adapter: {
      findMany: async () => [
        { userId: "user_taha", role: "admin" },
        { userId: "user_ali", role: "member" },
      ],
      findOne: async () => ({ name: "Ali", email: "ali@example.com" }),
    },
  }),
} as unknown as Auth;

const stubDb: Database = {
  forTenant: async () => {
    throw new Error("this test must not reach the database");
  },
};

const env = {
  BETTER_AUTH_URL: "http://localhost:8787",
  CONFIRMATION_SECRET: "test-confirmation-secret",
} as unknown as Env;

const identity = (role: string): Identity => ({
  userId: "user_ali",
  userName: "Ali",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role,
});

async function callMembersTool(role: string) {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity: identity(role),
      db: stubDb,
      state: memoryUserState(),
      queue: memoryQueue(),
      env: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        // The MCP handler validates the Host; a Request built by hand has none.
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "list_company_members",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "list_company_members",
          arguments: {},
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as {
    result?: { isError?: boolean; content?: { text?: string }[] };
    error?: { message: string };
  };
}

describe("roles", () => {
  it("refuses list_company_members for a member", async () => {
    const body = await callMembersTool("member");
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("Forbidden");
  });

  it("answers list_company_members for an admin", async () => {
    const body = await callMembersTool("admin");
    expect(body.result?.isError).toBeUndefined();
    expect(body.result?.content?.[0]?.text).toContain("2 members");
  });

  it("treats the company owner as an admin", async () => {
    // Better Auth makes whoever creates a company its owner, not an admin.
    const body = await callMembersTool("owner");
    expect(body.result?.isError).toBeUndefined();
  });
});

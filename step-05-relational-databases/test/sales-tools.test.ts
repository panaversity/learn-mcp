import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";

type McpResponse = {
  result?: {
    tools?: Array<{ name: string; annotations?: { readOnlyHint?: boolean }; inputSchema?: { properties?: Record<string, unknown> } }>;
    content?: Array<{ text?: string }>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

const userId = "step5-tools-test-user";
const orgId = "step5-tools-test-company";
let token = "";

async function createToken(): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: userId, iss: issuer, aud: resource, azp: "step5-vitest-client", orgId } }
  });
  return signed.token;
}

async function call(method: string, params: Record<string, unknown> = {}): Promise<McpResponse> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(userId, "Step 5 Tool Tester", "step5-tools-test@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Step 5 Tool Test Company", "step5-tools-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("step5-tools-test-member", orgId, userId, "member", now).run();
  token = await createToken();
});

describe("sales MCP tools", () => {
  it("exposes exactly three read-only sales tools", async () => {
    const response = await call("tools/list");
    const tools = response.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "answer_business_question", "compare_designs", "describe_schema"
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    for (const tool of tools) {
      const properties = tool.inputSchema?.properties ?? {};
      expect(properties).not.toHaveProperty("orgId");
      expect(properties).not.toHaveProperty("companyId");
      expect(properties).not.toHaveProperty("sql");
    }
  });

  it("rejects an unsupported business question without querying Neon", async () => {
    const response = await call("tools/call", {
      name: "answer_business_question",
      arguments: { question: "SELECT * FROM orders", year: 2025 }
    });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
  });

  it("rejects SQL and tenant IDs in comparison arguments", async () => {
    const response = await call("tools/call", {
      name: "compare_designs",
      arguments: { question: "monthly_revenue", year: 2025, sql: "DROP TABLE orders", orgId: "other-company" }
    });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

describe("MCP authorization", () => {
  it("still requires a bearer token and returns the OAuth discovery challenge", async () => {
    const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
      method: "POST", headers: { host: "localhost:5173", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    }));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });
});

import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import { tenantKey } from "../src/tenant";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

type McpResponse = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

const USER_A = "two-user-a";
const USER_B = "two-user-b";
const ORG_A = "two-user-org-a";
const ORG_B = "two-user-org-b";

let tokenAOrgA = "";
let tokenAOrgB = "";
let tokenBOrgB = "";

async function createToken(sub: string, orgId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub, orgId, aud: resource, azp: "step21-vitest", iss: issuer, scope: "inventory:read inventory:write" } }
  });
  return signed.token;
}

async function call(method: string, params: Record<string, unknown>, asToken: string): Promise<McpResponse> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${asToken}`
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

function callTool(name: string, args: Record<string, unknown>, asToken: string): Promise<McpResponse> {
  return call("tools/call", { name, arguments: args }, asToken);
}

beforeAll(async () => {
  for (const table of [
    "oauth_client_assertion", "oauthClientAssertion", "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken", "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource", "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource", "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ]) await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();
  for (const [id, name] of [[USER_A, "User A"], [USER_B, "User B"]]) {
    await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
      .bind(id, name, `${id}@example.test`, 1, now, now).run();
  }
  for (const [id, name] of [[ORG_A, "Org A"], [ORG_B, "Org B"]]) {
    await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
      .bind(id, name, id, now).run();
  }
  for (const [id, orgId, userId, role] of [
    ["two-user-member-a1", ORG_A, USER_A, "owner"],
    ["two-user-member-a2", ORG_B, USER_A, "staff"],
    ["two-user-member-b", ORG_B, USER_B, "owner"]
  ]) {
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind(id, orgId, userId, role, now).run();
  }

  await env.SETTINGS_KV.put(tenantKey({ orgId: ORG_A }, "settings"), JSON.stringify({
    scope: "verified signed-in company",
    configured: true,
    approvalThreshold: 12_000,
    timezone: "Asia/Singapore",
    lowStockPolicy: "min_max",
    updatedAt: "2026-12-28T00:00:00.000Z"
  }));
  await env.SETTINGS_KV.put(tenantKey({ orgId: ORG_B }, "settings"), JSON.stringify({
    scope: "verified signed-in company",
    configured: true,
    approvalThreshold: 3_500,
    timezone: "UTC",
    lowStockPolicy: "manual",
    updatedAt: "2026-12-28T00:00:00.000Z"
  }));

  tokenAOrgA = await createToken(USER_A, ORG_A);
  tokenAOrgB = await createToken(USER_A, ORG_B);
  tokenBOrgB = await createToken(USER_B, ORG_B);
}, 60_000);

describe("two-user isolation over MCP", () => {
  it("keeps each user's company list and permissions private, even for the same user in another company", async () => {
    const aInA = await callTool("list_my_companies", {}, tokenAOrgA);
    expect((aInA.result?.structuredContent?.companies as Array<{ name: string; current: boolean }> | undefined)?.map((c) => `${c.name}:${c.current}`))
      .toEqual(["Org A:true", "Org B:false"]);
    expect((await callTool("get_my_permissions", {}, tokenAOrgA)).result?.structuredContent?.role).toBe("owner");
    expect((await callTool("get_my_permissions", {}, tokenAOrgB)).result?.structuredContent?.role).toBe("staff");
    expect((await callTool("get_my_permissions", {}, tokenBOrgB)).result?.structuredContent?.role).toBe("owner");
  });

  it("keeps company settings private to the company", async () => {
    const aRead = await callTool("get_company_settings", {}, tokenAOrgA);
    expect(aRead.result?.structuredContent?.approvalThreshold).toBe(12_000);
    expect(aRead.result?.structuredContent?.timezone).toBe("Asia/Singapore");

    const aOtherCompany = await callTool("get_company_settings", {}, tokenAOrgB);
    expect(aOtherCompany.result?.structuredContent?.approvalThreshold).toBe(3_500);
    expect(aOtherCompany.result?.structuredContent?.lowStockPolicy).toBe("manual");

    const bRead = await callTool("get_company_settings", {}, tokenBOrgB);
    expect(bRead.result?.structuredContent?.approvalThreshold).toBe(3_500);
  });

  it("refuses member management for the same user when their role in that company is staff", async () => {
    const denied = await callTool("invite_member", { email: "new@example.test", role: "staff" }, tokenAOrgB);
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain("requires the owner role");

    const allowed = await callTool("invite_member", { email: "new@example.test", role: "staff" }, tokenAOrgA);
    expect(allowed.result?.isError).toBeFalsy();
    expect(allowed.result?.structuredContent?.email).toBe("new@example.test");
  });
});

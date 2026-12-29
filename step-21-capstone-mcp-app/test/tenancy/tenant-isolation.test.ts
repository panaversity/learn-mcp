import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../../src/auth";
import initialAuthMigration from "../../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../../migrations/0003_tenants.sql?raw";

type McpResponse = {
  result?: {
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

const USER_A = "tenant-test-user-a";
const USER_B = "tenant-test-user-b";
const ORG_A = "tenant-test-org-a";
const ORG_B = "tenant-test-org-b";

let TOKEN_A = "";
let TOKEN_B = "";

async function createToken(sub: string, orgId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub, orgId, aud: resource, azp: "test", iss: issuer, scope: "inventory:read inventory:write" } }
  });
  return signed.token;
}

async function rawCall(method: string, params: Record<string, unknown> = {}, token = ""): Promise<Response> {
  return exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: token ? `Bearer ${token}` : undefined
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params })
  }));
}

async function call(method: string, params: Record<string, unknown> = {}, token = ""): Promise<McpResponse> {
  const response = await rawCall(method, params, token);
  const text = await response.text();
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

function callTool(name: string, args: Record<string, unknown>, token: string): Promise<McpResponse> {
  return call("tools/call", { name, arguments: args }, token);
}

beforeAll(async () => {
  const tables = [
    "oauth_client_assertion", "oauthClientAssertion",
    "oauth_consent", "oauthConsent",
    "oauth_access_token", "oauthAccessToken",
    "oauth_refresh_token", "oauthRefreshToken",
    "oauth_client_resource", "oauthClientResource",
    "oauth_client", "oauthClient",
    "oauth_resource", "oauthResource",
    "invitation", "member", "organization",
    "account", "session", "verification", "jwks", "user"
  ];
  for (const table of tables) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  }
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();

  for (const [id, name, email] of [
    [USER_A, "User A", "a@example.test"],
    [USER_B, "User B", "b@example.test"]
  ]) {
    await env.AUTH_DB.prepare(
      "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)"
    ).bind(id, name, email, 1, now, now).run();
  }
  for (const [id, name, slug] of [
    [ORG_A, "Org A", "org-a"],
    [ORG_B, "Org B", "org-b"]
  ]) {
    await env.AUTH_DB.prepare(
      "INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)"
    ).bind(id, name, slug, now).run();
  }
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)"
  ).bind("member-a", ORG_A, USER_A, "owner", now).run();
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)"
  ).bind("member-b", ORG_B, USER_B, "staff", now).run();

  TOKEN_A = await createToken(USER_A, ORG_A);
  TOKEN_B = await createToken(USER_B, ORG_B);
});

describe("Tenancy isolation", () => {
  it("list_my_companies returns only the caller's company", async () => {
    const rA = await callTool("list_my_companies", {}, TOKEN_A);
    const rB = await callTool("list_my_companies", {}, TOKEN_B);
    expect(rA.result?.structuredContent?.currentCompany).toBe("Org A");
    expect((rA.result?.structuredContent?.companies as Array<{ name: string }> | undefined)?.map((company) => company.name)).toEqual(["Org A"]);
    expect(rB.result?.structuredContent?.currentCompany).toBe("Org B");
    expect((rB.result?.structuredContent?.companies as Array<{ name: string }> | undefined)?.map((company) => company.name)).toEqual(["Org B"]);
  });

  it("get_my_permissions reports the role re-checked from the database", async () => {
    const rA = await callTool("get_my_permissions", {}, TOKEN_A);
    const rB = await callTool("get_my_permissions", {}, TOKEN_B);
    expect(rA.result?.structuredContent?.role).toBe("owner");
    expect(rA.result?.structuredContent?.canManageMembers).toBe(true);
    expect(rB.result?.structuredContent?.role).toBe("staff");
    expect(rB.result?.structuredContent?.canApprovePurchaseOrders).toBe(false);
  });

  it("update_company_settings rejects staff", async () => {
    const r = await callTool(
      "update_company_settings",
      { approvalThreshold: 10_000, timezone: "UTC", lowStockPolicy: "reorder_point" },
      TOKEN_B
    );
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content?.[0]?.text).toContain("requires the manager or owner role");
  });

  it("invite_member rejects staff", async () => {
    const r = await callTool("invite_member", { email: "nobody@example.test", role: "staff" }, TOKEN_B);
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content?.[0]?.text).toContain("requires the owner role");
  });

  it("remove_member rejects staff", async () => {
    const r = await callTool("remove_member", { email: "a@example.test" }, TOKEN_B);
    expect(r.result?.isError).toBe(true);
    expect(r.result?.content?.[0]?.text).toContain("requires the owner role");
  });

  it("remove_member cannot remove another company's member", async () => {
    const first = await callTool("remove_member", { email: "b@example.test" }, TOKEN_A);
    expect(first.result?.isError).toBe(true);
    expect(first.result?.content?.[0]?.text).toContain("Confirmation required");
    const confirmationToken = /confirmationToken:\n(\S+)/.exec(first.result?.content?.[0]?.text ?? "")?.[1];
    expect(confirmationToken).toBeTruthy();

    const retry = await callTool("remove_member", { email: "b@example.test", confirmationToken }, TOKEN_A);
    expect(retry.result?.isError).toBe(true);
    expect(retry.result?.content?.[0]?.text).toContain("No member with that email exists in this company.");
  });

  it("access after member removal is denied", async () => {
    await env.AUTH_DB.prepare("DELETE FROM member WHERE id = ?").bind("member-b").run();
    const response = await rawCall("tools/call", { name: "list_my_companies", arguments: {} }, TOKEN_B);
    expect(response.status).toBe(403);
  });

  it("tool arguments that name another company are rejected", async () => {
    const r1 = await callTool("get_company_settings", { orgId: ORG_B }, TOKEN_A);
    expect(r1.result?.isError).toBe(true);
    expect(r1.result?.content?.[0]?.text).toContain("Input validation error");
    const r2 = await callTool("list_my_companies", { orgId: ORG_B }, TOKEN_A);
    expect(r2.result?.isError).toBe(true);
    expect(r2.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

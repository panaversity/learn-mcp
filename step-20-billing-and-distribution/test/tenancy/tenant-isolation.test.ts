import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeAll, describe, it, expect } from "vitest";
import { auth, resource } from "../../src/auth";
import initialAuthMigration from "../../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../../migrations/0003_tenants.sql?raw";
let TOKEN_A, TOKEN_B;
import { z } from "zod";

// dummy test to verify vitest recognises the file
it("placeholder", () => expect(true).toBe(true));

const USER_A = "tenant-test-user-a";
const USER_B = "tenant-test-user-b";
const ORG_A = "tenant-test-org-a";
const ORG_B = "tenant-test-org-b";

async function createToken(sub: string, orgId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub, orgId, aud: resource, azp: "test", iss: issuer, scope: "sales:read sales:write" } }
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

async function call(method: string, params: Record<string, unknown> = {}, token = ""): Promise<unknown> {
  const response = await rawCall(method, params, token);
  const text = await response.text();
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as unknown;
}

beforeAll(async () => {
  // ---- D1 bootstrap ----
  const tables = [
    "oauth_client_assertion","oauthClientAssertion",
    "oauth_consent","oauthConsent",
    "oauth_access_token","oauthAccessToken",
    "oauth_refresh_token","oauthRefreshToken",
    "oauth_client_resource","oauthClientResource",
    "oauth_client","oauthClient",
    "oauth_resource","oauthResource",
    "invitation","member","organization",
    "account","session","verification","jwks","user"
  ];
  for (const t of tables) {
    await env.AUTH_DB.prepare(`DROP TABLE IF EXISTS "${t}"`).run();
  }
  for (const sql of [initialAuthMigration, fixAuthMigration, tenantsMigration]) {
    for (const statement of sql.split("--> statement-breakpoint").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
  const now = Date.now();

  // ---- Users ----
  await env.AUTH_DB.prepare(
    "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)"
  )
    .bind(USER_A, "User A", "a@example.test", 1, now, now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)"
  )
    .bind(USER_B, "User B", "b@example.test", 1, now, now)
    .run();

  // ---- Organizations ----
  await env.AUTH_DB.prepare(
    "INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)"
  )
    .bind(ORG_A, "Org A", "org-a", now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)"
  )
    .bind(ORG_B, "Org B", "org-b", now)
    .run();

  // ---- Members (admin for A, member for B) ----
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)"
  )
    .bind("member-a", ORG_A, USER_A, "admin", now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)"
  )
    .bind("member-b", ORG_B, USER_B, "member", now)
    .run();

  // ---- Tenants (shared for A, dedicated for B) ----
  await env.AUTH_DB.prepare(
    "INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)"
  )
    .bind(ORG_A, "shared", "HYPERDRIVE", now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT INTO tenants (org_id,tier,database_binding,created_at) VALUES (?,?,?,?)"
  )
    .bind(ORG_B, "dedicated", "HYPERDRIVE_ENTERPRISE", now)
    .run();

  // ---- Tokens ----
  TOKEN_A = await createToken(USER_A, ORG_A);
  TOKEN_B = await createToken(USER_B, ORG_B);
});

describe("Tenancy isolation", () => {
  it("list_my_companies returns only the caller's company", async () => {
    const rA = await call("tools/call", { name: "list_my_companies", arguments: {} }, TOKEN_A) as any;
    const rB = await call("tools/call", { name: "list_my_companies", arguments: {} }, TOKEN_B) as any;
    expect(rA?.result?.structuredContent?.currentCompany).toBe("Org A");
    expect(rA?.result?.structuredContent?.companies?.map((company: any) => company.name)).toEqual(["Org A"]);
    expect(rB?.result?.structuredContent?.currentCompany).toBe("Org B");
    expect(rB?.result?.structuredContent?.companies?.map((company: any) => company.name)).toEqual(["Org B"]);
  });

  it("update_company_settings rejects non-admin", async () => {
    const r = await call("tools/call", { name: "update_company_settings", arguments: { currency: "USD", fiscalYearStart: "01-01", salesThreshold: 10000 } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("invite_member rejects non-admin", async () => {
    const r = await call("tools/call", { name: "invite_member", arguments: { email: "nobody@example.test", role: "member" } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("remove_member rejects non-admin", async () => {
    const r = await call("tools/call", { name: "remove_member", arguments: { email: "a@example.test" } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("remove_member cannot remove another company's member", async () => {
    // This client declares no elicitation support, so the first call answers
    // with the sealed-token fallback instead of acting.
    const first = await call("tools/call", { name: "remove_member", arguments: { email: "b@example.test" } }, TOKEN_A) as any;
    expect(first?.result?.isError).toBe(true);
    expect(first?.result?.content?.[0]?.text).toContain("Confirmation required");
    const confirmationToken = /confirmationToken:\n(\S+)/.exec(first?.result?.content?.[0]?.text ?? "")?.[1];
    expect(confirmationToken).toBeTruthy();

    const retry = await call("tools/call", { name: "remove_member", arguments: { email: "b@example.test", confirmationToken } }, TOKEN_A) as any;
    expect(retry?.result?.isError).toBe(true);
    expect(retry?.result?.content?.[0]?.text).toContain("No member with that email exists in this company.");
  });

  it("access after member removal is denied", async () => {
    await env.AUTH_DB.prepare("DELETE FROM member WHERE id = ?").bind("member-b").run();
    const response = await rawCall("tools/call", { name: "list_my_companies", arguments: {} }, TOKEN_B);
    expect(response.status).toBe(403);
  });

  it("tool arguments that name another company are rejected", async () => {
    const r1 = await call("tools/call", { name: "list_orders", arguments: { orgId: ORG_B } }, TOKEN_A) as any;
    expect(r1?.result?.isError).toBe(true);
    expect(r1?.result?.content?.[0]?.text).toContain("Input validation error");
    const r2 = await call("tools/call", { name: "create_order", arguments: { customerId: "cus-1", orgId: ORG_B, items: [{ productId: "p1", quantity: 1 }] } }, TOKEN_A) as any;
    expect(r2?.result?.isError).toBe(true);
    expect(r2?.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

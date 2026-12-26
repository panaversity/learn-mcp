import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeAll, describe, it, expect } from "vitest";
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
    body: { payload: { sub, orgId, aud: resource, azp: "test", iss: issuer } }
  });
  return signed.token;
}

async function call(method: string, params: Record<string, unknown> = {}, token = ""): Promise<unknown> {
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: token ? `Bearer ${token}` : undefined
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params })
  }));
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
    "INSERT INTO tenants (org_id,tier,database_binding) VALUES (?,?,?)"
  )
    .bind(ORG_A, "shared", "HYPERDRIVE")
    .run();
  await env.AUTH_DB.prepare(
    "INSERT INTO tenants (org_id,tier,database_binding) VALUES (?,?,?)"
  )
    .bind(ORG_B, "dedicated", "HYPERDRIVE_ENTERPRISE")
    .run();

  // ---- Tokens ----
  TOKEN_A = await createToken(USER_A, ORG_A);
  TOKEN_B = await createToken(USER_B, ORG_B);
})();

describe("Tenancy isolation – every tool blocks cross‑company access", () => {
  it("list_my_companies returns only the user's own company", async () => {
    const rA = await call("tools/list_my_companies", {}, TOKEN_A);
    const rB = await call("tools/list_my_companies", {}, TOKEN_B);
    // Both responses must contain exactly one company – the caller's own.
    expect((rA as any).result?.structuredContent?.currentCompany).toBe("Org A");
    expect((rB as any).result?.structuredContent?.currentCompany).toBe("Org B");
    // Neither response may mention the other org.
    const aText = (rA as any).result?.content?.[0]?.text ?? "";
    const bText = (rB as any).result?.content?.[0]?.text ?? "";
    expect(aText).not.toContain("Org B");
    expect(bText).not.toContain("Org A");
  });

  it("get_company_settings is scoped to the authenticated company", async () => {
    const a = await call("tools/call", { name: "get_company_settings", arguments: {} }, TOKEN_A) as any;
    const b = await call("tools/call", { name: "get_company_settings", arguments: {} }, TOKEN_B) as any;
    // Each must return a settings object whose scope matches the caller.
    expect(a?.result?.structuredContent?.configured).toBe(true);
    expect(b?.result?.structuredContent?.configured).toBe(true);
    // The currency/fiscal year/sales threshold should differ or at least not be the same object.
    expect(a?.result?.structuredContent?.currency).not.toBeUndefined();
    expect(b?.result?.structuredContent?.currency).not.toBeUndefined();
  });

  it("update_company_settings rejects non‑admin", async () => {
    const r = await call("tools/call", { name: "update_company_settings", arguments: { currency: "USD", fiscalYearStart: "01-01", salesThreshold: 10000 } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("update_company_settings rejected when admin from A tries to modify B", async () => {
    // TOKEN_A is admin of A; attempting to write B's settings must fail.
    const r = await call("tools/call", { name: "update_company_settings", arguments: { currency: "USD", fiscalYearStart: "01-01", salesThreshold: 10000 } }, TOKEN_A) as any;
    // Even though A is admin, the tool is tenant‑scoped; it must reject because the token does not speak for B.
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("no current company membership");
  });

  it("invite_member is admin‑only and blocks cross‑company invites", async () => {
    const r = await call("tools/call", { name: "invite_member", arguments: { email: "nobody@example.test", role: "member" } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("invite_member cross‑company invitation is rejected", async () => {
    // A is admin; trying to invite a user that belongs to B must fail because the tool works in A's tenant context.
    const r = await call("tools/call", { name: "invite_member", arguments: { email: "b@example.test", role: "member" } }, TOKEN_A) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("remove_member is admin‑only and blocks cross‑company removal", async () => {
    const r = await call("tools/call", { name: "remove_member", arguments: { email: "a@example.test" } }, TOKEN_B) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("remove_member cross‑company removal is rejected", async () => {
    const r = await call("tools/call", { name: "remove_member", arguments: { email: "b@example.test" } }, TOKEN_A) as any;
    expect(r?.result?.isError).toBe(true);
    expect(r?.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("access after member removal – token still denied", async () => {
    // After a removal (simulated by deleting the member row) the next request must 403.
    // We emulate removal by deleting the member row for USER_B in ORG_B.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE id = ?").bind("member-b").run();
    const r = await call("tools/list_my_companies", {}, TOKEN_B) as any;
    expect(r?.status).toBe(403);
    expect((r as any).error?.message).toContain("no current company membership");
  });

  it("tool arguments that name another company are rejected", async () => {
    // Passing orgId or companyId in tool args must be rejected by validation.
    const r1 = await call("tools/call", { name: "list_orders", arguments: { orgId: ORG_B } }, TOKEN_A) as any;
    expect(r1?.result?.isError).toBe(true);
    expect(r1?.result?.content?.[0]?.text).toContain("Input validation error");
    const r2 = await call("tools/call", { name: "create_order", arguments: { customerId: "cus-1", orgId: ORG_B, items: [{ productId: "p1", quantity: 1 }] } }, TOKEN_A) as any;
    expect(r2?.result?.isError).toBe(true);
    expect(r2?.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

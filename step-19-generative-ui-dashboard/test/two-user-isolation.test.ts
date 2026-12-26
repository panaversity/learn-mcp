import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import { forTenant } from "../src/postgres";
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
    body: { payload: { sub, orgId, aud: resource, azp: "step17-vitest", iss: issuer, scope: "sales:read sales:write" } }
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

async function callTool(name: string, args: Record<string, unknown>, asToken: string): Promise<McpResponse> {
  return call("tools/call", { name, arguments: args }, asToken);
}

function itemIds(response: McpResponse): string[] {
  const items = response.result?.structuredContent?.items as Array<{ productId: string }> | undefined;
  return (items ?? []).map((item) => item.productId);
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
  // A is an admin of Org A and a member of Org B; B is a member of Org B.
  for (const [id, orgId, userId, role] of [
    ["two-user-member-a1", ORG_A, USER_A, "admin"],
    ["two-user-member-a2", ORG_B, USER_A, "member"],
    ["two-user-member-b", ORG_B, USER_B, "member"]
  ]) {
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind(id, orgId, userId, role, now).run();
  }

  tokenAOrgA = await createToken(USER_A, ORG_A);
  tokenAOrgB = await createToken(USER_A, ORG_B);
  tokenBOrgB = await createToken(USER_B, ORG_B);
}, 60_000);

afterAll(async () => {
  // Only the import tables grant DELETE to the connector role. event_outbox
  // and company_settings are append/upsert-only by design, so their test rows
  // stay under these test org IDs; every assertion is scoped to this run.
  const connectionString = env.HYPERDRIVE.connectionString;
  for (const orgId of [ORG_A, ORG_B]) {
    await forTenant({ orgId }, connectionString, async (client) => {
      await client.query("DELETE FROM public.import_rows WHERE org_id = $1", [orgId]);
      await client.query("DELETE FROM public.imports WHERE org_id = $1", [orgId]);
    });
  }
}, 60_000);

describe("two-user isolation over MCP", () => {
  it("keeps each user's draft private, even for the same user in another company", async () => {
    const added = await callTool("add_to_draft", { productId: "iso-product-a", quantity: 2, customerId: "iso-customer-a" }, tokenAOrgA);
    expect(added.result?.isError).toBeFalsy();
    expect(itemIds(added)).toEqual(["iso-product-a"]);

    const otherUser = await callTool("view_draft", {}, tokenBOrgB);
    expect(itemIds(otherUser)).toEqual([]);

    const sameUserOtherCompany = await callTool("view_draft", {}, tokenAOrgB);
    expect(itemIds(sameUserOtherCompany)).toEqual([]);

    const bAdded = await callTool("add_to_draft", { productId: "iso-product-b", quantity: 1 }, tokenBOrgB);
    expect(bAdded.result?.isError).toBeFalsy();

    expect(itemIds(await callTool("view_draft", {}, tokenAOrgA))).toEqual(["iso-product-a"]);
    expect(itemIds(await callTool("view_draft", {}, tokenBOrgB))).toEqual(["iso-product-b"]);
  });

  it("keeps company settings private to the company", { timeout: 60_000 }, async () => {
    const updated = await callTool(
      "update_company_settings",
      { currency: "CAD", fiscalYearStart: "04-01", salesThreshold: 50_000 },
      tokenAOrgA
    );
    expect(updated.result?.isError).toBeFalsy();
    expect(updated.result?.structuredContent?.currency).toBe("CAD");

    const aRead = await callTool("get_company_settings", {}, tokenAOrgA);
    expect(aRead.result?.structuredContent?.currency).toBe("CAD");

    const bRead = await callTool("get_company_settings", {}, tokenBOrgB);
    expect(bRead.result?.structuredContent?.configured).toBe(false);
    expect(bRead.result?.structuredContent?.currency).not.toBe("CAD");
  });

  it("shows an import only to the user who started it, in that company", { timeout: 60_000 }, async () => {
    const csv = "order_date,customer_email,product_name,quantity,unit_price\n2025-02-01,iso@example.test,Iso Widget,1,9.99";
    const started = await callTool("bulk_import_orders", { csv, fileName: "iso.csv" }, tokenAOrgA);
    expect(started.result?.isError).toBeFalsy();
    const importId = String(started.result?.structuredContent?.importId);
    expect(importId).toMatch(/^imp_/);

    const aStatus = await callTool("get_import_status", { importId }, tokenAOrgA);
    expect(aStatus.result?.isError).toBeFalsy();
    expect(aStatus.result?.structuredContent?.importId).toBe(importId);

    const otherUser = await callTool("get_import_status", { importId }, tokenBOrgB);
    expect(otherUser.result?.isError).toBe(true);
    expect(otherUser.result?.content?.[0]?.text).toContain("was not found");

    const sameUserOtherCompany = await callTool("get_import_status", { importId }, tokenAOrgB);
    expect(sameUserOtherCompany.result?.isError).toBe(true);
  });

  it("keeps events private to the company", { timeout: 60_000 }, async () => {
    const emitted = await callTool("emit_demo_event", { event: "order.created" }, tokenAOrgA);
    expect(emitted.result?.isError).toBeFalsy();
    const eventId = String(emitted.result?.structuredContent?.eventId);

    const aEvents = await callTool("list_recent_events", { limit: 50 }, tokenAOrgA);
    const aIds = (aEvents.result?.structuredContent?.events as Array<{ eventId: string }> | undefined)?.map((event) => event.eventId);
    expect(aIds).toContain(eventId);

    const bEvents = await callTool("list_recent_events", { limit: 50 }, tokenBOrgB);
    const bIds = (bEvents.result?.structuredContent?.events as Array<{ eventId: string }> | undefined)?.map((event) => event.eventId);
    expect(bIds).not.toContain(eventId);
  });
});

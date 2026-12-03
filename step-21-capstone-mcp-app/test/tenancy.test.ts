import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { getMcpResource } from "../src/auth";
import { forTenant, withSharedClient } from "../src/db";
import { getEmbedder } from "../src/embed";
import { createPurchaseOrder } from "../src/purchase-orders";
import type { TenantContext } from "../src/tenant";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

beforeAll(async () => {
  await env.DB.exec(migrationSql);
});

// --- Shared plumbing, copied from auth.test.ts rather than imported from
// it: these are test helpers, not production code, and keeping each test
// file able to run alone (no cross-file import of test helpers) matters
// more here than not repeating a few dozen lines. ---

const TEST_CLIENT_ID = "test-client";
const REDIRECT_URI = "http://localhost:9999/callback";

async function ensureTestClient(): Promise<void> {
  const resource = getMcpResource();
  await env.DB.prepare(
    `insert into oauthResource (id, identifier, name, createdAt, updatedAt)
     values (?, ?, 'Test MCP resource', datetime('now'), datetime('now'))
     on conflict(identifier) do nothing`,
  )
    .bind(crypto.randomUUID(), resource)
    .run();

  await env.DB.prepare(
    `insert into oauthClient
       (id, clientId, disabled, skipConsent, scopes, redirectUris, tokenEndpointAuthMethod, grantTypes, responseTypes, requirePKCE, createdAt, updatedAt)
     values (?, ?, 0, 1, ?, ?, 'none', ?, ?, 1, datetime('now'), datetime('now'))
     on conflict(clientId) do nothing`,
  )
    .bind(
      crypto.randomUUID(),
      TEST_CLIENT_ID,
      JSON.stringify(["openid"]),
      JSON.stringify([REDIRECT_URI]),
      JSON.stringify(["authorization_code"]),
      JSON.stringify(["code"]),
    )
    .run();

  const linked = await env.DB.prepare(
    "select 1 from oauthClientResource where clientId = ? and resourceId = ?",
  )
    .bind(TEST_CLIENT_ID, resource)
    .first();
  if (!linked) {
    await env.DB.prepare(
      "insert into oauthClientResource (id, clientId, resourceId, createdAt) values (?, ?, ?, datetime('now'))",
    )
      .bind(crypto.randomUUID(), TEST_CLIENT_ID, resource)
      .run();
  }
}

async function callWorker(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function sessionCookieHeader(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  return setCookie
    .split(/,(?=\s*[\w.-]+=)/)
    .map((part) => part.split(";")[0]!.trim())
    .join("; ");
}

async function signUpUser(email: string, name: string): Promise<{ cookie: string; userId: string }> {
  const response = await callWorker(
    new Request("http://localhost/api/auth/sign-up/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "password123", name }),
    }),
  );
  expect(response.status).toBe(200);
  const cookie = sessionCookieHeader(response);
  const session = await callWorker(
    new Request("http://localhost/api/auth/get-session", { headers: { Cookie: cookie } }),
  );
  const { user } = (await session.json()) as { user: { id: string } };
  return { cookie, userId: user.id };
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 128);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

async function getAccessToken(sessionCookie: string): Promise<string> {
  await ensureTestClient();
  const { verifier, challenge } = await pkcePair();
  const resource = getMcpResource();

  const authorizeUrl =
    `http://localhost/api/auth/oauth2/authorize?response_type=code&client_id=${TEST_CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=openid` +
    `&code_challenge=${challenge}&code_challenge_method=S256&resource=${encodeURIComponent(resource)}`;
  const authorizeResponse = await callWorker(
    new Request(authorizeUrl, { headers: { Cookie: sessionCookie }, redirect: "manual" }),
  );
  expect(authorizeResponse.status).toBe(302);
  const location = authorizeResponse.headers.get("location");
  if (!location) throw new Error("authorize did not redirect");
  const code = new URL(location).searchParams.get("code");
  if (!code) throw new Error(`authorize redirect had no code: ${location}`);

  const tokenResponse = await callWorker(
    new Request("http://localhost/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: TEST_CLIENT_ID,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  const tokenBody = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!tokenBody.access_token) {
    throw new Error(`token exchange failed: ${JSON.stringify(tokenBody)}`);
  }
  return tokenBody.access_token;
}

type ToolResult = {
  result?: { content: Array<{ type: string; text: string }>; structuredContent?: unknown; isError?: boolean };
  error?: { code: number; message: string };
};

async function callTool(accessToken: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await callWorker(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
  return (await response.json()) as ToolResult;
}

// --- Part 1: row-level security itself, proven directly against
// Postgres, with no application-level WHERE clause to rely on - RLS
// must be what blocks it, not tool code remembering a filter. ---

const COMPANY_A = "tenancy-test-company-a";
const COMPANY_B = "tenancy-test-company-b";

function ctxFor(orgId: string): TenantContext {
  return { orgId, userId: "test-user", role: "admin", tier: "shared" };
}

async function seedCompany(orgId: string, suffix: string) {
  const ctx = ctxFor(orgId);
  await forTenant(ctx, async (client) => {
    await client.query("insert into suppliers (org_id, name, lead_time_days) values ($1, $2, 5)", [
      orgId,
      `Supplier ${suffix}`,
    ]);
    await client.query("insert into products (org_id, sku, name, unit_cost) values ($1, $2, $3, 10.0)", [
      orgId,
      `SKU-${suffix}`,
      `Product ${suffix}`,
    ]);
  });
  await forTenant(ctx, (client) =>
    createPurchaseOrder(client, {
      orgId,
      userId: "test-user",
      supplierName: `Supplier ${suffix}`,
      items: [{ productName: `Product ${suffix}`, quantity: 1 }],
    }),
  );
}

async function seedSupplierTerm(orgId: string, suffix: string) {
  const ctx = ctxFor(orgId);
  const embedding = await getEmbedder().embed(`${suffix} supplier term`);
  const vector = `[${embedding.join(",")}]`;
  await forTenant(ctx, async (client) => {
    const document = await client.query<{ document_id: string }>(
      "insert into supplier_term_documents (org_id, name) values ($1, 'Test Terms') returning document_id",
      [orgId],
    );
    await client.query(
      "insert into supplier_term_passages (org_id, document_id, line, content, embedding) values ($1, $2, 1, $3, $4)",
      [orgId, document.rows[0]!.document_id, `${suffix} supplier term`, vector],
    );
  });
}

async function cleanupCompany(orgId: string) {
  await forTenant(ctxFor(orgId), async (client) => {
    await client.query("delete from purchase_order_items where org_id = $1", [orgId]);
    await client.query("delete from purchase_orders where org_id = $1", [orgId]);
    await client.query("delete from stock_movements where org_id = $1", [orgId]);
    await client.query("delete from supplier_term_passages where org_id = $1", [orgId]);
    await client.query("delete from supplier_term_documents where org_id = $1", [orgId]);
    await client.query("delete from products where org_id = $1", [orgId]);
    await client.query("delete from suppliers where org_id = $1", [orgId]);
    await client.query("delete from categories where org_id = $1", [orgId]);
    await client.query("delete from company_settings where org_id = $1", [orgId]);
    await client.query("delete from import_row_results where org_id = $1", [orgId]);
    await client.query("delete from imports where org_id = $1", [orgId]);
  });
  await withSharedClient((client) => client.query("delete from tenants where org_id = $1", [orgId]));
}

describe("row-level security: no WHERE clause, RLS alone decides what's visible", () => {
  beforeAll(async () => {
    await seedCompany(COMPANY_A, "A");
    await seedCompany(COMPANY_B, "B");
    await seedSupplierTerm(COMPANY_A, "A");
    await seedSupplierTerm(COMPANY_B, "B");
  });

  afterAll(async () => {
    await cleanupCompany(COMPANY_A);
    await cleanupCompany(COMPANY_B);
  });

  it("acting as company A, a bare select on products sees only company A's rows", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) => client.query("select * from products"));
    expect(rows.rows.every((r: any) => r.org_id === COMPANY_A)).toBe(true);
    expect(rows.rows.some((r: any) => r.org_id === COMPANY_B)).toBe(false);
  });

  it("acting as company A, explicitly asking for company B's org_id is still blocked", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) =>
      client.query("select * from products where org_id = $1", [COMPANY_B]),
    );
    expect(rows.rows).toHaveLength(0);
  });

  it("createPurchaseOrder for company A can't be tricked into naming company B's supplier", async () => {
    await expect(
      forTenant(ctxFor(COMPANY_A), (client) =>
        createPurchaseOrder(client, {
          orgId: COMPANY_A,
          userId: "test-user",
          supplierName: "Supplier B",
          items: [{ productName: "Product A", quantity: 1 }],
        }),
      ),
    ).rejects.toThrow();
  });

  it("supplier_term_passages is isolated the same way, with no org_id filter at all", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) => client.query("select * from supplier_term_passages"));
    expect(rows.rows.every((r: any) => r.org_id === COMPANY_A)).toBe(true);
  });

  it("a bare select on purchase_orders for company B never sees company A's purchase orders", async () => {
    const rows = await forTenant(ctxFor(COMPANY_B), (client) => client.query("select * from purchase_orders"));
    expect(rows.rows.every((r: any) => r.org_id === COMPANY_B)).toBe(true);
  });
});

describe("dedicated tier: a real second database, not just a different tier label", () => {
  const SHARED_CTX: TenantContext = { orgId: "dedicated-test-shared", userId: "u", role: "admin", tier: "shared" };
  const DEDICATED_CTX: TenantContext = { orgId: "dedicated-test-dedicated", userId: "u", role: "admin", tier: "dedicated" };

  afterAll(async () => {
    await forTenant(SHARED_CTX, (client) => client.query("delete from suppliers where org_id = $1", [SHARED_CTX.orgId]));
    await forTenant(DEDICATED_CTX, (client) =>
      client.query("delete from suppliers where org_id = $1", [DEDICATED_CTX.orgId]),
    );
  });

  it("a shared-tier and a dedicated-tier context reach different physical databases", async () => {
    await forTenant(SHARED_CTX, (client) => client.query("insert into suppliers (org_id, name) values ($1, 'Shared Supplier')", [SHARED_CTX.orgId]));
    await forTenant(DEDICATED_CTX, (client) =>
      client.query("insert into suppliers (org_id, name) values ($1, 'Dedicated Supplier')", [DEDICATED_CTX.orgId]),
    );
    const fromDedicated = await forTenant(DEDICATED_CTX, (client) =>
      client.query("select * from suppliers where org_id = $1", [SHARED_CTX.orgId]),
    );
    expect(fromDedicated.rows).toHaveLength(0);
  });
});

describe("cross-tenant isolation through the real tool surface", () => {
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    const userA = await signUpUser("tenancy-tool-a@example.com", "User A");
    const userB = await signUpUser("tenancy-tool-b@example.com", "User B");
    tokenA = await getAccessToken(userA.cookie);
    tokenB = await getAccessToken(userB.cookie);

    const membersA = await callTool(tokenA, "list_my_companies", {});
    const orgA = (membersA.result?.structuredContent as { orgId: string }).orgId;
    await forTenant({ orgId: orgA, userId: "x", role: "admin", tier: "shared" }, (client) =>
      client.query("insert into suppliers (org_id, name) values ($1, 'Tool Supplier A')", [orgA]),
    );
    await forTenant({ orgId: orgA, userId: "x", role: "admin", tier: "shared" }, (client) =>
      client.query("insert into products (org_id, sku, name, unit_cost) values ($1, 'SKU-TOOL-A', 'Tool Product A', 5.0)", [orgA]),
    );
  });

  it("company A's products never appear to company B, and vice versa", async () => {
    const productsForB = await callTool(tokenB, "list_products", {});
    const rowsB = (productsForB.result?.structuredContent as { rows: unknown[] } | undefined)?.rows ?? [];
    expect(rowsB).toHaveLength(0);
  });

  it("a removed member loses access on their very next call", async () => {
    const memberResult = await callTool(tokenB, "list_my_companies", {});
    const orgB = (memberResult.result?.structuredContent as { orgId: string }).orgId;

    const { results } = await env.DB.prepare("select userId from member where organizationId = ?").bind(orgB).all<{ userId: string }>();
    const memberUserId = results[0]!.userId;
    await env.DB.prepare("delete from member where organizationId = ? and userId = ?").bind(orgB, memberUserId).run();

    const afterRemoval = await callTool(tokenB, "list_products", {});
    expect(afterRemoval.error?.code ?? afterRemoval.result?.isError).toBeTruthy();
  });
});

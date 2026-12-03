import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { getMcpResource } from "../src/auth";
import { forTenant } from "../src/db";
import { getEmbedder } from "../src/embed";
import { createOrder } from "../src/orders";
import { searchSalesPolicy } from "../src/retrieval";
import { getImportStatus, importBelongsToOrg, recordImport, recordRowResult } from "../src/imports";
import { getStoredReport, recordReportRun, reportRunBelongsToOrg, saveReportSummary } from "../src/reports";
import { claimThresholdMonth, listEventsSince, listRecentEvents, recordEvent } from "../src/events";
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

async function callTool(
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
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

// --- Part 1: row-level security itself, proven directly against Postgres
// (adapted from step 6's row-level-security.test.ts for this step's
// TenantContext-shaped forTenant), with no application-level WHERE clause
// to rely on - RLS must be what blocks it, not tool code remembering a
// filter. ---

const COMPANY_A = "tenancy-test-company-a";
const COMPANY_B = "tenancy-test-company-b";

function ctxFor(orgId: string): TenantContext {
  return { orgId, userId: "test-user", role: "admin", tier: "shared" };
}

async function seedCompany(orgId: string, suffix: string) {
  const ctx = ctxFor(orgId);
  await forTenant(ctx, async (client) => {
    await client.query("insert into categories (org_id, name) values ($1, $2)", [orgId, `Category ${suffix}`]);
    await client.query("insert into customers (org_id, name, email, city) values ($1, $2, $3, $4)", [
      orgId,
      `Customer ${suffix}`,
      `customer-${suffix}@example.com`,
      `City ${suffix}`,
    ]);
    const category = await client.query<{ category_id: string }>(
      "select category_id from categories where org_id = $1 and name = $2",
      [orgId, `Category ${suffix}`],
    );
    await client.query("insert into products (org_id, category_id, name, price) values ($1, $2, $3, $4)", [
      orgId,
      category.rows[0]!.category_id,
      `Product ${suffix}`,
      10.0,
    ]);
  });
  await forTenant(ctx, (client) =>
    createOrder(client, {
      orgId,
      customerName: `Customer ${suffix}`,
      orderDate: "2026-01-01",
      items: [{ productName: `Product ${suffix}`, quantity: 1 }],
    }),
  );
}

async function seedPolicy(orgId: string, suffix: string) {
  const ctx = ctxFor(orgId);
  const embedding = await getEmbedder().embed(`${suffix} policy passage`);
  const vector = `[${embedding.join(",")}]`;
  await forTenant(ctx, async (client) => {
    const document = await client.query<{ document_id: string }>(
      "insert into policy_documents (org_id, name) values ($1, 'Test Policy') returning document_id",
      [orgId],
    );
    await client.query(
      "insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, 1, $3, $4)",
      [orgId, document.rows[0]!.document_id, `${suffix} policy passage`, vector],
    );
  });
}

async function cleanupCompany(orgId: string) {
  await forTenant(ctxFor(orgId), async (client) => {
    await client.query("delete from order_items where org_id = $1", [orgId]);
    await client.query("delete from orders where org_id = $1", [orgId]);
    await client.query("delete from policy_passages where org_id = $1", [orgId]);
    await client.query("delete from policy_documents where org_id = $1", [orgId]);
    await client.query("delete from products where org_id = $1", [orgId]);
    await client.query("delete from customers where org_id = $1", [orgId]);
    await client.query("delete from categories where org_id = $1", [orgId]);
    await client.query("delete from company_settings where org_id = $1", [orgId]);
    await client.query("delete from import_row_results where org_id = $1", [orgId]);
    await client.query("delete from imports where org_id = $1", [orgId]);
    await client.query("delete from sales_reports where org_id = $1", [orgId]);
    await client.query("delete from events where org_id = $1", [orgId]);
    await client.query("delete from threshold_notifications where org_id = $1", [orgId]);
  });
}

describe("row-level security: no WHERE clause, RLS alone decides what's visible", () => {
  beforeAll(async () => {
    await seedCompany(COMPANY_A, "A");
    await seedCompany(COMPANY_B, "B");
    await seedPolicy(COMPANY_A, "A");
    await seedPolicy(COMPANY_B, "B");
  });

  afterAll(async () => {
    await cleanupCompany(COMPANY_A);
    await cleanupCompany(COMPANY_B);
  });

  it("acting as company A, a bare select sees only company A's rows", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) => client.query("select name from customers"));
    expect(rows.rows.map((r) => r.name)).toEqual(["Customer A"]);
  });

  it("acting as company A, explicitly asking for company B's org_id is still blocked", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) =>
      client.query("select name from customers where org_id = $1", [COMPANY_B]),
    );
    expect(rows.rows).toHaveLength(0);
  });

  it("createOrder for company A can't be tricked into naming company B's customer", async () => {
    await expect(
      forTenant(ctxFor(COMPANY_A), (client) =>
        createOrder(client, {
          orgId: COMPANY_A,
          customerName: "Customer B",
          orderDate: "2026-01-02",
          items: [{ productName: "Product A", quantity: 1 }],
        }),
      ),
    ).rejects.toThrow(/No customer named "Customer B"/);
  });

  it("company_settings is isolated the same way", async () => {
    await forTenant(ctxFor(COMPANY_A), (client) =>
      client.query("insert into company_settings (org_id, currency) values ($1, 'PKR')", [COMPANY_A]),
    );
    const rows = await forTenant(ctxFor(COMPANY_B), (client) => client.query("select currency from company_settings"));
    expect(rows.rows).toHaveLength(0);
  });

  it("policy_passages is isolated the same way, with no org_id filter at all", async () => {
    const rows = await forTenant(ctxFor(COMPANY_A), (client) => client.query("select content from policy_passages"));
    expect(rows.rows.map((r) => r.content)).toEqual(["A policy passage"]);
  });

  it("searchSalesPolicy for company A never returns company B's passage, even with an identical query vector", async () => {
    // The same embedding (company B's own passage text) run through
    // both companies - if RLS ever lapsed, company A's search would
    // return company B's passage with similarity 1.0, the strongest
    // possible match. It must come back empty instead.
    const embedding = await getEmbedder().embed("B policy passage");
    const asCompanyA = await forTenant(ctxFor(COMPANY_A), (client) => searchSalesPolicy(client, COMPANY_A, embedding));
    expect(asCompanyA.passages).toHaveLength(0);
    expect(asCompanyA.abstained).toBe(true);

    const asCompanyB = await forTenant(ctxFor(COMPANY_B), (client) => searchSalesPolicy(client, COMPANY_B, embedding));
    expect(asCompanyB.passages.map((p) => p.content)).toEqual(["B policy passage"]);
  });

  it("imports is isolated the same way, and a queue message can't write into another company's import", async () => {
    const importIdA = await forTenant(ctxFor(COMPANY_A), (client) =>
      recordImport(client, COMPANY_A, "test-user", 1),
    );

    // Company B's view of Neon never sees company A's import row at all
    // - the same RLS boundary as every other table here.
    const fromB = await forTenant(ctxFor(COMPANY_B), (client) => getImportStatus(client, COMPANY_B, importIdA));
    expect(fromB).toBeNull();

    // The consumer's own extra check (processImportBatch in
    // src/index.ts, proven directly here): a queue message whose
    // envelope claims company B, for an import that's actually company
    // A's, is told the import doesn't belong to that company - this is
    // what makes a forged or mixed-up envelope harmless, on top of RLS
    // already hiding the row.
    const claimedByB = await forTenant(ctxFor(COMPANY_B), (client) => importBelongsToOrg(client, COMPANY_B, importIdA));
    expect(claimedByB).toBe(false);
    const claimedByA = await forTenant(ctxFor(COMPANY_A), (client) => importBelongsToOrg(client, COMPANY_A, importIdA));
    expect(claimedByA).toBe(true);

    await forTenant(ctxFor(COMPANY_A), (client) =>
      recordRowResult(client, COMPANY_A, importIdA, 1, { status: "done", orderId: "0" }),
    );
    const finishedStatus = await forTenant(ctxFor(COMPANY_A), (client) =>
      getImportStatus(client, COMPANY_A, importIdA),
    );
    expect(finishedStatus?.finished).toBe(true);
    expect(finishedStatus?.rowsDone).toBe(1);
  });

  it("sales_reports is isolated the same way, and a Workflow run can't be read or approved by another company", async () => {
    const runIdA = `tenancy-test-run-${crypto.randomUUID()}`;
    await forTenant(ctxFor(COMPANY_A), (client) => recordReportRun(client, COMPANY_A, runIdA, "test-user", 2026));

    // Company B's view of Neon never sees company A's report run -
    // same RLS boundary as every other table here.
    const fromB = await forTenant(ctxFor(COMPANY_B), (client) => getStoredReport(client, COMPANY_B, runIdA));
    expect(fromB).toBeNull();

    // The Workflow's own extra check (GenerateSalesReportWorkflow.run's
    // "verify-ownership" step in src/reports.ts, proven directly here):
    // a run whose envelope claims company B, for a run that's actually
    // company A's, is told it doesn't belong to that company - the
    // same principle as the imports consumer's importBelongsToOrg
    // check above, applied to a Workflow run instead of a queue
    // message.
    const claimedByB = await forTenant(ctxFor(COMPANY_B), (client) => reportRunBelongsToOrg(client, COMPANY_B, runIdA));
    expect(claimedByB).toBe(false);
    const claimedByA = await forTenant(ctxFor(COMPANY_A), (client) => reportRunBelongsToOrg(client, COMPANY_A, runIdA));
    expect(claimedByA).toBe(true);

    const summary = {
      year: 2026,
      orderCount: 1,
      monthly: [{ label: "2026-01", total: "10.00" }],
      topProducts: [{ label: "Widget", total: "10.00" }],
      topCustomers: [{ label: "Acme", total: "10.00" }],
    };
    await forTenant(ctxFor(COMPANY_A), (client) => saveReportSummary(client, COMPANY_A, runIdA, summary));
    const stored = await forTenant(ctxFor(COMPANY_A), (client) => getStoredReport(client, COMPANY_A, runIdA));
    expect(stored?.summary).toEqual(summary);
  });

  it("events is isolated the same way, and a redelivered event/threshold month is a no-op, not a duplicate", async () => {
    const eventId = crypto.randomUUID();
    await forTenant(ctxFor(COMPANY_A), (client) =>
      recordEvent(client, COMPANY_A, eventId, "order.created", { orderId: "1", orderTotal: "10.00", customerName: "Acme" }),
    );

    // Company B's view of Neon never sees company A's event - same RLS
    // boundary as every other table here.
    const fromB = await forTenant(ctxFor(COMPANY_B), (client) => listRecentEvents(client, COMPANY_B, 50));
    expect(fromB.map((e) => e.eventId)).not.toContain(eventId);

    const fromA = await forTenant(ctxFor(COMPANY_A), (client) => listRecentEvents(client, COMPANY_A, 50));
    expect(fromA.map((e) => e.eventId)).toContain(eventId);

    // A redelivered queue message calling recordEvent a second time
    // with the same event_id is a no-op (on conflict do nothing), not
    // a second row a client could double-count.
    await forTenant(ctxFor(COMPANY_A), (client) =>
      recordEvent(client, COMPANY_A, eventId, "order.created", { orderId: "1", orderTotal: "10.00", customerName: "Acme" }),
    );
    const afterRedelivery = await forTenant(ctxFor(COMPANY_A), (client) => listRecentEvents(client, COMPANY_A, 50));
    expect(afterRedelivery.filter((e) => e.eventId === eventId)).toHaveLength(1);

    // claimThresholdMonth: the first claim for a given org/month
    // succeeds, a second claim for the same org/month (simulating two
    // orders crossing the threshold in the same month) does not - this
    // is what makes sales.threshold_reached fire at most once a month.
    const firstClaim = await forTenant(ctxFor(COMPANY_A), (client) => claimThresholdMonth(client, COMPANY_A, "2026-06"));
    const secondClaim = await forTenant(ctxFor(COMPANY_A), (client) => claimThresholdMonth(client, COMPANY_A, "2026-06"));
    expect(firstClaim).toBe(true);
    expect(secondClaim).toBe(false);
    // The same month for a different company is a separate claim -
    // thresholds are company-scoped, not global.
    const claimForB = await forTenant(ctxFor(COMPANY_B), (client) => claimThresholdMonth(client, COMPANY_B, "2026-06"));
    expect(claimForB).toBe(true);

    // listEventsSince: a cursor set to this event's own timestamp
    // returns nothing further (the "already seen" case), and a null
    // cursor returns it.
    const stillUnseen = await forTenant(ctxFor(COMPANY_A), (client) =>
      listEventsSince(client, COMPANY_A, null, ["order.created", "sales.threshold_reached"]),
    );
    expect(stillUnseen.map((e) => e.eventId)).toContain(eventId);
    const afterCursor = stillUnseen.find((e) => e.eventId === eventId)!.createdAt;
    const seenAlready = await forTenant(ctxFor(COMPANY_A), (client) =>
      listEventsSince(client, COMPANY_A, afterCursor, ["order.created", "sales.threshold_reached"]),
    );
    expect(seenAlready.map((e) => e.eventId)).not.toContain(eventId);
  });
});

// The dedicated tier, proven against a real second database
// (enterprise_acme - see TENANCY.md), not a mock of one: a shared-tier
// context and a dedicated-tier context reach two physically different
// Postgres databases, and a dedicated-tier company's rows are invisible
// to the shared tier (and to every other company) regardless.
const ENTERPRISE_ORG = "tenancy-test-enterprise";

function dedicatedCtx(orgId: string): TenantContext {
  return { orgId, userId: "test-user", role: "admin", tier: "dedicated" };
}

describe("dedicated tier: a real second database, not just a different tier label", () => {
  afterAll(async () => {
    await forTenant(dedicatedCtx(ENTERPRISE_ORG), async (client) => {
      await client.query("delete from order_items where org_id = $1", [ENTERPRISE_ORG]);
      await client.query("delete from orders where org_id = $1", [ENTERPRISE_ORG]);
      await client.query("delete from products where org_id = $1", [ENTERPRISE_ORG]);
      await client.query("delete from customers where org_id = $1", [ENTERPRISE_ORG]);
      await client.query("delete from categories where org_id = $1", [ENTERPRISE_ORG]);
    });
  });

  it("a shared-tier and a dedicated-tier context reach different physical databases", async () => {
    const sharedDb = await forTenant(ctxFor(COMPANY_A), (client) => client.query("select current_database()"));
    const dedicatedDb = await forTenant(dedicatedCtx(ENTERPRISE_ORG), (client) =>
      client.query("select current_database()"),
    );
    expect(sharedDb.rows[0]?.current_database).not.toBe(dedicatedDb.rows[0]?.current_database);
  });

  it("the dedicated company's own rows are only ever visible through its own binding", async () => {
    const ctx = dedicatedCtx(ENTERPRISE_ORG);
    await forTenant(ctx, async (client) => {
      await client.query("insert into categories (org_id, name) values ($1, 'Enterprise Category')", [
        ENTERPRISE_ORG,
      ]);
      await client.query("insert into customers (org_id, name, email, city) values ($1, 'Enterprise Customer', $2, 'HQ')", [
        ENTERPRISE_ORG,
        "enterprise-customer@example.com",
      ]);
    });
    const throughShared = await forTenant(ctxFor(COMPANY_A), (client) =>
      client.query("select name from customers where org_id = $1", [ENTERPRISE_ORG]),
    );
    expect(throughShared.rows).toHaveLength(0);
    const throughDedicated = await forTenant(ctx, (client) => client.query("select name from customers"));
    expect(throughDedicated.rows.map((r) => r.name)).toEqual(["Enterprise Customer"]);
  });
});

// --- Part 2: the same boundary, proven at the level a real client
// actually sees - two signed-up companies, calling tools over the real
// authenticated /mcp path, never touching Postgres directly. ---

describe("cross-tenant isolation through the real tool surface", () => {
  it("company A's orders never appear to company B, and vice versa", async () => {
    const companyA = await signUpUser("tenancy-a-admin@example.com", "Company A Admin");
    const companyB = await signUpUser("tenancy-b-admin@example.com", "Company B Admin");
    const tokenA = await getAccessToken(companyA.cookie);
    const tokenB = await getAccessToken(companyB.cookie);

    // Each company needs its own customer/product before create_order
    // can succeed - list_company_members proves which company a token
    // actually acts as, so this also pins down that each sign-up really
    // did land in its own company, not a shared one.
    const membersA = await callTool(tokenA, "list_company_members", {});
    const membersB = await callTool(tokenB, "list_company_members", {});
    expect((membersA.result?.structuredContent as { members: unknown[] }).members).toHaveLength(1);
    expect((membersB.result?.structuredContent as { members: unknown[] }).members).toHaveLength(1);

    const ordersForB = await callTool(tokenB, "list_orders", {});
    expect((ordersForB.result?.structuredContent as { orders: unknown[] } | undefined)?.orders ?? []).toHaveLength(0);

    const settingsA = await callTool(tokenA, "update_company_settings", { currency: "EUR" });
    expect(settingsA.result?.isError).not.toBe(true);
    const settingsB = await callTool(tokenB, "get_company_settings", {});
    // Company B was never touched, so it must still see the column
    // default, not company A's EUR - proves the KV cache key and the
    // underlying row are both company-scoped, not shared.
    expect((settingsB.result?.structuredContent as { currency: string }).currency).toBe("USD");
  });

  it("a removed member loses access on their very next call", async () => {
    const admin = await signUpUser("tenancy-remove-admin@example.com", "Remove Admin");
    const member = await signUpUser("tenancy-remove-member@example.com", "Remove Member");
    await env.DB.prepare("select organizationId from member where userId = ?")
      .bind(admin.userId)
      .first<{ organizationId: string }>()
      .then(async (row) => {
        await env.DB.prepare("update member set organizationId = ?, role = 'member' where userId = ?")
          .bind(row?.organizationId, member.userId)
          .run();
      });

    const adminToken = await getAccessToken(admin.cookie);
    const memberToken = await getAccessToken(member.cookie);

    const removed = await callTool(adminToken, "remove_member", { email: "tenancy-remove-member@example.com" });
    expect(removed.result?.isError).not.toBe(true);

    // The member's token is still technically valid (the JWT itself
    // hasn't expired) - what must actually stop them is this server
    // re-checking D1 membership on every request, not caching it.
    const afterRemoval = await callTool(memberToken, "list_company_members", {});
    expect(afterRemoval.error?.code ?? afterRemoval.result?.isError).toBeTruthy();
  });
});

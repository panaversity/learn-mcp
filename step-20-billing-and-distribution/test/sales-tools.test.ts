import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import { forTenant } from "../src/postgres";
import {
  NORMALIZED_SUMMARY_SQL,
  SUMMARY_BACKED_QUESTIONS,
  decodeOrderCursor,
  encodeOrderCursor
} from "../src/sales-queries";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

type McpResponse = {
  result?: {
    tools?: Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    events?: Array<{
      name?: string;
      delivery?: string[];
      inputSchema?: Record<string, unknown>;
      payloadSchema?: Record<string, unknown>;
    }>;
    cursor?: string | null;
    truncated?: boolean;
    hasMore?: boolean;
    nextPollMs?: number;
  };
  error?: { code?: number; message?: string };
};

const userId = "step6-tools-test-user";
const adminUserId = "step6-tools-test-admin";
const orgId = "step6-tools-test-company";
let token = "";
let adminToken = "";
let readOnlyToken = "";
let noScopeToken = "";
let otherAudienceToken = "";
let expiredToken = "";
let otherIssuerToken = "";

async function createToken(forUserId: string, forOrgId: string, extraClaims: Record<string, unknown> = {}): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: {
      payload: {
        sub: forUserId,
        iss: issuer,
        aud: resource,
        azp: "step6-vitest-client",
        orgId: forOrgId,
        scope: "sales:read sales:write",
        ...extraClaims
      }
    }
  });
  return signed.token;
}

function mcpRequest(method: string, params: Record<string, unknown>, asToken: string): Request {
  return new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${asToken}`
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params })
  });
}

async function call(method: string, params: Record<string, unknown> = {}, asToken: string = token): Promise<McpResponse> {
  const response = await exports.default.fetch(mcpRequest(method, params, asToken));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

async function callRaw(method: string, params: Record<string, unknown>, asToken: string): Promise<{ status: number; headers: Headers; text: string }> {
  const response = await exports.default.fetch(mcpRequest(method, params, asToken));
  return { status: response.status, headers: response.headers, text: await response.text() };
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
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(userId, "Step 6 Tool Tester", "step6-tools-test@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Step 6 Tool Test Company", "step6-tools-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("step6-tools-test-member", orgId, userId, "member", now).run();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(adminUserId, "Step 6 Tool Admin", "step6-tools-admin@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("step6-tools-test-admin-member", orgId, adminUserId, "admin", now).run();
  token = await createToken(userId, orgId);
  adminToken = await createToken(adminUserId, orgId);
  readOnlyToken = await createToken(userId, orgId, { scope: "sales:read" });
  // Omit the scope claim entirely: an empty string is an invalid token, not a token with no scopes.
  noScopeToken = await createToken(userId, orgId, { scope: undefined });
  otherAudienceToken = await createToken(userId, orgId, { aud: "https://other.example/mcp" });
  expiredToken = await createToken(userId, orgId, { exp: Math.floor(Date.now() / 1000) - 60 });
  otherIssuerToken = await createToken(userId, orgId, { iss: "https://evil.example/api/auth" });
});

describe("sales MCP tools", () => {
  it("exposes all sales tools with accurate annotations and no tenant/SQL inputs", async () => {
    const response = await call("tools/list");
    const tools = response.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "dispatch_pending_events",
      "emit_demo_event",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_event_threshold",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_kpis",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "order_form",
      "remove_member",
      "search_sales_policy",
      "set_event_threshold",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft"
    ]);
    const writeTools = new Set([
      "add_policy_document",
      "add_to_draft",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "create_order",
      "dispatch_pending_events",
      "emit_demo_event",
      "generate_sales_report",
      "invite_member",
      "remove_member",
      "set_event_threshold",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan"
    ]);
    for (const tool of tools) {
      if (writeTools.has(tool.name)) {
        expect(tool.annotations?.readOnlyHint).toBe(false);
      } else {
        expect(tool.annotations?.readOnlyHint).toBe(true);
      }
      if (tool.name === "create_order") {
        expect(tool.annotations?.destructiveHint).toBe(false);
        expect(tool.annotations?.idempotentHint).toBe(false);
      } else if (tool.name === "add_policy_document" || tool.name === "remove_member" || tool.name === "clear_draft") {
        expect(tool.annotations?.destructiveHint).toBe(true);
      }
      const properties = tool.inputSchema?.properties ?? {};
      expect(properties).not.toHaveProperty("orgId");
      expect(properties).not.toHaveProperty("companyId");
      expect(properties).not.toHaveProperty("userId");
      expect(properties).not.toHaveProperty("sql");
      expect(properties).not.toHaveProperty("unitPrice");
    }
  });

  it("answers 403 insufficient_scope when a write tool is called with only sales:read", async () => {
    const response = await callRaw("tools/call", { name: "create_order", arguments: {} }, readOnlyToken);
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toContain("insufficient_scope");
    expect(response.headers.get("www-authenticate")).toContain("sales:write");
  });

  it("still serves read tools with only sales:read", async () => {
    const response = await call("tools/call", { name: "list_my_companies", arguments: {} }, readOnlyToken);
    expect(response.result?.isError).not.toBe(true);
  });

  it("denies tools when the token has no sales scope", async () => {
    const response = await callRaw("tools/call", { name: "list_orders", arguments: {} }, noScopeToken);
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toContain("sales:read");
  });

  it("rejects a token minted for another server, an expired token and a foreign issuer with 401", async () => {
    for (const badToken of [otherAudienceToken, expiredToken, otherIssuerToken]) {
      const response = await callRaw("tools/list", {}, badToken);
      expect(response.status).toBe(401);
    }
  });

  it("keeps the database role check even when the token carries both scopes", async () => {
    const response = await call("tools/call", { name: "list_company_members", arguments: {} }, token);
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("admin");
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

  it("validates list_orders bounds, dates, and cursors without hitting Neon", async () => {
    const invalidLimit = await call("tools/call", {
      name: "list_orders",
      arguments: { limit: 100 }
    });
    expect(invalidLimit.result?.isError).toBe(true);
    expect(invalidLimit.result?.content?.[0]?.text).toContain("Input validation error");

    const reversedRange = await call("tools/call", {
      name: "list_orders",
      arguments: { fromDate: "2025-12-01", toDate: "2025-01-01" }
    });
    expect(reversedRange.result?.isError).toBe(true);
    expect(reversedRange.result?.content?.[0]?.text).toContain("fromDate must be on or before toDate");

    const badCursor = await call("tools/call", {
      name: "list_orders",
      arguments: { cursor: "not-a-valid-cursor" }
    });
    expect(badCursor.result?.isError).toBe(true);
    expect(badCursor.result?.content?.[0]?.text).toContain("Invalid pagination cursor");
  });

  it("validates get_sales_summary inputs and period rules", async () => {
    const badGroupBy = await call("tools/call", {
      name: "get_sales_summary",
      arguments: { groupBy: "region" }
    });
    expect(badGroupBy.result?.isError).toBe(true);
    expect(badGroupBy.result?.content?.[0]?.text).toContain("Input validation error");

    const mixedPeriod = await call("tools/call", {
      name: "get_sales_summary",
      arguments: { groupBy: "month", year: 2025, fromDate: "2025-01-01" }
    });
    expect(mixedPeriod.result?.isError).toBe(true);
    expect(mixedPeriod.result?.content?.[0]?.text).toContain("Specify either year or fromDate/toDate, not both.");
  });

  it("enforces strict validation on create_order before touching Neon", async () => {
    const emptyItems = await call("tools/call", {
      name: "create_order",
      arguments: { customerId: "cus-123", items: [] }
    });
    expect(emptyItems.result?.isError).toBe(true);
    expect(emptyItems.result?.content?.[0]?.text).toContain("Input validation error");

    const badQuantity = await call("tools/call", {
      name: "create_order",
      arguments: { customerId: "cus-123", items: [{ productId: "prd-123", quantity: 0 }] }
    });
    expect(badQuantity.result?.isError).toBe(true);
    expect(badQuantity.result?.content?.[0]?.text).toContain("Input validation error");

    const duplicateProduct = await call("tools/call", {
      name: "create_order",
      arguments: {
        customerId: "cus-123",
        items: [
          { productId: "prd-123", quantity: 1 },
          { productId: "prd-123", quantity: 2 }
        ]
      }
    });
    expect(duplicateProduct.result?.isError).toBe(true);
    expect(duplicateProduct.result?.content?.[0]?.text).toContain("Duplicate productId");

    const invalidCalendarDate = await call("tools/call", {
      name: "create_order",
      arguments: {
        customerId: "cus-123",
        orderedAt: "2025-02-30",
        items: [{ productId: "prd-123", quantity: 1 }]
      }
    });
    expect(invalidCalendarDate.result?.isError).toBe(true);
    expect(invalidCalendarDate.result?.content?.[0]?.text).toContain("Input validation error");

    const extraClientPrice = await call("tools/call", {
      name: "create_order",
      arguments: {
        customerId: "cus-123",
        items: [{ productId: "prd-123", quantity: 1, unitPrice: 0.01 }]
      }
    });
    expect(extraClientPrice.result?.isError).toBe(true);
    expect(extraClientPrice.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

describe("sales report tools", () => {
  async function waitForReport(
    runId: string,
    predicate: (status: string) => boolean,
    timeoutMs = 45_000
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    let last: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      const response = await call("tools/call", { name: "get_report_status", arguments: { runId } });
      last = response.result?.structuredContent ?? {};
      if (predicate(String(last.reportStatus))) return last;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Report ${runId} did not reach the expected status; last: ${JSON.stringify(last)}`);
  }

  async function cleanupReport(runId: string): Promise<void> {
    try {
      const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
      const initial = await instance.status();
      if (!["terminated", "complete", "errored"].includes(initial.status)) {
        await instance.terminate().catch(() => undefined);
        for (let attempt = 0; attempt < 20; attempt++) {
          const current = await instance.status();
          if (["terminated", "complete", "errored"].includes(current.status)) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    } catch {
      // The instance is already gone.
    }
    await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
      await client.query("DELETE FROM public.sales_reports WHERE org_id = $1 AND run_id = $2", [orgId, runId]);
    });
  }

  it("starts a report and reports its status, scoped to the company", { timeout: 60_000 }, async () => {
    const started = await call("tools/call", { name: "start_sales_report", arguments: { year: 2025 } });
    expect(started.result?.isError).toBeFalsy();
    const runId = String(started.result?.structuredContent?.runId);
    expect(runId).toMatch(/^rep_/);

    try {
      const status = await call("tools/call", { name: "get_report_status", arguments: { runId } });
      expect(status.result?.isError).toBeFalsy();
      expect(["running", "awaiting_approval"]).toContain(status.result?.structuredContent?.reportStatus);
      expect(typeof status.result?.structuredContent?.currentStep).toBe("string");
    } finally {
      await cleanupReport(runId);
    }
  });

  it("publishes a report after an admin approves it", { timeout: 120_000 }, async () => {
    const started = await call("tools/call", { name: "start_sales_report", arguments: { year: 2025 } });
    expect(started.result?.isError).toBeFalsy();
    const runId = String(started.result?.structuredContent?.runId);

    try {
      await waitForReport(runId, (status) => status === "awaiting_approval");

      const denied = await call("tools/call", { name: "approve_report", arguments: { runId } });
      expect(denied.result?.isError).toBe(true);
      expect(denied.result?.content?.[0]?.text).toContain("admin role");

      const approved = await call(
        "tools/call",
        { name: "approve_report", arguments: { runId, reason: "year-end sign-off" } },
        adminToken
      );
      expect(approved.result?.isError).toBeFalsy();
      expect(approved.result?.structuredContent?.eventSent).toBe(true);

      const published = await waitForReport(runId, (status) => status === "published");
      expect(published.summary).toBeTruthy();
      expect(published.approvedBy).toBe(adminUserId);
    } finally {
      await cleanupReport(runId);
    }
  });

  it("hides another company's run from status and approval", { timeout: 60_000 }, async () => {
    const otherOrgId = "report-tools-company-b";
    const runId = `rep_${crypto.randomUUID()}`;
    await forTenant({ orgId: otherOrgId }, env.HYPERDRIVE.connectionString, async (client) => {
      await client.query(
        `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status)
         VALUES ($1, $2, $3, 2025, 'awaiting_approval')`,
        [otherOrgId, runId, "other-company-user"]
      );
    });
    try {
      const status = await call("tools/call", { name: "get_report_status", arguments: { runId } });
      expect(status.result?.isError).toBe(true);
      expect(status.result?.content?.[0]?.text).toContain("was not found");

      const approval = await call("tools/call", { name: "approve_report", arguments: { runId } }, adminToken);
      expect(approval.result?.isError).toBe(true);
      expect(approval.result?.content?.[0]?.text).toContain("was not found");
    } finally {
      await forTenant({ orgId: otherOrgId }, env.HYPERDRIVE.connectionString, async (client) => {
        await client.query("DELETE FROM public.sales_reports WHERE org_id = $1 AND run_id = $2", [otherOrgId, runId]);
      });
    }
  });

  it("returns a uniform not-found error for an unknown run", async () => {
    const response = await call("tools/call", { name: "get_report_status", arguments: { runId: "rep_unknown" } });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("was not found");
  });

  it("rejects a year outside the allowed range", async () => {
    const response = await call("tools/call", { name: "start_sales_report", arguments: { year: 1999 } });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

describe("sales query helpers", () => {
  it("round-trips valid order cursors and rejects invalid ones", () => {
    const encoded = encodeOrderCursor({ orderedAt: "2025-11-21", orderId: "SO-00123" });
    expect(decodeOrderCursor(encoded)).toEqual({ orderedAt: "2025-11-21", orderId: "SO-00123" });
    expect(decodeOrderCursor("invalid")).toBeNull();
  });

  it("reuses normalized summary SQL in answer_business_question", () => {
    expect(SUMMARY_BACKED_QUESTIONS.monthly_revenue.sql).toContain(NORMALIZED_SUMMARY_SQL.month);
    expect(SUMMARY_BACKED_QUESTIONS.top_customers.sql).toContain(NORMALIZED_SUMMARY_SQL.customer);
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

  it("rejects a removed member's token on the next request", async () => {
    const removedUserId = "removed-user";
    const removedOrgId = "step6-tools-test-company";
    const now = Date.now();
    await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
      .bind(removedUserId, "Removed User", "removed@example.test", 1, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind("removed-member", removedOrgId, removedUserId, "member", now).run();

    const issuer = new URL("/api/auth", new URL(resource).origin).href;
    const signed = await auth.api.signJWT({
      body: { payload: { sub: removedUserId, iss: issuer, aud: resource, azp: "step7-vitest-client", scope: "sales:read sales:write", orgId: removedOrgId } }
    });

    await env.AUTH_DB.prepare("DELETE FROM member WHERE id = ?").bind("removed-member").run();

    const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
      method: "POST",
      headers: {
        host: "localhost:5173",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${signed.token}`
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    }));
    expect(response.status).toBe(403);
    const body = await response.json() as { error?: { message?: string } };
    expect(body.error?.message).toContain("no current company membership");
  });

  it("denies a demoted admin calling an admin tool", async () => {
    const adminUserId = "demoted-admin-user";
    const now = Date.now();
    await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
      .bind(adminUserId, "Demoted Admin", "demoted-admin@example.test", 1, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind("demoted-admin-member", orgId, adminUserId, "admin", now).run();

    const issuer = new URL("/api/auth", new URL(resource).origin).href;
    const signed = await auth.api.signJWT({
      body: { payload: { sub: adminUserId, iss: issuer, aud: resource, azp: "step7-vitest-client", scope: "sales:read sales:write", orgId } }
    });
    const demotedToken = signed.token;

    await env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE id = ?").bind("member", "demoted-admin-member").run();

    const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
      method: "POST",
      headers: {
        host: "localhost:5173",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${demotedToken}`
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} }
      })
    }));
    const text = await response.text();
    expect(response.status).toBe(200);
    const data = response.headers.get("content-type")?.includes("text/event-stream")
      ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
      : text;
    const parsed = JSON.parse(data!) as McpResponse;
    expect(parsed.result?.isError).toBe(true);
    expect(parsed.result?.content?.[0]?.text).toContain("requires the admin role");
  });

  it("rejects tool arguments that name another company or user", async () => {
    const cases = [
      { name: "list_orders", arguments: { orgId: "other-company" } },
      { name: "list_orders", arguments: { userId: "other-user" } },
      { name: "list_company_members", arguments: { org_id: "other-company" } },
      { name: "create_order", arguments: { customerId: "cus-1", orgId: "other-company", items: [{ productId: "p1", quantity: 1 }] } }
    ];
    for (const params of cases) {
      const response = await call("tools/call", params);
      expect(response.result?.isError, JSON.stringify(params)).toBe(true);
      expect(response.result?.content?.[0]?.text).toContain("Input validation error");
    }
  });

  it("rejects a browser Origin that is not this server", async () => {
    const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
      method: "POST",
      headers: {
        host: "localhost:5173",
        origin: "https://evil.example",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/list", params: {} })
    }));
    expect(response.status).toBe(403);
  });

  it("rejects oversized inputs at the schema boundary", async () => {
    const longQuestion = await call("tools/call", { name: "search_sales_policy", arguments: { question: "x".repeat(2001) } });
    expect(longQuestion.result?.isError).toBe(true);
    expect(longQuestion.result?.content?.[0]?.text).toContain("Input validation error");

    const longPeriod = await call("tools/call", { name: "generate_sales_report", arguments: { from: "2024-01", to: "2026-01" } });
    expect(longPeriod.result?.isError).toBe(true);
    expect(longPeriod.result?.content?.[0]?.text).toContain("Input validation error");
  });
});

describe("events extension", () => {
  it("lists both events with the delivery modes this server offers", async () => {
    const response = await call("events/list");
    expect(response.error).toBeUndefined();
    const events = response.result?.events ?? [];
    expect(events.map((event) => event.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of events) {
      expect(event.delivery).toEqual(["poll", "webhook"]);
      expect(event.inputSchema).toMatchObject({ type: "object" });
      expect(event.payloadSchema).toMatchObject({ type: "object" });
    }
  });

  it("answers a first poll with the current cursor and no history", async () => {
    const response = await call("events/poll", { name: "order.created", arguments: {} });
    expect(response.error).toBeUndefined();
    expect(response.result?.events).toEqual([]);
    expect(response.result?.cursor).toBe("0");
    expect(response.result?.nextPollMs).toBeGreaterThan(0);
  });

  it("refuses push delivery with Unsupported", async () => {
    const response = await call("events/stream", { name: "order.created" });
    expect(response.error?.code).toBe(-32026);
  });

  it("rejects subscription arguments the event does not define", async () => {
    const response = await call("events/poll", { name: "order.created", arguments: { orgId: "other-company" } });
    expect(response.error?.code).toBe(-32602);
  });

  it("rejects an unbounded poll age", async () => {
    const response = await call("events/poll", { name: "order.created", arguments: {}, maxAgeMs: 24 * 60 * 60 * 1000 + 1 });
    expect(response.error?.code).toBe(-32602);
  });
});

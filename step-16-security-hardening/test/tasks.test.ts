import { env, exports } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { auth, resource } from "../src/auth";
import { forTenant } from "../src/postgres";
import { mapReportToTask } from "../src/tasks";
import type { ReportRow } from "../src/report-view";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

type McpResponse = {
  result?: {
    resultType?: string;
    taskId?: string;
    status?: string;
    statusMessage?: string;
    createdAt?: string;
    result?: { content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> };
    error?: { code?: number; message?: string };
    content?: Array<{ text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string };
};

const orgId = "step16-tasks-company";
const otherOrgId = "step16-tasks-company-b";
const userId = "step16-tasks-user";
const adminUserId = "step16-tasks-admin";
let token = "";
let adminToken = "";

async function createToken(forUserId: string, forOrgId: string): Promise<string> {
  const issuer = new URL("/api/auth", new URL(resource).origin).href;
  const signed = await auth.api.signJWT({
    body: { payload: { sub: forUserId, iss: issuer, aud: resource, azp: "step16-vitest-client", orgId: forOrgId, scope: "sales:read sales:write" } }
  });
  return signed.token;
}

async function call(
  method: string,
  params: Record<string, unknown> = {},
  options: { token?: string; tasks?: boolean } = {}
): Promise<McpResponse> {
  const headers: Record<string, string> = {
    host: "localhost:5173",
    "content-type": "application/json",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${options.token ?? token}`
  };
  if (method === "tools/call" && typeof params.name === "string") headers["mcp-name"] = params.name;
  if (method.startsWith("tasks/") && typeof params.taskId === "string") headers["mcp-name"] = params.taskId;
  const response = await exports.default.fetch(new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "step16-vitest", version: "0.0.0" },
          "io.modelcontextprotocol/clientCapabilities": options.tasks
            ? { extensions: { "io.modelcontextprotocol/tasks": {} } }
            : {}
        },
        ...params
      }
    })
  }));
  const text = await response.text();
  expect(response.status, `HTTP ${response.status}: ${text}`).toBe(200);
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
    : text;
  return JSON.parse(data!) as McpResponse;
}

async function seedReport(runId: string, forOrgId: string, status: string): Promise<void> {
  await forTenant({ orgId: forOrgId }, env.HYPERDRIVE.connectionString, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status)
       VALUES ($1, $2, $3, 2025, $4)
       ON CONFLICT (org_id, run_id) DO NOTHING`,
      [forOrgId, runId, userId, status]
    );
  });
}

async function deleteReport(runId: string): Promise<void> {
  for (const org of [orgId, otherOrgId]) {
    await forTenant({ orgId: org }, env.HYPERDRIVE.connectionString, async (client) => {
      await client.query("DELETE FROM public.sales_reports WHERE org_id = $1 AND run_id = $2", [org, runId]);
    });
  }
}

async function readStatus(runId: string): Promise<string | null> {
  return forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    const { rows } = await client.query<{ status: string }>(
      "SELECT status FROM public.sales_reports WHERE org_id = $1 AND run_id = $2",
      [orgId, runId]
    );
    return rows[0]?.status ?? null;
  });
}

async function waitForRowStatus(runId: string, expected: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: string | null = null;
  while (Date.now() < deadline) {
    last = await readStatus(runId);
    if (last === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Report ${runId} did not reach ${expected}; last: ${last}`);
}

async function waitForTask(runId: string, expected: string, timeoutMs = 30_000): Promise<NonNullable<McpResponse["result"]>> {
  const deadline = Date.now() + timeoutMs;
  let last: McpResponse["result"];
  while (Date.now() < deadline) {
    last = (await call("tasks/get", { taskId: runId })).result;
    if (last?.status === expected) return last;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Task ${runId} did not reach ${expected}; last: ${JSON.stringify(last)}`);
}

/** One report row and Workflow run covering 18 months, so it must ask first. */
async function startLongReport(runId: string): Promise<void> {
  await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status, period_start, period_end)
       VALUES ($1, $2, $3, 2024, 'running', '2024-07-01', '2025-12-31')`,
      [orgId, runId, userId]
    );
  });
  await env.SALES_REPORT_WORKFLOW.create({
    id: runId,
    params: { v: 1, tenant: { orgId, userId, requestId: `req-${runId}` }, from: "2024-07", to: "2025-12" }
  });
}

async function stopWorkflow(runId: string): Promise<void> {
  try {
    const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
    const initial = await instance.status();
    if (!["terminated", "complete", "errored"].includes(initial.status)) {
      await instance.terminate().catch(() => undefined);
    }
  } catch {
    // The instance is already gone.
  }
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
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Step 15 Tasks Company", "step16-tasks-company", now).run();
  for (const user of [
    { id: userId, name: "Step 15 Member", role: "member" },
    { id: adminUserId, name: "Step 15 Admin", role: "admin" }
  ]) {
    await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
      .bind(user.id, user.name, `${user.id}@example.test`, 1, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind(`${user.id}-member`, orgId, user.id, user.role, now).run();
  }
  token = await createToken(userId, orgId);
  adminToken = await createToken(adminUserId, orgId);
});

describe("Tasks status mapping", () => {
  const row = (overrides: Partial<ReportRow> = {}): ReportRow => ({
    run_id: "rep_test",
    year: 2025,
    status: "running",
    summary: null,
    refusal_reason: null,
    approved_by: null,
    ...overrides
  });

  it("maps a running instance to working", () => {
    expect(mapReportToTask(row(), "running", null).status).toBe("working");
  });

  it("maps an errored instance to failed with its reason", () => {
    const state = mapReportToTask(row(), "errored", { name: "Error", message: "boom" });
    expect(state.status).toBe("failed");
    expect(state.error?.message).toBe("boom");
  });

  it("maps a terminated instance to cancelled", () => {
    expect(mapReportToTask(row(), "terminated", null).status).toBe("cancelled");
  });

  it("maps a published row to completed", () => {
    expect(mapReportToTask(row({ status: "published" }), "complete", null).status).toBe("completed");
  });

  it("maps refused and expired rows to failed", () => {
    expect(mapReportToTask(row({ status: "refused", refusal_reason: "Declined." }), "complete", null).status).toBe("failed");
    expect(mapReportToTask(row({ status: "expired" }), "complete", null).status).toBe("failed");
  });

  it("reports the approval wait as working", () => {
    const state = mapReportToTask(row({ status: "awaiting_approval" }), "waiting", null);
    expect(state.status).toBe("working");
    expect(state.statusMessage).toContain("manager approval");
  });

  it("asks for confirmation on a long report that is waiting", () => {
    const state = mapReportToTask(
      row({ status: "awaiting_confirmation", period_start: "2024-07-01", period_end: "2025-12-31" }),
      "running",
      null
    );
    expect(state.status).toBe("input_required");
    expect(state.inputRequests).toHaveProperty("confirm-report-size");
  });

  it("maps a cancelled row to cancelled with its reason", () => {
    const state = mapReportToTask(row({ status: "cancelled", refusal_reason: "Cancelled by the user." }), "unknown", null);
    expect(state.status).toBe("cancelled");
    expect(state.statusMessage).toBe("Cancelled by the user.");
  });
});

describe("Tasks over MCP", () => {
  it("returns a task handle to a client that supports Tasks", { timeout: 60_000 }, async () => {
    const response = await call("tools/call", { name: "generate_sales_report", arguments: { from: "2025-01", to: "2025-12" } }, { tasks: true });
    const taskId = String(response.result?.taskId ?? "");
    expect(response.result?.resultType).toBe("task");
    expect(response.result?.status).toBe("working");
    expect(taskId).toMatch(/^rep_/);

    try {
      const polled = await call("tasks/get", { taskId });
      expect(polled.result?.resultType).toBe("complete");
      expect(polled.result?.taskId).toBe(taskId);
      expect(polled.result?.status).toBe("working");
      expect(typeof polled.result?.statusMessage).toBe("string");
    } finally {
      await stopWorkflow(taskId);
      await deleteReport(taskId);
    }
  });

  it("returns a normal result to a client without Tasks support", { timeout: 60_000 }, async () => {
    const response = await call("tools/call", { name: "generate_sales_report", arguments: { from: "2025-01", to: "2025-12" } });
    const runId = String(response.result?.structuredContent?.runId ?? "");
    expect(response.result?.resultType).toBe("complete");
    expect(response.result?.taskId).toBeUndefined();
    expect(runId).toMatch(/^rep_/);

    try {
      const status = await call("tools/call", { name: "get_report_status", arguments: { runId } });
      expect(status.result?.isError).toBeFalsy();
    } finally {
      await stopWorkflow(runId);
      await deleteReport(runId);
    }
  });

  it("returns the finished report when the task completes", { timeout: 60_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await seedReport(runId, orgId, "running");

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
      await m.mockEvent({
        type: "report-approved",
        payload: { approverId: adminUserId, approved: true, reason: "year-end sign-off" }
      });
    });

    try {
      await env.SALES_REPORT_WORKFLOW.create({
        id: runId,
        params: { v: 1, tenant: { orgId, userId, requestId: "req-tasks-1" }, from: "2025-01", to: "2025-12" }
      });
      await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

      const polled = await call("tasks/get", { taskId: runId });
      expect(polled.result?.status).toBe("completed");
      expect(polled.result?.result?.structuredContent?.reportStatus).toBe("published");
      expect(polled.result?.result?.structuredContent?.summary).toBeTruthy();
    } finally {
      await stopWorkflow(runId);
      await deleteReport(runId);
    }
  });

  it("hides another company's task, exactly as if it did not exist", { timeout: 60_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await seedReport(runId, otherOrgId, "awaiting_approval");
    try {
      const foreign = await call("tasks/get", { taskId: runId });
      const missing = await call("tasks/get", { taskId: "rep_unknown" });
      expect(foreign.error?.code).toBe(missing.error?.code);
      expect(foreign.error?.message).toMatch(/^Task .+ was not found\.$/);
      expect(missing.error?.message).toMatch(/^Task .+ was not found\.$/);
      expect(foreign.error?.message).not.toMatch(/company|forbidden|access/i);
      expect(foreign.result).toBeUndefined();

      const cancel = await call("tasks/cancel", { taskId: runId });
      expect(cancel.error?.code).toBe(missing.error?.code);
      expect(cancel.result).toBeUndefined();
    } finally {
      await deleteReport(runId);
    }
  });

  it("pauses a report longer than a year and resumes after tasks/update", { timeout: 90_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await startLongReport(runId);
    try {
      const waiting = await waitForTask(runId, "input_required");
      const request = waiting.inputRequests?.["confirm-report-size"] as { params?: { message?: string } } | undefined;
      expect(request?.params?.message).toContain("18 months");

      const answer = await call("tasks/update", {
        taskId: runId,
        inputResponses: { "confirm-report-size": { action: "accept", content: { confirm: true } } }
      });
      expect(answer.result?.resultType, JSON.stringify(answer)).toBe("complete");

      await waitForRowStatus(runId, "awaiting_approval");
    } finally {
      await stopWorkflow(runId);
      await deleteReport(runId);
    }
  });

  it("cancels a task by terminating its Workflow run", { timeout: 90_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await startLongReport(runId);
    try {
      await waitForTask(runId, "input_required");

      const cancelled = await call("tasks/cancel", { taskId: runId });
      expect(cancelled.result?.resultType).toBe("complete");

      const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
      expect((await instance.status()).status).toBe("terminated");

      const polled = await call("tasks/get", { taskId: runId });
      expect(polled.result?.status).toBe("cancelled");
      expect(await readStatus(runId)).toBe("cancelled");
    } finally {
      await stopWorkflow(runId);
      await deleteReport(runId);
    }
  });

  it("cancels a waiting task when its user is removed", { timeout: 90_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await startLongReport(runId);
    try {
      await waitForTask(runId, "input_required");

      await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).run();

      const polled = await call("tasks/get", { taskId: runId }, { token: adminToken });
      expect(polled.result?.status).toBe("cancelled");
      expect(String(polled.result?.statusMessage)).toContain("no longer a member");
      expect(await readStatus(runId)).toBe("cancelled");
    } finally {
      await env.AUTH_DB
        .prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
        .bind(`${userId}-member`, orgId, userId, "member", Date.now())
        .run()
        .catch(() => undefined);
      await stopWorkflow(runId);
      await deleteReport(runId);
    }
  });
});

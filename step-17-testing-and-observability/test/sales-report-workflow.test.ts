import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/postgres";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";

const adminId = "workflow-test-admin";
const orgId = "workflow-test-company";

async function applyAuthMigrations(): Promise<void> {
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
}

async function seedReport(runId: string, userId: string): Promise<void> {
  const conn = env.HYPERDRIVE.connectionString;
  await forTenant({ orgId }, conn, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status)
       VALUES ($1, $2, $3, 2025, 'running')
       ON CONFLICT (org_id, run_id) DO NOTHING`,
      [orgId, runId, userId]
    );
  });
}

async function readReport(runId: string): Promise<{ status: string; approved_by: string | null; summary: unknown } | null> {
  const conn = env.HYPERDRIVE.connectionString;
  return forTenant({ orgId }, conn, async (client) => {
    const { rows } = await client.query<{ status: string; approved_by: string | null; summary: unknown }>(
      "SELECT status, approved_by, summary FROM public.sales_reports WHERE org_id = $1 AND run_id = $2",
      [orgId, runId]
    );
    return rows[0] ?? null;
  });
}

function makeRunId(): string {
  return `rep_${crypto.randomUUID()}`;
}

/** Wait until the report row reaches a status (the Workflow updates it). */
async function waitForReportStatus(runId: string, status: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if ((await readReport(runId))?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Report ${runId} did not reach status ${status}`);
}

beforeAll(async () => {
  await applyAuthMigrations();
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(adminId, "Workflow Test Admin", "workflow-admin@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Workflow Test Company", "workflow-test-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("workflow-test-member", orgId, adminId, "admin", now).run();
});

describe("SalesReportWorkflow", () => {
  it("publishes the report after a manager approves it", { timeout: 60_000 }, async () => {
    const runId = makeRunId();
    await seedReport(runId, adminId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
      await m.mockEvent({
        type: "report-approved",
        payload: { approverId: adminId, approved: true, reason: "looks right" }
      });
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: { v: 1, tenant: { orgId, userId: adminId, requestId: "req-workflow-1" }, from: "2025-01", to: "2025-12" }
    });

    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    const row = await readReport(runId);
    expect(row?.status).toBe("published");
    expect(row?.approved_by).toBe(adminId);
    expect(row?.summary).toMatchObject({ v: 1, year: 2025, pageCount: 1 });
  });

  it("refuses to publish when the approver is demoted mid-run", { timeout: 60_000 }, async () => {
    const runId = makeRunId();
    await seedReport(runId, adminId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: { v: 1, tenant: { orgId, userId: adminId, requestId: "req-workflow-2" }, from: "2025-01", to: "2025-12" }
    });

    try {
      // The run is now waiting for a manager; demote that manager, then approve.
      await waitForReportStatus(runId, "awaiting_approval");
      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
        .bind(orgId, adminId).run();
      const workflow = await env.SALES_REPORT_WORKFLOW.get(runId);
      await workflow.sendEvent({ type: "report-approved", payload: { approverId: adminId, approved: true } });

      await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
      const row = await readReport(runId);
      expect(row?.status).toBe("refused");
      expect(row?.approved_by).toBeNull();
    } finally {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?")
        .bind(orgId, adminId).run();
    }
  });

  it("refuses to publish when the starter is removed mid-run", { timeout: 60_000 }, async () => {
    const runId = makeRunId();
    await seedReport(runId, adminId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: { v: 1, tenant: { orgId, userId: adminId, requestId: "req-workflow-5" }, from: "2025-01", to: "2025-12" }
    });

    try {
      // The run is waiting for approval; remove its starter, then approve.
      await waitForReportStatus(runId, "awaiting_approval");
      await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?")
        .bind(orgId, adminId).run();
      const workflow = await env.SALES_REPORT_WORKFLOW.get(runId);
      await workflow.sendEvent({ type: "report-approved", payload: { approverId: adminId, approved: true } });

      await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
      const row = await readReport(runId);
      expect(row?.status).toBe("refused");
      expect(row?.approved_by).toBeNull();
    } finally {
      const now = Date.now();
      await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
        .bind("workflow-test-member", orgId, adminId, "admin", now).run();
    }
  });

  it("expires the report when no approval arrives", { timeout: 60_000 }, async () => {
    const runId = makeRunId();
    await seedReport(runId, adminId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
      await m.forceEventTimeout({ name: "wait for manager approval" });
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: { v: 1, tenant: { orgId, userId: adminId, requestId: "req-workflow-3" }, from: "2025-01", to: "2025-12" }
    });

    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    expect((await readReport(runId))?.status).toBe("expired");
  });

  it("retries a failed step and still saves the report once", { timeout: 60_000 }, async () => {
    const runId = makeRunId();
    await seedReport(runId, adminId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
      await m.disableRetryDelays();
      await m.mockStepError({ name: "save report for approval" }, new Error("Neon timeout"), 1);
      await m.mockEvent({ type: "report-approved", payload: { approverId: adminId, approved: true } });
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: { v: 1, tenant: { orgId, userId: adminId, requestId: "req-workflow-4" }, from: "2025-01", to: "2025-12" }
    });

    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    const row = await readReport(runId);
    expect(row?.status).toBe("published");
  });
});

import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { registerBillingTools } from "../src/billing-tools";
import { createConfirmations } from "../src/confirmations";
import { forTenant } from "../src/postgres";
import initialAuthMigration from "../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../migrations/0003_tenants.sql?raw";
import type { ToolTenantContext } from "../src/tenant";

const adminId = "billing-workflow-admin";
const orgId = "billing-workflow-company";

function fakeServer() {
  const handlers = new Map<string, (args: unknown, ctx: ServerContext) => unknown>();
  const server = {
    registerTool(name: string, _config: unknown, cb: (args: unknown, ctx: ServerContext) => unknown) {
      handlers.set(name, cb);
      return { name };
    },
    server: { getClientCapabilities: () => undefined }
  } as unknown as McpServer;
  return { server, handlers };
}

function fakeContext(): ServerContext {
  return { mcpReq: { requestState: () => undefined, envelope: {} } } as unknown as ServerContext;
}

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

async function seedPlan(planId: string): Promise<void> {
  await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    await client.query(
      `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
      [orgId, planId]
    );
  });
}

async function readReport(runId: string): Promise<{ status: string; refusal_reason: string | null } | null> {
  return forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    const { rows } = await client.query<{ status: string; refusal_reason: string | null }>(
      "SELECT status, refusal_reason FROM public.sales_reports WHERE org_id = $1 AND run_id = $2",
      [orgId, runId]
    );
    return rows[0] ?? null;
  });
}

async function seedReport(runId: string): Promise<void> {
  await forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status)
       VALUES ($1, $2, $3, 2025, 'running')`,
      [orgId, runId, adminId]
    );
  });
}

beforeAll(async () => {
  await applyAuthMigrations();
  const now = Date.now();
  await env.AUTH_DB.prepare("INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)")
    .bind(adminId, "Billing Workflow Admin", "billing-workflow-admin@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Billing Workflow Company", "billing-workflow-company", now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind("billing-workflow-member", orgId, adminId, "admin", now).run();
});

describe("billing acceptance", () => {
  it("refuses upgrade_plan for a member who is not an owner or admin", async () => {
    const memberTenant: ToolTenantContext = { orgId, userId: "some-member", role: "member" };
    const { server, handlers } = fakeServer();
    registerBillingTools(
      server,
      memberTenant,
      env.HYPERDRIVE.connectionString,
      env.USER_STATE,
      env.ORG_BILLING,
      createConfirmations(memberTenant),
      false
    );

    const result = await handlers.get("upgrade_plan")!({ plan: "pro" }, fakeContext()) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Only a company owner or admin can change the plan");
  });

  it("stops a queued report at its run-time plan check when the company cancels", { timeout: 60_000 }, async () => {
    const runId = `rep_${crypto.randomUUID()}`;
    await seedPlan("pro");
    await seedReport(runId);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT_WORKFLOW, runId);
    await instance.modify(async (m) => {
      await m.disableSleeps();
    });

    await env.SALES_REPORT_WORKFLOW.create({
      id: runId,
      params: {
        v: 1,
        tenant: { orgId, userId: adminId, requestId: "req-billing-cancel" },
        from: "2025-01",
        to: "2025-12",
        minimumPlan: "pro"
      }
    });

    // Stripe's subscription cancellation webhook lowers the plan to free while
    // the report is in flight. The next run-time check must cancel it.
    await seedPlan("free");
    await expect(instance.waitForStatus("complete")).resolves.not.toThrow();
    const row = await readReport(runId);
    expect(row?.status).toBe("cancelled");
    expect(row?.refusal_reason).toContain("plan was cancelled or downgraded");
  });
});

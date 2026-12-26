import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/postgres";
import { handleQueue } from "../../src/import-consumer";
import { queueNames } from "../../src/queue-names";
import type { ImportQueueMessage } from "../../src/order-imports";
import initialAuthMigration from "../../migrations/0001_auth.sql?raw";
import fixAuthMigration from "../../migrations/0002_rename_auth_columns_for_d1.sql?raw";
import tenantsMigration from "../../migrations/0003_tenants.sql?raw";

const RUN = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
const orgId = `billing-import-cancel-${RUN}`;
const userId = `billing-import-cancel-user-${RUN}`;
const importId = `imp_billing_cancel_${RUN}`;

async function runQueue(messages: ImportQueueMessage[]): Promise<Array<"ack" | "retry">> {
  const outcomes: Array<"ack" | "retry"> = [];
  const batch = {
    queue: queueNames(env.DEPLOY_ENV).imports,
    messages: messages.map((body) => ({
      id: crypto.randomUUID(),
      timestamp: new Date(),
      body,
      attempts: 1,
      ack: () => outcomes.push("ack"),
      retry: () => outcomes.push("retry")
    })),
    ackAll: () => undefined,
    retryAll: () => undefined
  };
  await handleQueue(batch as unknown as MessageBatch, env);
  return outcomes;
}

async function importRow(): Promise<{ status: string; refused_reason: string | null } | null> {
  return forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    const result = await client.query<{ status: string; refused_reason: string | null }>(
      "SELECT status, refused_reason FROM public.imports WHERE org_id = $1 AND import_id = $2",
      [orgId, importId]
    );
    return result.rows[0] ?? null;
  });
}

async function orderCount(): Promise<number> {
  return forTenant({ orgId }, env.HYPERDRIVE.connectionString, async (client) => {
    const result = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM public.orders
       WHERE org_id = $1 AND order_id LIKE $2`,
      [orgId, `${importId}%`]
    );
    return Number(result.rows[0]?.count ?? "0");
  });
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
    .bind(userId, "Import Cancel Tester", "import-cancel@example.test", 1, now, now).run();
  await env.AUTH_DB.prepare("INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,?,?)")
    .bind(orgId, "Import Cancel Company", orgId, now).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
    .bind(`${orgId}-member`, orgId, userId, "admin", now).run();
});

describe("Stripe cancellation stops queued import work (live DB)", () => {
  it("refuses the batch at its run-time plan check instead of writing orders", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    // The company was on Pro when the import was queued.
    await forTenant({ orgId }, conn, async (client) => {
      await client.query(
        `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, 'pro')
         ON CONFLICT (org_id) DO UPDATE SET plan_id = 'pro'`,
        [orgId]
      );
      await client.query(
        `INSERT INTO public.imports (org_id, import_id, user_id, file_name, status, total_rows, batches_queued)
         VALUES ($1, $2, $3, NULL, 'queued', 1, 1)`,
        [orgId, importId, userId]
      );
    });

    // Cancellation lowers the plan to free via Stripe's webhook path before the
    // queue consumer runs. The consumer must stop at its run-time check.
    await forTenant({ orgId }, conn, async (client) => {
      await client.query("UPDATE public.company_plans SET plan_id = 'free' WHERE org_id = $1", [orgId]);
    });

    const message: ImportQueueMessage = {
      v: 1,
      tenant: { orgId, userId, requestId: "req-billing-import-cancel" },
      importId,
      batchNumber: 1,
      rows: [{
        rowNumber: 1,
        orderDate: "2026-02-01",
        customerEmail: "cancel@example.test",
        productName: "Cancel Test Product",
        quantity: "2",
        unitPrice: "9.99"
      }],
      minimumPlan: "pro"
    };

    const outcomes = await runQueue([message]);
    expect(outcomes).toEqual(["ack"]);

    const row = await importRow();
    expect(row?.status).toBe("refused");
    expect(row?.refused_reason).toContain("plan was cancelled or downgraded");
    expect(await orderCount()).toBe(0);
  }, 30000);
});

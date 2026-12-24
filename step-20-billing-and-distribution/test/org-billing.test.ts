import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { forTenant } from "../src/postgres";
import { billingPeriod, orgBillingFor, orgBillingName, toolUnitCost } from "../src/org-billing";
import { installUsageGate } from "../src/usage-gate";
import type { ToolTenantContext } from "../src/tenant";

const TEST_ORG = "usage-gate-test-org";
const tenant: ToolTenantContext = { orgId: TEST_ORG, userId: "usage-gate-test-user", role: "admin" };

async function seedPlan(planId: string, planTenant: ToolTenantContext = tenant): Promise<void> {
  const conn = env.HYPERDRIVE.connectionString;
  await forTenant(planTenant, conn, async (client) => {
    await client.query(
      `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = EXCLUDED.plan_id`,
      [planTenant.orgId, planId]
    );
  });
}

/** A minimal McpServer stand-in: records registered callbacks and replays them. */
function fakeServer() {
  const handlers = new Map<string, (args: unknown, ctx: ServerContext) => unknown>();
  const server = {
    registerTool(name: string, _config: unknown, cb: (args: unknown, ctx: ServerContext) => unknown) {
      handlers.set(name, cb);
      return { name };
    }
  } as unknown as McpServer;
  return { server, handlers };
}

function fakeContext(inputResponses?: unknown): ServerContext {
  return { mcpReq: { ...(inputResponses !== undefined ? { inputResponses } : {}) } } as unknown as ServerContext;
}

describe("OrgBilling Durable Object", () => {
  it("names the object from the company ID alone", () => {
    expect(orgBillingName("acme")).toBe("org:acme");
  });

  it("counts units one at a time and refuses an overrun without charging", async () => {
    const stub = orgBillingFor("usage-counter-test-a", env.ORG_BILLING);
    const period = billingPeriod();
    const first = await stub.takeUnits({ period, limit: 5, cost: 2, tool: "a" });
    const second = await stub.takeUnits({ period, limit: 5, cost: 2, tool: "a" });
    const refused = await stub.takeUnits({ period, limit: 5, cost: 2, tool: "a" });
    const last = await stub.takeUnits({ period, limit: 5, cost: 1, tool: "b" });
    const after = await stub.takeUnits({ period, limit: 5, cost: 1, tool: "b" });
    expect(first).toMatchObject({ allowed: true, used: 2, remaining: 3 });
    expect(second).toMatchObject({ allowed: true, used: 4, remaining: 1 });
    expect(refused).toMatchObject({ allowed: false, used: 4, remaining: 0 });
    expect(last).toMatchObject({ allowed: true, used: 5, remaining: 0 });
    expect(after).toMatchObject({ allowed: false, used: 5, remaining: 0 });
    const usage = await stub.usage(period);
    expect(usage).toMatchObject({ used: 5, byTool: { a: 4, b: 1 } });
  });

  it("starts a fresh counter when the billing period changes", async () => {
    const stub = orgBillingFor("usage-counter-test-b", env.ORG_BILLING);
    const july = "2026-07";
    const august = "2026-08";
    expect(await stub.takeUnits({ period: july, limit: 2, cost: 2, tool: "a" })).toMatchObject({ allowed: true, used: 2 });
    expect(await stub.takeUnits({ period: july, limit: 2, cost: 1, tool: "a" })).toMatchObject({ allowed: false });
    expect(await stub.takeUnits({ period: august, limit: 2, cost: 1, tool: "a" })).toMatchObject({ allowed: true, used: 1 });
  });
});

describe("tool unit costs", () => {
  it("weights ordinary, AI search, report, import and billing tools", () => {
    expect(toolUnitCost("get_my_plan", {})).toBe(0);
    expect(toolUnitCost("upgrade_plan", { plan: "pro" })).toBe(0);
    expect(toolUnitCost("list_orders", {})).toBe(1);
    expect(toolUnitCost("answer_business_question", {})).toBe(2);
    expect(toolUnitCost("search_sales_policy", {})).toBe(2);
    expect(toolUnitCost("start_sales_report", { year: 2025 })).toBe(25);
    expect(toolUnitCost("bulk_import_orders", { rows: [] })).toBe(1);
    expect(toolUnitCost("bulk_import_orders", { rows: new Array(1500).fill(1) })).toBe(3);
  });
});

describe("usage gate", () => {
  const okResult = { content: [{ type: "text" as const, text: "ran" }] };

  it("charges every tool call, refuses an overrun with a plain upgrade link, and keeps billing tools free", async () => {
    await seedPlan("free");
    const stub = orgBillingFor(TEST_ORG, env.ORG_BILLING);
    // Bring this company to 49 of its 50 free units so the gate's own check
    // crosses the limit on the next call.
    await stub.takeUnits({ period: billingPeriod(), limit: 50, cost: 49, tool: "setup" });
    const { server, handlers } = fakeServer();
    installUsageGate(server, {
      tenant,
      databaseUrl: env.HYPERDRIVE.connectionString,
      orgBilling: env.ORG_BILLING,
      enabled: true,
      makeUpgradeLink: async () => "https://checkout.stripe.com/c/pay/cs_test_example"
    });
    server.registerTool("ordinary", {}, async () => okResult);
    server.registerTool("get_my_plan", {}, async () => okResult);

    const lastAllowed = await handlers.get("ordinary")!({}, fakeContext()) as { isError?: boolean };
    expect(lastAllowed.isError).toBeUndefined();
    expect((await stub.usage(billingPeriod())).used).toBe(50);

    const blocked = await handlers.get("ordinary")!({}, fakeContext()) as { content: Array<{ text: string }>; isError: boolean };
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toContain("PLAN_LIMIT_REACHED");
    expect(blocked.content[0].text).toContain("https://checkout.stripe.com/c/pay/cs_test_example");
    expect((await stub.usage(billingPeriod())).used).toBe(50);

    // Billing tools stay usable at the limit, and retries are not double-charged.
    expect((await handlers.get("get_my_plan")!({}, fakeContext()) as typeof okResult).content[0].text).toBe("ran");
    expect((await handlers.get("ordinary")!({}, fakeContext({ inputResponses: {} })) as typeof okResult).content[0].text).toBe("ran");
    expect((await stub.usage(billingPeriod())).used).toBe(50);
  }, 30000);

  it("counts twenty simultaneous tool calls one at a time without overrunning the limit", async () => {
    const orgId = "usage-gate-concurrent-org";
    const tenantConcurrent: ToolTenantContext = { orgId, userId: "concurrent-user", role: "admin" };
    await seedPlan("free", tenantConcurrent);
    const stub = orgBillingFor(orgId, env.ORG_BILLING);
    // 45 of 50 units already used, so only five of the twenty calls may run.
    await stub.takeUnits({ period: billingPeriod(), limit: 50, cost: 45, tool: "setup" });

    const { server, handlers } = fakeServer();
    installUsageGate(server, {
      tenant: tenantConcurrent,
      databaseUrl: env.HYPERDRIVE.connectionString,
      orgBilling: env.ORG_BILLING,
      enabled: true,
      makeUpgradeLink: async () => "https://checkout.stripe.com/c/pay/cs_test_example"
    });
    server.registerTool("ordinary", {}, async () => okResult);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => handlers.get("ordinary")!({}, fakeContext()))
    ) as Array<{ isError?: boolean }>;
    const allowed = results.filter((result) => !result.isError).length;
    const refused = results.filter((result) => result.isError).length;
    expect(allowed).toBe(5);
    expect(refused).toBe(15);
    expect((await stub.usage(billingPeriod())).used).toBe(50);
  }, 30000);
});

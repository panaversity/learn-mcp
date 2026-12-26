import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { registerBillingTools } from "../src/billing-tools";
import { createConfirmations } from "../src/confirmations";
import { forTenant } from "../src/postgres";
import { billingPeriod, orgBillingFor } from "../src/org-billing";
import { installUsageGate } from "../src/usage-gate";
import type { ToolTenantContext } from "../src/tenant";

const ORG_ID = "chatgpt-listing-test-org";
const tenant: ToolTenantContext = { orgId: ORG_ID, userId: "chatgpt-listing-user", role: "admin" };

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

describe("ChatGPT listing mode (OpenAI guideline 5.1)", () => {
  it("exposes usage without plan display or upgrade tools", async () => {
    const { server, handlers } = fakeServer();
    registerBillingTools(
      server,
      tenant,
      env.HYPERDRIVE.connectionString,
      env.USER_STATE,
      env.ORG_BILLING,
      createConfirmations(tenant),
      true
    );
    expect([...handlers.keys()]).toEqual(["get_my_usage"]);
    expect(handlers.has("upgrade_plan")).toBe(false);
    expect(handlers.has("get_my_plan")).toBe(false);

    const result = await handlers.get("get_my_usage")!({}, fakeContext()) as {
      structuredContent?: { limit: number; used: number; remaining: number };
    };
    expect(result.structuredContent?.limit).toBeGreaterThan(0);
    expect(result.structuredContent).not.toHaveProperty("plan");
    expect(result.structuredContent).not.toHaveProperty("priceCents");
  }, 20000);

  it("enforces the limit without upgrade promotion or a checkout link", async () => {
    const conn = env.HYPERDRIVE.connectionString;
    await forTenant(tenant, conn, async (client) => {
      await client.query(
        `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, 'free')
         ON CONFLICT (org_id) DO UPDATE SET plan_id = 'free'`,
        [ORG_ID]
      );
    });
    const stub = orgBillingFor(ORG_ID, env.ORG_BILLING);
    await stub.takeUnits({ period: billingPeriod(), limit: 50, cost: 50, tool: "setup" });

    const { server, handlers } = fakeServer();
    installUsageGate(server, {
      tenant,
      databaseUrl: conn,
      orgBilling: env.ORG_BILLING,
      enabled: true,
      chatgptMode: true,
      plansInfoUrl: "https://stockroom.example/plans",
      makeUpgradeLink: async () => {
        throw new Error("checkout must not be called in chatgpt mode");
      }
    });
    server.registerTool("ordinary", {}, async () => ({ content: [{ type: "text" as const, text: "ran" }] }));

    const result = await handlers.get("ordinary")!({}, fakeContext()) as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("not available with your company's current monthly allowance");
    expect(result.content[0].text).toContain("https://stockroom.example/plans");
    expect(result.content[0].text).not.toMatch(/upgrade|checkout|pro\b|team\b|PLAN_LIMIT_REACHED/i);
  }, 20000);
});

// Step 20: plan check on EVERY tool call + clear recoverable message + upgrade link; chatgpt listing drops link.
import { describe, it, expect, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(_c: any, _e: any) {} } }));
import { McpServer } from "@modelcontextprotocol/server";
import { withPlanCheck, type BillingGate } from "../src/billing/gate.js";
import type { TenantContext } from "../src/tenant/tenant.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "u-1", role: "member" };

function routerWithPlan(monthlyLimit: number | null, plan = "free", billingStatus = "active") {
  return {
    forTenant: async (_c: any, fn: any) =>
      fn({
        query: async (text: string) => {
          if (text.includes("FROM company_billing")) return { rows: [{ org_id: "org-1", plan, billing_status: billingStatus, last_stripe_event_created: 0 }], rowCount: 1 };
          if (text.includes("FROM plans")) return { rows: [{ plan, name: plan, monthly_limit: monthlyLimit, price_monthly_cents: 0, stripe_price_id: null }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
      }),
    connectFor: async () => async () => ({ query: async () => ({ rows: [] }), end: async () => {} }),
  } as any;
}

function meter(opts: { used?: number; allowed?: boolean } = {}) {
  return {
    idFromName: (n: string) => n,
    get: () => ({
      peek: async () => ({ period: "2026-12", used: opts.used ?? 0, limit: 100, remaining: 100 }),
      consume: async (_p: string, units: number) => ({ allowed: opts.allowed ?? true, period: "2026-12", units, used: 1, remaining: 99, limit: 100 }),
      release: async () => 0,
    }),
  } as any;
}

function newServer(gate: Partial<BillingGate>) {
  const server = new McpServer({ name: "t", version: "0" }, { capabilities: { tools: { listChanged: false } } });
  withPlanCheck(server, { tenant: TENANT, router: routerWithPlan(100), usageMeter: meter(), listingMode: "default", baseUrl: "http://127.0.0.1:8787", ...gate } as BillingGate);
  return server;
}
const CTX = { mcpReq: { _meta: {}, inputResponses: undefined, requestState: () => undefined }, http: {}, } as any;

describe("plan check on every tool call", () => {
  it("allows a normal call when under limit", async () => {
    const server = newServer({});
    let ran = false;
    server.registerTool("list_orders", { title: "x", description: "x", inputSchema: undefined }, async () => { ran = true; return { content: [{ type: "text" as const, text: "ok" }] }; });
    const res = await (server as any)._registeredTools["list_orders"].handler({}, CTX);
    expect(ran).toBe(true);
    expect((res.content[0] as any).text).toBe("ok");
  });

  it("blocks at limit with clear recoverable message + upgrade link; call NOT executed", async () => {
    const server = newServer({ router: routerWithPlan(1), usageMeter: meter({ used: 1 }) });
    let ran = false;
    server.registerTool("list_orders", { title: "x", description: "x", inputSchema: undefined }, async () => { ran = true; return { content: [{ type: "text" as const, text: "ok" }] }; });
    const res = await (server as any)._registeredTools["list_orders"].handler({}, CTX);
    expect(ran).toBe(false);
    expect(res.isError).toBe(true);
    const text = (res.content[0] as any).text as string;
    expect(text).toMatch(/PLAN_LIMIT_REACHED/);
    expect(text).toMatch(/NOT executed/i);
    expect(text).toMatch(/http/); // upgrade link
    expect(text.toLowerCase()).toMatch(/upgrade/);
  });

  it("when DO rejects (concurrent race lost), blocks with recoverable message", async () => {
    const server = newServer({ usageMeter: meter({ allowed: false }) });
    let ran = false;
    server.registerTool("list_orders", { title: "x", description: "x", inputSchema: undefined }, async () => { ran = true; return { content: [{ type: "text" as const, text: "ok" }] }; });
    const res = await (server as any)._registeredTools["list_orders"].handler({}, CTX);
    expect(ran).toBe(false);
    expect(res.isError).toBe(true);
  });

  it("chatgpt listing mode keeps limits but drops upgrade link", async () => {
    const server = newServer({ router: routerWithPlan(1), usageMeter: meter({ used: 1 }), listingMode: "chatgpt" });
    server.registerTool("list_orders", { title: "x", description: "x", inputSchema: undefined }, async () => ({ content: [{ type: "text" as const, text: "ok" }] }));
    const res = await (server as any)._registeredTools["list_orders"].handler({}, CTX);
    const text = (res.content[0] as any).text as string;
    expect(text).toMatch(/PLAN_LIMIT_REACHED/);   // limits still enforced
    expect(text.toLowerCase()).not.toMatch(/upgrade/); // upgrade link dropped
    expect(text).not.toMatch(/http/);
  });

  it("usage-exempt billing tools are not blocked by exhaustion", async () => {
    const server = newServer({ router: routerWithPlan(0), usageMeter: meter({ used: 9999 }) });
    let ran = false;
    server.registerTool("get_my_plan", { title: "x", description: "x", inputSchema: undefined }, async () => { ran = true; return { content: [{ type: "text" as const, text: "ok" }] }; });
    const res = await (server as any)._registeredTools["get_my_plan"].handler({}, CTX);
    expect(ran).toBe(true);
  });

  it("billing unavailable -> recoverable, not a crash", async () => {
    const server = newServer({ router: { forTenant: async () => { throw new Error("db down"); }, connectFor: async () => async () => ({ query: async () => ({ rows: [] }), end: async () => {} }) } as any });
    server.registerTool("list_orders", { title: "x", description: "x", inputSchema: undefined }, async () => ({ content: [{ type: "text" as const, text: "ok" }] }));
    const res = await (server as any)._registeredTools["list_orders"].handler({}, CTX);
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/BILLING_UNAVAILABLE/);
  });
});

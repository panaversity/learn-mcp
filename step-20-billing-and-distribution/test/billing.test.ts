import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import type { BillingTools } from "../src/index";
import { createStockroomServer } from "../src/index";
import {
  PLANS,
  applyStripeWebhookEvent,
  buildPlanScreen,
  parseStripeEvent,
  parseToolCall,
  planAllows,
  planFromRow,
  takeToolCall,
  type StripeWebhookEvent,
} from "../src/billing";
import { signStripePayload, verifyStripeSignature } from "../src/stripe";
import { decideUsage, readUsage, usagePeriod, type UsageMeterClient } from "../src/usage-meter";
import { WIDGET_URIS } from "../src/widgets";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";
import { processImportMessage, type ImportMessage } from "../src/imports";

/**
 * Step 20 without Stripe's network: the checks that decide whether the billing
 * can be tricked.
 *
 * What they protect:
 * - a member who is not an owner or admin cannot upgrade the company;
 * - a webhook for a session recorded against company A cannot change company B,
 *   even when its metadata names B;
 * - the same event twice changes the plan once, and an older event does not undo
 *   a newer one;
 * - twenty calls at once cannot pass a limit counted in the meter;
 * - a plan that stopped including a feature stops queued work at its run-time
 *   check.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const member: Identity = { ...identity, role: "member" };

const stubAuth = { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth;

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

describe("plans and usage", () => {
  it("gives every plan a call allowance and a price", () => {
    for (const plan of Object.values(PLANS)) {
      expect(plan.callsPerMonth).toBeGreaterThan(0);
      expect(plan.priceUsd).toBeGreaterThanOrEqual(0);
    }
    // The expensive work is what separates the paid plans.
    expect(PLANS.free.features.imports).toBe(false);
    expect(PLANS.free.features.reports).toBe(false);
    expect(PLANS.pro.features.imports).toBe(true);
    expect(PLANS.team.callsPerMonth).toBeGreaterThan(PLANS.pro.callsPerMonth);
  });

  it("treats a company with no plan row as Free, never as unlimited", () => {
    expect(planFromRow(undefined)).toEqual({ plan: "free", status: "active", lastEventAt: 0 });
    // A plan string this server does not know falls back to Free.
    expect(planFromRow({ plan: "enterprise", status: "active" }).plan).toBe("free");
  });

  it("counts each allowed call, and a refusal does not push the company further over", () => {
    const first = decideUsage(null, "2026-12", 2);
    expect(first.decision).toMatchObject({ allowed: true, used: 1, remaining: 1 });

    const second = decideUsage(first.next, "2026-12", 2);
    expect(second.decision).toMatchObject({ allowed: true, used: 2, remaining: 0 });

    const third = decideUsage(second.next, "2026-12", 2);
    expect(third.decision).toMatchObject({ allowed: false, used: 2, remaining: 0 });
    expect(third.next).toEqual({ period: "2026-12", used: 2 });
  });

  it("starts a new month at zero", () => {
    const lastMonth = { period: "2026-11", used: 100 };
    expect(readUsage(lastMonth, "2026-12", 100).used).toBe(0);
    expect(decideUsage(lastMonth, "2026-12", 100).decision.allowed).toBe(true);
    expect(usagePeriod(Date.parse("2026-12-01T00:00:00Z"))).toBe("2026-12");
  });

  it("reads the feature flags from the plan, so a cancelled company loses them", () => {
    expect(planAllows({ plan: "pro", status: "active", lastEventAt: 0 }, "imports")).toBe(true);
    expect(planAllows({ plan: "free", status: "cancelled", lastEventAt: 0 }, "imports")).toBe(false);
    expect(planAllows({ plan: "free", status: "cancelled", lastEventAt: 0 }, "reports")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The plan check in front of every call
// ---------------------------------------------------------------------------

function memoryMeter(limitOverride?: number): UsageMeterClient & { calls: number } {
  let counter: { period: string; used: number } | null = null;
  const meter = {
    calls: 0,
    async take(period: string, limit: number) {
      meter.calls += 1;
      const { next, decision } = decideUsage(counter, period, limitOverride ?? limit);
      if (decision.allowed) counter = next;
      return decision;
    },
    async read(period: string, limit: number) {
      return readUsage(counter, period, limitOverride ?? limit);
    },
  };
  return meter;
}

/** A database that answers the plan query, and refuses everything else. */
function planDb(plan: "free" | "pro" | "team", status: "active" | "cancelled" = "active"): Database {
  return {
    async forTenant<T>(_orgId: string, work: (session: TenantSession) => Promise<T>): Promise<T> {
      return work({
        orgId: identity.orgId,
        async query<R extends Row = Row>(text: string): Promise<R[]> {
          if (text.includes("from public.org_plans")) {
            return [{ plan, status, last_event_at: 0 }] as unknown as R[];
          }
          return [] as R[];
        },
      });
    },
  };
}

const deps = (db: Database, usage: UsageMeterClient) => ({
  identity,
  db,
  usage,
  env: {},
  baseUrl: "https://learn-mcp-step-20.example.workers.dev",
});

describe("takeToolCall", () => {
  it("allows a call inside the allowance and counts it", async () => {
    const meter = memoryMeter();
    const gate = await takeToolCall(deps(planDb("free"), meter), "list_orders");
    expect(gate.allowed).toBe(true);
    expect(gate.snapshot).toMatchObject({ used: 1, limit: 100 });
    expect(meter.calls).toBe(1);
  });

  it("refuses a spent allowance with a recoverable message, and does not count the refusal", async () => {
    const meter = memoryMeter(1);
    await takeToolCall(deps(planDb("free"), meter), "list_orders");
    const gate = await takeToolCall(deps(planDb("free"), meter), "list_orders");

    expect(gate.allowed).toBe(false);
    if (gate.allowed) throw new Error("expected a refusal");
    expect(gate.message).toContain("used all 1 calls");
    expect(gate.message).toContain("No data was changed");
    // The meter was asked twice; only the allowed call was stored.
    expect(meter.calls).toBe(2);
  });

  it("refuses a tool the plan does not include before spending a call", async () => {
    const meter = memoryMeter();
    const gate = await takeToolCall(deps(planDb("free"), meter), "bulk_import_orders");

    expect(gate.allowed).toBe(false);
    if (gate.allowed) throw new Error("expected a refusal");
    expect(gate.message).toContain("not part of the Free plan");
    expect(meter.calls).toBe(0);
  });

  it("lets twenty parallel calls through only up to the limit", async () => {
    // The real meter serialises these inside one Durable Object; this memory
    // version does the same because `decideUsage` is one synchronous rule.
    const meter = memoryMeter(5);
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => takeToolCall(deps(planDb("pro"), meter), "list_orders")),
    );

    expect(outcomes.filter((outcome) => outcome.allowed)).toHaveLength(5);
    expect(outcomes.filter((outcome) => !outcome.allowed)).toHaveLength(15);
  });

  it("reads only the caller's own ok, from a tools/call body", () => {
    expect(parseToolCall({ method: "tools/list" })).toBeNull();
    expect(parseToolCall({ method: "tools/call", id: 7, params: { name: "get_my_plan" } })).toEqual({
      id: 7,
      name: "get_my_plan",
    });
  });
});

// ---------------------------------------------------------------------------
// Stripe signatures
// ---------------------------------------------------------------------------

const SECRET = "whsec_test_only_secret";

describe("Stripe webhook signatures", () => {
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });

  it("accepts a signature Stripe would send, and names the body", async () => {
    const now = 1_800_000_000_000;
    const signature = await signStripePayload(body, SECRET, now / 1000);
    const check = await verifyStripeSignature(body, `t=${now / 1000},v1=${signature}`, SECRET, { nowMs: now });
    expect(check.ok).toBe(true);
  });

  it("refuses a body that changed after signing", async () => {
    const now = 1_800_000_000_000;
    const signature = await signStripePayload(body, SECRET, now / 1000);
    const check = await verifyStripeSignature(`${body} `, `t=${now / 1000},v1=${signature}`, SECRET, { nowMs: now });
    expect(check).toMatchObject({ ok: false });
  });

  it("refuses the wrong secret, a stale delivery and a missing header", async () => {
    const now = 1_800_000_000_000;
    const signature = await signStripePayload(body, SECRET, now / 1000);

    expect(await verifyStripeSignature(body, `t=${now / 1000},v1=${signature}`, "whsec_other", { nowMs: now })).toMatchObject({ ok: false });
    expect(await verifyStripeSignature(body, `t=${now / 1000},v1=${signature}`, SECRET, { nowMs: now + 3_600_000 })).toMatchObject({ ok: false });
    expect(await verifyStripeSignature(body, null, SECRET, { nowMs: now })).toMatchObject({ ok: false });
    expect(await verifyStripeSignature(body, `t=${now / 1000},v1=${signature}`, undefined, { nowMs: now })).toMatchObject({ ok: false });
  });

  it("rejects a body that is not an event", () => {
    expect(parseStripeEvent("not json")).toBeNull();
    expect(parseStripeEvent(JSON.stringify({ id: "evt_1" }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The webhook: company from our table, once, in order
// ---------------------------------------------------------------------------

type Seeded = {
  sessions?: Record<string, { orgId: string; plan: string }>;
  plans?: Record<string, { plan: string; status?: string; lastEventAt: number; subscriptionId?: string }>;
};

function billingDb(seed: Seeded) {
  const plans = seed.plans ?? {};
  const sessions = seed.sessions ?? {};
  const events = new Set<string>();
  const queries: { text: string; params: unknown[] }[] = [];

  const run = async <T extends Row = Row>(text: string, params: unknown[] = []): Promise<T[]> => {
    queries.push({ text, params });

    if (text.includes("from public.stripe_checkout_sessions")) {
      const record = sessions[String(params[0])];
      return (record ? [{ org_id: record.orgId, plan: record.plan }] : []) as unknown as T[];
    }

    if (text.includes("from public.org_plans") && text.includes("stripe_subscription_id")) {
      const match = Object.entries(plans).find(([, row]) => row.subscriptionId === params[0]);
      return (match ? [{ org_id: match[0] }] : []) as unknown as T[];
    }

    if (text.includes("insert into public.stripe_events")) {
      const id = String(params[0]);
      if (events.has(id)) return [] as T[];
      events.add(id);
      return [{ event_id: id }] as unknown as T[];
    }

    if (text.includes("from public.org_plans") && text.includes("for update")) {
      const row = plans[String(params[0])];
      return (row ? [{ plan: row.plan, status: row.status ?? "active", last_event_at: row.lastEventAt }] : []) as unknown as T[];
    }

    if (text.includes("insert into public.org_plans") || text.includes("update public.org_plans")) {
      const [orgId, plan, status, customer, subscription, created] = params as [
        string,
        string,
        string,
        string | null,
        string | null,
        number,
      ];
      const row = plans[orgId];
      if (!row || row.lastEventAt > created) return [] as T[];
      row.plan = plan;
      row.status = status;
      row.lastEventAt = created;
      if (customer) row.subscriptionId = customer;
      if (subscription) row.subscriptionId = subscription;
      return [{ plan, status }] as unknown as T[];
    }

    if (text.includes("update public.stripe_events")) return [] as T[];

    return [] as T[];
  };

  const db: Database = {
    async forTenant<T>(_orgId: string, work: (session: TenantSession) => Promise<T>): Promise<T> {
      return work({ orgId: _orgId, query: run });
    },
    async forBilling<T>(work: (session: { query: typeof run }) => Promise<T>): Promise<T> {
      return work({ query: run });
    },
  };

  return { db, plans, events, queries };
}

const event = (overrides: Partial<StripeWebhookEvent> & { type: string }): StripeWebhookEvent => ({
  id: "evt_1",
  created: 1_800_000_000,
  data: { object: {} },
  ...overrides,
});

describe("Stripe webhook", () => {
  it("changes the plan of the company that created the session, not the one in metadata", async () => {
    const { db, plans } = billingDb({
      sessions: { cs_test_a: { orgId: "org_a", plan: "pro" } },
      plans: {
        org_a: { plan: "free", lastEventAt: 0 },
        org_b: { plan: "free", lastEventAt: 0 },
      },
    });

    const outcome = await applyStripeWebhookEvent(
      db,
      event({
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_a",
            customer: "cus_a",
            subscription: "sub_a",
            // A value an attacker could edit in the Stripe dashboard.
            metadata: { org_id: "org_b" },
          },
        },
      }),
    );

    expect(outcome).toMatchObject({ status: "applied", orgId: "org_a", plan: "pro" });
    expect(plans.org_a?.plan).toBe("pro");
    expect(plans.org_b?.plan).toBe("free");
  });

  it("applies the same event only once", async () => {
    const { db, plans } = billingDb({
      sessions: { cs_test_a: { orgId: "org_a", plan: "pro" } },
      plans: { org_a: { plan: "free", lastEventAt: 0 } },
    });
    const completed = event({
      id: "evt_same",
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_a", subscription: "sub_a" } },
    });

    expect(await applyStripeWebhookEvent(db, completed)).toMatchObject({ status: "applied" });
    expect(await applyStripeWebhookEvent(db, completed)).toMatchObject({ status: "duplicate" });
    expect(plans.org_a?.plan).toBe("pro");
  });

  it("does not let an older event undo a newer plan", async () => {
    const { db, plans } = billingDb({
      plans: { org_a: { plan: "team", lastEventAt: 1_800_000_500, subscriptionId: "sub_a" } },
    });

    const outcome = await applyStripeWebhookEvent(
      db,
      event({
        id: "evt_old",
        type: "customer.subscription.deleted",
        created: 1_800_000_400,
        data: { object: { id: "sub_a" } },
      }),
    );

    expect(outcome).toMatchObject({ status: "stale" });
    expect(plans.org_a?.plan).toBe("team");
  });

  it("downgrades to Free when Stripe says the subscription ended", async () => {
    const { db, plans } = billingDb({
      plans: { org_a: { plan: "pro", lastEventAt: 1_700_000_000, subscriptionId: "sub_a" } },
    });

    const outcome = await applyStripeWebhookEvent(
      db,
      event({
        id: "evt_cancel",
        type: "customer.subscription.deleted",
        created: 1_800_000_900,
        data: { object: { id: "sub_a" } },
      }),
    );

    expect(outcome).toMatchObject({ status: "applied", plan: "free" });
    expect(plans.org_a?.plan).toBe("free");
  });

  it("ignores a session this server never created", async () => {
    const { db, plans } = billingDb({ plans: { org_a: { plan: "free", lastEventAt: 0 } } });

    const outcome = await applyStripeWebhookEvent(
      db,
      event({ type: "checkout.session.completed", data: { object: { id: "cs_unknown" } } }),
    );

    expect(outcome).toMatchObject({ status: "ignored" });
    expect(plans.org_a?.plan).toBe("free");
  });
});

// ---------------------------------------------------------------------------
// Cancellation stops queued work
// ---------------------------------------------------------------------------

describe("queued work re-checks the plan", () => {
  it("stops an import before it writes a row when the plan no longer includes imports", async () => {
    const message: ImportMessage = {
      orgId: identity.orgId,
      orgName: identity.orgName,
      userId: identity.userId,
      importId: "imp-1",
      requestId: "req-1",
      batch: 0,
      rows: [
        { row_no: 1, customer_id: "C1", order_date: "2026-01-02", product_id: "P1", quantity: 1, error: null },
      ],
    };

    const written: string[] = [];
    const db: Database = {
      async forTenant<T>(_orgId: string, work: (session: TenantSession) => Promise<T>): Promise<T> {
        return work({
          orgId: identity.orgId,
          async query<R extends Row = Row>(text: string, params: unknown[] = []): Promise<R[]> {
            written.push(text);
            if (text.includes("set status = 'refused'")) {
              return [{ status: "refused", refusal_reason: params[2] }] as unknown as R[];
            }
            return [] as R[];
          },
        });
      },
    };

    const auth = {
      $context: Promise.resolve({
        adapter: {
          findMany: async () => [{ organizationId: identity.orgId, role: "owner" }],
        },
      }),
    } as unknown as Auth;

    const outcome = await processImportMessage(
      {
        auth,
        db,
        planCheck: async () => ({ allowed: false, reason: "The company is on Free, which has no imports." }),
      },
      message,
    );

    expect(outcome).toMatchObject({ status: "refused" });
    // Only the refusal ran: no order, no import row, no claim.
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("set status = 'refused'");
  });
});

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

const stash: BillingTools = {
  snapshot: async () => ({
    plan: PLANS.free,
    status: "active",
    period: "2026-12",
    used: 3,
    limit: 100,
    remaining: 97,
  }),
  startCheckout: async (plan) => ({ url: `https://checkout.stripe.com/c/pay/cs_test_${plan}` }),
};

async function callTool(
  name: string,
  args: Record<string, unknown>,
  options: { who?: Identity; billing?: BillingTools } = {},
): Promise<{ text: string; structured: Record<string, unknown>; isError: boolean }> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: stubAuth,
      identity: options.who ?? identity,
      db: planDb("free"),
      state: memoryUserState(),
      queue: memoryQueue(),
      billing: options.billing ?? stash,
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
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
    {} as Env,
    {} as ExecutionContext,
  );

  const body = (await response.json()) as {
    result?: {
      content?: { type: string; text?: string }[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
  };
  const result = body.result ?? {};
  return {
    text: result.content?.find((block) => block.type === "text")?.text ?? "",
    structured: result.structuredContent ?? {},
    isError: result.isError === true,
  };
}

describe("get_my_plan", () => {
  it("reports the plan, the allowance and what the plan includes", async () => {
    const result = await callTool("get_my_plan", {});
    expect(result.isError).toBe(false);
    expect(result.structured.company).toBe(identity.orgName);

    const cards = (result.structured.cards ?? []) as { kind: string; id: string }[];
    expect(cards.map((card) => card.id)).toEqual(
      expect.arrayContaining(["plan", "used", "remaining", "plans"]),
    );
    expect(result.text).toContain("Free plan");
    expect(result.text).toContain("3 of 100 tool calls used in 2026-12");
    expect(result.text).toContain("upgrade_plan");
  });

  it("builds the screen without a checkout anywhere in it", () => {
    const screen = buildPlanScreen(
      identity,
      { plan: PLANS.free, status: "active", period: "2026-12", used: 1, limit: 100, remaining: 99 },
      { canUpgrade: true, upgradeUrl: null },
    );
    expect(JSON.stringify(screen)).not.toContain("checkout.stripe.com");
  });
});

describe("upgrade_plan", () => {
  it("refuses a member: only an owner or admin can buy a plan", async () => {
    const result = await callTool("upgrade_plan", { plan: "pro" }, { who: member });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Only an owner or admin");
    expect(result.structured.checkout_url).toBeUndefined();
  });

  it("returns a URL-mode elicitation for an owner, and says the plan has not changed yet", async () => {
    const result = await callTool("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(false);

    const elicitation = result.structured.elicitation as { mode?: string; url?: string };
    expect(result.structured.input_required).toBe(true);
    expect(elicitation.mode).toBe("url");
    expect(elicitation.url).toBe("https://checkout.stripe.com/c/pay/cs_test_pro");
    expect(result.text).toContain("never through this chat");
    expect(result.text).toContain("plan changes when Stripe's webhook confirms");
  });

  it("is linked to the plan widget", async () => {
    const handler = createMcpHandler(() =>
      createStockroomServer({
        auth: stubAuth,
        identity,
        db: planDb("free"),
        state: memoryUserState(),
        queue: memoryQueue(),
        billing: stash,
      }),
    );

    const response = await handler(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: {
          host: "localhost:8787",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      {} as Env,
      {} as ExecutionContext,
    );

    const body = (await response.json()) as {
      result?: { tools?: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] };
    };
    const tool = body.result?.tools?.find((candidate) => candidate.name === "get_my_plan");
    expect(tool?._meta?.ui?.resourceUri).toBe(WIDGET_URIS.plan);
  });
});

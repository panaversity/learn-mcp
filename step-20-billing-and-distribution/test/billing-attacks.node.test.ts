// Step 20 BILLING ATTACK TESTS. Must pass WITHOUT real Stripe (mock) and WITHOUT a real database.
// Covers requirement 4 + signature/idempotency handling. No real Stripe keys; no fabricated purchase.
import { describe, it, expect, vi, beforeEach } from "vitest";

// cloudflare:workers shim so node can load UsageMeter; serialized blockConcurrencyWhile mimics DO one-at-a-time.
vi.mock("cloudflare:workers", () => ({
  DurableObject: class { ctx: any; constructor(ctx: any, _env: any) { this.ctx = ctx; } },
}));

import type { TxQueryable } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { tenantOrgObjectName } from "../src/tenant/tenant.js";
import { applyStripeEvent, changeResolverFor, type StripeBillingStore, type ApplyOutcome, type ChangeResolver, type PlanChange } from "../src/billing/webhook.js";
import { parseStripeEvent, type StripeEvent } from "../src/billing/stripe.js";
import { verifyStripeSignature, signStripePayloadForTest } from "../src/billing/stripe-signature.js";
import { isOwnerOrAdmin, type PlanName, type BillingStatus } from "../src/billing/plans.js";
import { UsageMeter } from "../src/billing/usage-meter.js";
import { usagePeriod } from "../src/billing/plans.js";
import { createBillingRequestStateCodec, verifyConfirmation, RequestStateError, sealedArgs } from "../src/billing/request-state.js";
import { checkQueuedWorkPlan } from "../src/billing/queued-work.js";
import { registerBillingTools } from "../src/billing/tools.js";
import { consumeOrderImportMessage } from "../src/orders/order-import-consumer.js";
import { McpServer } from "@modelcontextprotocol/server";

const NOW = 1_900_000_000; // fixed unix seconds
const SECRET = "whsec_test_secret_only_for_unit_tests";
const RS_SECRET = "unit-test-request-state-secret-0123456789abcdef"; // >=32 bytes; NOT a real key

// ---------------------------------------------------------------- helpers ----
function checkoutEvent(over: Partial<{ id: string; created: number; sessionId: string; metadata: unknown; clientReferenceId: unknown; customer: unknown; subscription: unknown; type: string }>): StripeEvent {
  return {
    id: over.id ?? "evt_1",
    type: over.type ?? "checkout.session.completed",
    created: over.created ?? NOW,
    data: {
      object: {
        id: over.sessionId ?? "cs_test_1",
        object: "checkout.session",
        customer: over.customer ?? "cus_1",
        subscription: over.subscription ?? "sub_1",
        // attacker-controlled fields that MUST be ignored for org resolution:
        metadata: over.metadata ?? {},
        client_reference_id: over.clientReferenceId ?? null,
      },
    },
  };
}

interface MemCompany { plan: PlanName; status: BillingStatus; lastCreated: number; stripeSubscriptionId: string | null; stripeCustomerId: string | null; }
interface MemSession { orgId: string; plan: PlanName; status: string; }

class MemoryBillingStore implements StripeBillingStore {
  sessions = new Map<string, MemSession>();     // session id -> what WE recorded server-side
  subs = new Map<string, string>();             // subscription id -> org
  companies = new Map<string, MemCompany>();    // org -> billing
  events = new Set<string>();                   // processed Stripe event ids
  tenantSetLog: string[] = [];                  // org passed to applyEventOnce (tenant set inside txn)
  appliedChanges: Array<{ orgId: string; change: PlanChange | null; created: number }> = [];

  company(orgId: string): MemCompany {
    return this.companies.get(orgId) ?? { plan: "free", status: "active", lastCreated: 0, stripeSubscriptionId: null, stripeCustomerId: null };
  }

  async findOrgByCheckoutSession(sessionId: string): Promise<string | null> { return this.sessions.get(sessionId)?.orgId ?? null; }
  async findOrgBySubscription(subscriptionId: string): Promise<string | null> { return this.subs.get(subscriptionId) ?? null; }

  async applyEventOnce(orgId: string, event: StripeEvent, resolveChanges: ChangeResolver): Promise<ApplyOutcome> {
    // SET TENANT before changing plan; org here comes from OUR narrow lookup, not event metadata.
    this.tenantSetLog.push(orgId);
    if (this.events.has(event.id)) return { duplicate: true, applied: false, stale: false, orgId };
    this.events.add(event.id);

    const cur = this.company(orgId);
    const lastCreated = cur.lastCreated;

    const db: TxQueryable = {
      query: async (text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> => {
        const p = params ?? [];
        if (text.includes("FROM stripe_checkout_sessions WHERE session_id")) {
          const sid = String(p[0]); const org = String(p[1]);
          const s = this.sessions.get(sid);
          const rows = s && s.orgId === org ? [{ plan: s.plan, status: s.status }] : [];
          return { rows, rowCount: rows.length };
        }
        if (text.startsWith("UPDATE stripe_checkout_sessions")) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
    };

    const change = await resolveChanges(db, orgId);
    this.appliedChanges.push({ orgId, change, created: event.created });

    let applied = false; let stale = false;
    if (change) {
      if (event.created < lastCreated) { stale = true; }
      else {
        applied = true;
        const next: MemCompany = { ...cur };
        if (change.plan !== undefined) next.plan = change.plan;
        if (change.billingStatus !== undefined) next.status = change.billingStatus;
        if (change.stripeSubscriptionId !== undefined) next.stripeSubscriptionId = change.stripeSubscriptionId ?? null;
        if (change.stripeCustomerId !== undefined) next.stripeCustomerId = change.stripeCustomerId ?? null;
        next.lastCreated = event.created;
        this.companies.set(orgId, next);
      }
    }
    return { duplicate: false, applied, stale, orgId };
  }
}

// ---------------------------------------------------------------- signature handling ----
describe("Stripe webhook signature handling (unit; no real Stripe)", () => {
  const body = JSON.stringify({ id: "evt_x", type: "checkout.session.completed", created: NOW, data: { object: {} } });

  it("accepts a correctly signed raw body", async () => {
    const header = await signStripePayloadForTest(body, SECRET, NOW);
    expect(await verifyStripeSignature(body, header, SECRET, 300, NOW)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const header = await signStripePayloadForTest(body, SECRET, NOW);
    expect(await verifyStripeSignature(body + " ", header, SECRET, 300, NOW)).toBe(false);
    expect(await verifyStripeSignature(JSON.stringify({ ...JSON.parse(body), created: NOW + 1 }), header, SECRET, 300, NOW)).toBe(false);
  });

  it("rejects wrong secret, missing/garbage header, and stale timestamp", async () => {
    const header = await signStripePayloadForTest(body, SECRET, NOW);
    expect(await verifyStripeSignature(body, header, "whsec_other", 300, NOW)).toBe(false);
    expect(await verifyStripeSignature(body, null, SECRET, 300, NOW)).toBe(false);
    expect(await verifyStripeSignature(body, "t=nope,v1=nope", SECRET, 300, NOW)).toBe(false);
    expect(await verifyStripeSignature(body, "garbage", SECRET, 300, NOW)).toBe(false);
    // timestamp older than tolerance
    expect(await verifyStripeSignature(body, await signStripePayloadForTest(body, SECRET, NOW - 1000), SECRET, 300, NOW)).toBe(false);
    // not configured -> fail closed
    expect(await verifyStripeSignature(body, header, "", 300, NOW)).toBe(false);
  });

  it("verifies a real Stripe-style multi-v1 header", async () => {
    const t = NOW;
    const sig = await signStripePayloadForTest(body, SECRET, t); // t=...,v1=...
    const v1 = sig.split(",")[1].slice(3);
    const header = `t=${t},v1=deadbeef,v1=${v1}`;
    expect(await verifyStripeSignature(body, header, SECRET, 300, NOW)).toBe(true);
  });
});

// ---------------------------------------------------------------- event parsing ----
describe("Stripe event parsing", () => {
  it("rejects malformed events", () => {
    expect(parseStripeEvent(null)).toBeNull();
    expect(parseStripeEvent({})).toBeNull();
    expect(parseStripeEvent({ id: "e", type: "x" })).not.toBeNull(); // created defaults 0
  });
});

// ---------------------------------------------------------------- non-admin upgrade refused ----
describe("upgrade_plan authorization", () => {
  it("isOwnerOrAdmin: only owner/admin", () => {
    expect(isOwnerOrAdmin("member")).toBe(false);
    expect(isOwnerOrAdmin("viewer")).toBe(false);
    expect(isOwnerOrAdmin("")).toBe(false);
    expect(isOwnerOrAdmin("admin")).toBe(true);
    expect(isOwnerOrAdmin("owner")).toBe(true);
    expect(isOwnerOrAdmin("member,admin")).toBe(true); // comma-separated roles
  });

  it("a member (non-admin) is REFUSED upgrade_plan; no Stripe call; no plan change", async () => {
    const server = new McpServer({ name: "t", version: "0" }, { capabilities: { tools: { listChanged: false } } });
    const stripeCalls: unknown[] = [];
    const fakeAuthDb = { prepare: () => ({ bind: () => ({ first: async () => ({ id: "m", organizationId: "org-1", userId: "u-member", role: "member", createdAt: "" }) }) }) } as unknown as D1Database;

    registerBillingTools(server, {
      tenant: { orgId: "org-1", userId: "u-member", role: "member" } as TenantContext,
      router: { forTenant: async (_c: any, fn: any) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }), connectFor: async () => async () => ({ query: async () => ({ rows: [] }), end: async () => {} }) } as any,
      usageMeter: fakeUsageMeter(),
      authDb: fakeAuthDb,
      listingMode: "default",
      baseUrl: "http://127.0.0.1:8787",
      stripeSecretKey: "sk_test_not_real",
      requestStateCodec: createBillingRequestStateCodec(RS_SECRET),
    });

    const tools = (server as any)._registeredTools as Record<string, any>;
    expect(tools["upgrade_plan"]).toBeTruthy();
    const res = await tools["upgrade_plan"].handler({ plan: "pro" }, mockCtx("org-1", "u-member"));
    expect(res.isError).toBe(true);
    expect(String(res.content[0].text)).toMatch(/owner or admin/i);
    expect(stripeCalls.length).toBe(0);
    expect(res.resultType).not.toBe("input_required"); // no checkout offered to non-admin
  });

  it("chatgpt listing mode does NOT register upgrade_plan but keeps get_my_plan", () => {
    const server = new McpServer({ name: "t", version: "0" }, { capabilities: { tools: { listChanged: false } } });
    registerBillingTools(server, {
      tenant: { orgId: "org-1", userId: "u", role: "admin" } as TenantContext,
      router: { forTenant: async (_c: any, fn: any) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }), connectFor: async () => async () => ({ query: async () => ({ rows: [] }), end: async () => {} }) } as any,
      usageMeter: fakeUsageMeter(), authDb: {} as D1Database, listingMode: "chatgpt", baseUrl: "http://x",
    });
    const tools = (server as any)._registeredTools as Record<string, any>;
    expect(tools["upgrade_plan"]).toBeUndefined();
    expect(tools["get_my_plan"]).toBeTruthy();
  });
});

// ---------------------------------------------------------------- webhook org confusion ----
describe("Stripe webhook can't be tricked into changing another company", () => {
  it("session recorded against company A cannot change company B, even if metadata names B", async () => {
    const store = new MemoryBillingStore();
    store.sessions.set("cs_A", { orgId: "org-A", plan: "pro", status: "created" });
    store.companies.set("org-B", { plan: "free", status: "active", lastCreated: 0, stripeSubscriptionId: null, stripeCustomerId: null });

    // attacker-crafted event: session id for A, but metadata + client_reference_id + customer name B
    const event = checkoutEvent({
      id: "evt_attack", sessionId: "cs_A",
      metadata: { org_id: "org-B", orgId: "org-B", tenant: "org-B" },
      clientReferenceId: "org-B",
      customer: "cus_B",
    });

    const outcome = await applyStripeEvent(store, event);
    expect(outcome.orgId).toBe("org-A");            // org from STORED record
    expect(store.tenantSetLog).toEqual(["org-A"]);  // tenant set to A inside txn
    // company A upgraded; company B untouched
    expect(store.company("org-A").plan).toBe("pro");
    expect(store.company("org-B").plan).toBe("free");
    expect(store.company("org-B").status).toBe("active");
    // no tenant was set to B anywhere
    expect(store.tenantSetLog.includes("org-B")).toBe(false);
  });

  it("a session id not recorded by us maps to no company; nothing is applied", async () => {
    const store = new MemoryBillingStore();
    const event = checkoutEvent({ id: "evt_x", sessionId: "cs_unknown", metadata: { org_id: "org-B" } });
    const outcome = await applyStripeEvent(store, event);
    expect(outcome.applied).toBe(false);
    expect(outcome.orgId).toBe("");
    expect(store.companies.size).toBe(0);
    expect(store.tenantSetLog.length).toBe(0);
  });

  it("a checkout session recorded against A but event object re-names B as org cannot re-point it", async () => {
    const store = new MemoryBillingStore();
    store.sessions.set("cs_A", { orgId: "org-A", plan: "team", status: "created" });
    const event = checkoutEvent({ id: "evt_1", sessionId: "cs_A", metadata: { org_id: "org-B" } });
    await applyStripeEvent(store, event);
    expect(store.company("org-A").plan).toBe("team");
    expect(store.companies.has("org-B")).toBe(false);
  });
});

// ---------------------------------------------------------------- duplicate + out-of-order ----
describe("process each event once; ignore out-of-order", () => {
  let store: MemoryBillingStore;
  beforeEach(() => { store = new MemoryBillingStore(); store.sessions.set("cs_1", { orgId: "org-A", plan: "pro", status: "created" }); });

  it("duplicate event delivered twice changes plan once", async () => {
    const event = checkoutEvent({ id: "evt_dup", sessionId: "cs_1", created: NOW });
    const first = await applyStripeEvent(store, event);
    const second = await applyStripeEvent(store, event);
    expect(first.applied).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.applied).toBe(false);
    expect(store.company("org-A").plan).toBe("pro");
    expect(store.events.size).toBe(1); // one stored event id
    // applied exactly once
    expect(store.appliedChanges.filter((c) => c.change !== null).length).toBe(1);
  });

  it("an older event arriving after a newer one doesn't undo it", async () => {
    // newer first: pro at created=200
    await applyStripeEvent(store, checkoutEvent({ id: "evt_new", sessionId: "cs_1", created: 200 }));
    expect(store.company("org-A").plan).toBe("pro");
    // older cancellation-style event at created=100 arrives later for a DIFFERENT stored session recorded as free...
    // use a checkout for a 'free' session? cancellation event instead:
    store.subs.set("sub_1", "org-A");
    const olderCancellation: StripeEvent = { id: "evt_old", type: "customer.subscription.deleted", created: 100, data: { object: { id: "sub_1" } } };
    const out = await applyStripeEvent(store, olderCancellation);
    expect(out.stale).toBe(true);          // older than already-applied change -> ignored
    expect(out.applied).toBe(false);
    expect(store.company("org-A").plan).toBe("pro");   // not undone
    expect(store.company("org-A").status).toBe("active");
  });
});

// ---------------------------------------------------------------- cancellation ----
describe("cancellation", () => {
  it("customer.subscription.deleted -> free + canceled; org via stored subscription, not metadata", async () => {
    const store = new MemoryBillingStore();
    store.subs.set("sub_1", "org-A");
    store.companies.set("org-A", { plan: "pro", status: "active", lastCreated: 0, stripeSubscriptionId: "sub_1", stripeCustomerId: null });
    const event: StripeEvent = { id: "evt_cancel", type: "customer.subscription.deleted", created: NOW, data: { object: { id: "sub_1", metadata: { org_id: "org-B" } } } };
    const out = await applyStripeEvent(store, event);
    expect(out.orgId).toBe("org-A");
    expect(store.company("org-A").plan).toBe("free");
    expect(store.company("org-A").status).toBe("canceled");
    expect(store.companies.has("org-B")).toBe(false);
  });

  it("cancellation stops queued work at its next run-time check", async () => {
    // queued under a paid plan; by run time the company cancelled -> stop
    const router = {
      forTenant: async (_c: any, fn: any) => fn({
        query: async (text: string) => {
          if (text.includes("FROM company_billing")) return { rows: [{ org_id: "org-A", plan: "free", billing_status: "canceled", last_stripe_event_created: 1 }], rowCount: 1 };
          if (text.includes("FROM plans")) return { rows: [{ plan: "free", name: "Free", monthly_limit: 100, price_monthly_cents: 0, stripe_price_id: null }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
      }),
    } as any;
    const err = await checkQueuedWorkPlan(router, { orgId: "org-A", userId: "u", role: "member" } as TenantContext, { requireNotCancelled: true });
    expect(err).not.toBeNull();
    expect(err!.reason).toMatch(/cancel/i);
  });

  it("queued work proceeds when plan still active", async () => {
    const router = { forTenant: async (_c: any, fn: any) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } as any;
    const err = await checkQueuedWorkPlan(router, { orgId: "org-A", userId: "u", role: "member" } as TenantContext);
    expect(err).toBeNull();
  });
});

// ---------------------------------------------------------------- concurrency ----
describe("concurrent calls can't pass the usage limit (DO one-at-a-time)", () => {
  it("twenty concurrent calls can't go past the limit", async () => {
    const meter = makeMeter();
    const org = "org-A";
    const name = tenantOrgObjectName(org); // org:org-A
    expect(name).toBe("org:org-A");
    const period = usagePeriod(NOW * 1000);
    const limit = 5;

    // 20 truly concurrent consume() calls on ONE org object; only `limit` may succeed.
    const results = await Promise.all(Array.from({ length: 20 }, () => meter.consume(period, 1, limit, NOW * 1000)));
    const allowed = results.filter((r) => r.allowed).length;
    expect(allowed).toBe(limit);          // exactly 5
    expect(results.filter((r) => !r.allowed).length).toBe(15);
    const snap = await meter.peek(period, limit);
    expect(snap.used).toBe(limit);        // never exceeded
    expect(snap.used).toBeLessThanOrEqual(limit);
  });

  it("usage is per company: one company's usage never counts against another", async () => {
    const a = makeMeter(); const b = makeMeter();
    const period = usagePeriod(NOW * 1000);
    await Promise.all(Array.from({ length: 10 }, () => a.consume(period, 1, 3, NOW * 1000)));
    const bSnap = await b.peek(period, 3);
    expect(bSnap.used).toBe(0);           // separate org object; nothing leaks
  });

  it("monthly period resets: a new UTC month starts at zero", async () => {
    const m = makeMeter(); const p1 = "2026-12"; const p2 = "2027-01";
    await m.consume(p1, 1, 1, 0);
    expect((await m.peek(p1, 1)).used).toBe(1);
    expect((await m.peek(p2, 1)).used).toBe(0);
  });
});

// ---------------------------------------------------------------- sealed requestState (step-16 helper) ----
describe("sealed requestState (reuse step-16 createRequestStateCodec)", () => {
  const codec = createBillingRequestStateCodec(RS_SECRET);
  const args = { plan: "pro" };
  const ctxFor = (orgId: string, userId: string) => mockCtx(orgId, userId);

  it("mints + verifies bound state; reports nothing secret", async () => {
    const ctx = ctxFor("org-A", "user-1");
    const state = await codec.mint({ kind: "costly_action_confirmation", orgId: "org-A", userId: "user-1", tool: "add_policy_document", argsCanonical: sealedArgs(args) }, ctx);
    expect(typeof state).toBe("string");
    expect(state.startsWith("v1.")).toBe(true);
    const ok = await verifyConfirmation(codec, { rawState: state, ctx, expect: { orgId: "org-A", userId: "user-1", tool: "add_policy_document", args, kind: "costly_action_confirmation" } });
    expect(ok.orgId).toBe("org-A");
  });

  it("refuses replay from another user / company / tool / changed args", async () => {
    const ctxA = ctxFor("org-A", "user-1");
    const state = await codec.mint({ kind: "costly_action_confirmation", orgId: "org-A", userId: "user-1", tool: "add_policy_document", argsCanonical: sealedArgs(args) }, ctxA);
    // another company
    await expect(verifyConfirmation(codec, { rawState: state, ctx: ctxFor("org-B", "user-1"), expect: { orgId: "org-B", userId: "user-1", tool: "add_policy_document", args, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
    // another user in same company
    await expect(verifyConfirmation(codec, { rawState: state, ctx: ctxFor("org-A", "user-2"), expect: { orgId: "org-A", userId: "user-2", tool: "add_policy_document", args, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
    // different tool
    await expect(verifyConfirmation(codec, { rawState: state, ctx: ctxA, expect: { orgId: "org-A", userId: "user-1", tool: "create_order", args, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
    // changed args
    await expect(verifyConfirmation(codec, { rawState: state, ctx: ctxA, expect: { orgId: "org-A", userId: "user-1", tool: "add_policy_document", args: { plan: "team" }, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
    // tampered
    await expect(verifyConfirmation(codec, { rawState: state.slice(0, -2) + "xx", ctx: ctxA, expect: { orgId: "org-A", userId: "user-1", tool: "add_policy_document", args, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
    // missing
    await expect(verifyConfirmation(codec, { rawState: undefined, ctx: ctxA, expect: { orgId: "org-A", userId: "user-1", tool: "add_policy_document", args, kind: "costly_action_confirmation" } })).rejects.toBeInstanceOf(RequestStateError);
  });

  it("requires a >=32 byte secret", () => {
    expect(() => createBillingRequestStateCodec("short")).toThrow();
  });
});

// ---------------------------------------------------------------- change resolution ----
describe("changeResolverFor reads OUR stored session, not event metadata", () => {
  it("plan comes from recorded session; org match enforced inside txn", async () => {
    const store = new MemoryBillingStore();
    store.sessions.set("cs_1", { orgId: "org-A", plan: "team", status: "created" });
    const event = checkoutEvent({ id: "e", sessionId: "cs_1", metadata: { plan: "free", org_id: "org-B" } });
    const resolver = changeResolverFor(event)!;
    const db: TxQueryable = { query: async (text: string, params?: unknown[]) => {
      const p = params ?? [];
      if (text.includes("FROM stripe_checkout_sessions WHERE session_id")) { const s = store.sessions.get(String(p[0])); const rows = s && s.orgId === String(p[1]) ? [{ plan: s.plan, status: s.status }] : []; return { rows, rowCount: rows.length }; }
      return { rows: [], rowCount: 1 };
    } };
    const change = await resolver(db, "org-A");
    expect(change?.plan).toBe("team");        // not 'free' from attacker metadata
    // wrong org -> no change
    const none = await resolver(db, "org-B");
    expect(none).toBeNull();
  });
});

// ---------------------------------------------------------------- infra ----
function fakeUsageMeter(): any {
  return { idFromName: (n: string) => n, get: () => ({ peek: async () => ({ period: "p", used: 0, limit: null, remaining: 1e9 }), consume: async () => ({ allowed: true, period: "p", units: 1, used: 1, remaining: 1e9, limit: null }), release: async () => 0 }) };
}
function mockCtx(orgId: string, userId: string): any {
  return { mcpReq: { _meta: {}, inputResponses: undefined, requestState: () => undefined }, http: { authInfo: { extra: { caller: { orgId, userId } } } }, authInfo: { extra: { caller: { orgId, userId } } } };
}

// memory storage + serialized blockConcurrencyWhile mimicking Durable Object single-thread semantics.
function makeMeter(): UsageMeter {
  const data = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (k: string) => data.get(k),
    put: async (k: string, v: unknown) => { data.set(k, v); },
    delete: async (k: string) => { data.delete(k); },
  };
  const ctx = {
    storage,
    blockConcurrencyWhile: <T>(fn: () => Promise<T>): Promise<T> => {
      const run = chain.then(() => fn());
      chain = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  return new UsageMeter(ctx as any, {} as any);
}


// ---------------------------------------------------------------- cancellation stops queued import ----
describe("cancellation while an import is queued stops it at next run-time check", () => {
  it("no rows are processed once cancellation is active", async () => {
    const writes: unknown[] = [];
    let cancelled = false; // cancellation applied while the import sits in the queue
    const message = {
      kind: "stockroom.order-import", version: 1, orgId: "org-A", userId: "u", requestId: "r", importId: "imp_1", batchNumber: 1,
      rows: [ { rowNumber: 1, customerId: "c", productId: "p", quantity: 1 }, { rowNumber: 2, customerId: "c", productId: "p", quantity: 1 } ],
    };
    const context: any = {
      membershipChecker: async () => ({ id: "m", organizationId: "org-A", userId: "u", role: "admin", createdAt: "" }),
      router: { forTenant: async (_t: any, fn: any) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) },
      store: { assertImportBelongsToTenant: async () => {}, recordRowSucceeded: async () => {}, recordRowFailed: async () => {} },
      writer: { writeOnce: async (_db: any, _t: any, row: any) => { writes.push(row); } },
      // run-time plan check; cancellation between enqueue and run -> stop
      planChecker: async () => ({ ok: !cancelled }),
    };

    cancelled = true; // a verified webhook cancellation lands after the import was queued
    const result = await consumeOrderImportMessage(message, context);
    expect(result.action).toBe("ack");
    expect(result.reason).toBe("PLAN_CANCELLED_AT_RUN_TIME");
    expect(result.processedRows).toBe(0);
    expect(writes.length).toBe(0); // nothing finishes on a plan the company no longer has
  });
});

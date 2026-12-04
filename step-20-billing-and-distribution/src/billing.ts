/**
 * Step 20: plans, the plan check on every call, and the Stripe webhook.
 *
 * The rule this module exists for: **the server decides, on every tool call,
 * whether this company's plan allows it.** Not the model, not the widget, and
 * not a banner in the chat. So the check sits in front of the tools (see
 * `guardToolCall` and its use in src/index.ts), and the plan itself is a row in
 * Neon, scoped by row-level security like every other business table.
 *
 * Three pieces:
 *
 * 1. **Plans.** A small catalogue (free, pro, team) with a monthly call
 *    allowance and three features. The catalogue is code because it is
 *    deployment configuration; a company's *current* plan is data.
 * 2. **Usage.** Counted per company per month in a Durable Object
 *    (src/usage-meter.ts), so two parallel calls cannot both slip past the limit.
 * 3. **Payment.** A Checkout session created on the server for an admin's
 *    company, and a webhook that changes the plan only when Stripe says so. The
 *    plan is never changed by the tool that started the checkout.
 *
 * What a webhook may and may not trust:
 * - It trusts the signature (src/stripe.ts) and the event id.
 * - It finds the company in **our** table (`stripe_checkout_sessions`) from the
 *   session id, never from metadata the browser or Stripe's dashboard could edit.
 * - It ignores a duplicate event and an event older than the plan change already
 *   applied, so a redelivery or a late arrival cannot undo a newer state.
 */

import type { Database } from "./db";
import { isAdmin, type Identity } from "./identity";
import { redactSecrets } from "./security";
import { StripeSetupError, createCheckoutSession, type StripeEnv } from "./stripe";
import {
  type UsageDecision,
  type UsageMeterClient,
  readUsage,
  usagePeriod,
} from "./usage-meter";

// ---------------------------------------------------------------------------
// 1. Plans
// ---------------------------------------------------------------------------

export type PlanId = "free" | "pro" | "team";
export const PLAN_IDS = ["free", "pro", "team"] as const;

export type PlanStatus = "active" | "past_due" | "cancelled";

export type PlanFeatures = {
  dashboard: boolean;
  imports: boolean;
  reports: boolean;
};

export type Plan = {
  id: PlanId;
  name: string;
  /** Calls allowed per calendar month, counted per company. */
  callsPerMonth: number;
  /** USD per month, for the comparison table on the plan screen. */
  priceUsd: number;
  features: PlanFeatures;
  /** One line a person reads to choose. */
  blurb: string;
};

/**
 * The three plans. The limits are chosen against the real costs of this stack:
 * a Workers request and a Neon query are cheap, a year-end report reads a lot of
 * pages, and an import writes thousands of rows. Free is a trial that cannot run
 * the expensive work; Pro is one busy company; Team is a distributor with
 * several people importing daily.
 */
export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    callsPerMonth: 100,
    priceUsd: 0,
    features: { dashboard: true, imports: false, reports: false },
    blurb: "Try the assistant: questions, lists, a dashboard, and up to 100 calls a month.",
  },
  pro: {
    id: "pro",
    name: "Pro",
    callsPerMonth: 2_000,
    priceUsd: 29,
    features: { dashboard: true, imports: true, reports: true },
    blurb: "One growing company: bulk imports, year-end reports and 2,000 calls a month.",
  },
  team: {
    id: "team",
    name: "Team",
    callsPerMonth: 10_000,
    priceUsd: 99,
    features: { dashboard: true, imports: true, reports: true },
    blurb: "A distributor with several reps importing daily: 10,000 calls a month.",
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

/** Tools that need a plan feature, not only an allowance. */
export const PLAN_GATED_TOOLS: Record<string, keyof PlanFeatures> = {
  bulk_import_orders: "imports",
  start_sales_report: "reports",
  generate_sales_report: "reports",
  open_dashboard: "dashboard",
};

/**
 * Tools that must keep working when the allowance is spent: the person has to be
 * able to see what happened and upgrade. Neither touches business data.
 */
export const GUARD_EXEMPT_TOOLS: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan"]);

/** A company's plan row, as stored. A company with no row is on Free. */
export type PlanRecord = { plan: PlanId; status: PlanStatus; lastEventAt: number };

export const READ_PLAN_SQL = `select plan, status, last_event_at
  from public.org_plans
  where org_id = $1`;

export function planFromRow(row: Record<string, unknown> | undefined): PlanRecord {
  const plan = isPlanId(row?.plan) ? row.plan : "free";
  const status =
    row?.status === "past_due" || row?.status === "cancelled" ? row.status : "active";
  const lastEventAt = Number(row?.last_event_at ?? 0) || 0;
  return { plan, status, lastEventAt };
}

/**
 * One feature question, asked the same way everywhere: the plan row is data, the
 * catalogue is code, and a company without a row is Free.
 */
export function planAllows(record: PlanRecord, feature: keyof PlanFeatures): boolean {
  return PLANS[record.plan].features[feature];
}

/** Read the caller's plan. The company comes from the verified token. */
export async function readPlan(db: Database, orgId: string): Promise<PlanRecord> {
  const [row] = await db.forTenant(orgId, ({ query }) =>
    query<Record<string, unknown>>(READ_PLAN_SQL, [orgId]),
  );
  return planFromRow(row);
}

// ---------------------------------------------------------------------------
// 2. The plan check
// ---------------------------------------------------------------------------

export type PlanSnapshot = {
  plan: Plan;
  status: PlanStatus;
  period: string;
  used: number;
  limit: number;
  remaining: number;
};

export type BillingDeps = {
  identity: Identity;
  db: Database;
  usage: UsageMeterClient;
  env: StripeEnv;
  /** This Worker's origin, for the Checkout return pages. */
  baseUrl: string;
};

function snapshot(record: PlanRecord, usage: UsageDecision): PlanSnapshot {
  return {
    plan: PLANS[record.plan],
    status: record.status,
    period: usage.period,
    used: usage.used,
    limit: usage.limit,
    remaining: usage.remaining,
  };
}

/** Plan and usage, without spending a call. `get_my_plan` uses this. */
export async function readPlanSnapshot(
  deps: BillingDeps,
  now: number = Date.now(),
): Promise<PlanSnapshot> {
  const record = await readPlan(deps.db, deps.identity.orgId);
  const plan = PLANS[record.plan];
  const usage = await deps.usage.read(usagePeriod(now), plan.callsPerMonth);
  return snapshot(record, usage);
}

export type CallGate =
  | { allowed: true; snapshot: PlanSnapshot }
  | { allowed: false; snapshot: PlanSnapshot; message: string };

function upgradeHint(identity: Identity, url: string | null): string {
  if (!isAdmin(identity)) {
    return `Ask an owner or admin of ${identity.orgName} to upgrade the plan; your role is ${identity.role}.`;
  }
  if (url) {
    return `Open Stripe Checkout to upgrade (card details go to Stripe, never through this chat): ${url}`;
  }
  return "Ask me to upgrade the plan and I will send a Stripe Checkout link, or set the Stripe keys on this server first.";
}

/**
 * The check in front of every tool call.
 *
 * Order matters: a feature the plan does not include is refused before a call is
 * counted, so a Free company asking for an import does not also lose one of its
 * hundred questions. A missing plan row means Free, never "no limit".
 */
export async function takeToolCall(
  deps: BillingDeps,
  toolName: string,
  now: number = Date.now(),
): Promise<CallGate> {
  const record = await readPlan(deps.db, deps.identity.orgId);
  const plan = PLANS[record.plan];
  const period = usagePeriod(now);

  const feature = PLAN_GATED_TOOLS[toolName];
  if (feature && !plan.features[feature]) {
    const usage = await deps.usage.read(period, plan.callsPerMonth);
    const what =
      feature === "imports"
        ? "Bulk order imports"
        : feature === "reports"
          ? "Year-end sales reports"
          : "The sales dashboard";
    return {
      allowed: false,
      snapshot: snapshot(record, usage),
      message: [
        `${what} are not part of the ${plan.name} plan for ${deps.identity.orgName}.`,
        `Plans: ${PLAN_IDS.map((id) => `${PLANS[id].name} ($${PLANS[id].priceUsd}/month, ${PLANS[id].callsPerMonth} calls)`).join(", ")}.`,
        upgradeHint(deps.identity, null),
      ].join("\n\n"),
    };
  }

  const usage = await deps.usage.take(period, plan.callsPerMonth);
  if (usage.allowed) return { allowed: true, snapshot: snapshot(record, usage) };

  return {
    allowed: false,
    snapshot: snapshot(record, usage),
    message: [
      `${deps.identity.orgName} has used all ${usage.limit} calls in the ${plan.name} plan for ${usage.period} (${usage.used} of ${usage.limit}).`,
      "No data was changed by this call.",
      upgradeHint(deps.identity, null),
    ].join("\n\n"),
  };
}

/**
 * The JSON-RPC `tools/call` in a request body, if this request is one.
 *
 * The gate runs on the request rather than inside each tool, so a tool added
 * later cannot forget it. Batch requests and other JSON-RPC methods pass
 * through untouched.
 */
export function parseToolCall(body: unknown): { id: unknown; name: string } | null {
  if (!body || typeof body !== "object") return null;
  const request = body as { method?: unknown; id?: unknown; params?: { name?: unknown } };
  if (request.method !== "tools/call") return null;
  const name = request.params?.name;
  if (typeof name !== "string" || !name) return null;
  return { id: request.id ?? null, name };
}

// ---------------------------------------------------------------------------
// 3. Checkout and the webhook
// ---------------------------------------------------------------------------

export const RECORD_CHECKOUT_SQL = `insert into public.stripe_checkout_sessions
    (session_id, org_id, plan, created_by)
  values ($1, $2, $3, $4)
  on conflict (session_id) do nothing`;

export const CHECKOUT_BY_SESSION_SQL = `select org_id, plan, created_by, created_at
  from public.stripe_checkout_sessions
  where session_id = $1`;

export const ORG_BY_SUBSCRIPTION_SQL = `select org_id
  from public.org_plans
  where stripe_subscription_id = $1`;

export const EVENT_INSERT_SQL = `insert into public.stripe_events
    (event_id, org_id, type, event_created)
  values ($1, $2, $3, $4)
  on conflict (event_id) do nothing
  returning event_id`;

export const PLAN_FOR_UPDATE_SQL = `select plan, status, last_event_at
  from public.org_plans
  where org_id = $1
  for update`;

// One statement, so the first payment (a company with no plan row yet) and every
// later change take the same path. The `where` on the conflict branch is the
// ordering rule: an event at least as new as the applied one wins, an older one
// changes nothing and returns no row.
export const APPLY_PLAN_SQL = `insert into public.org_plans
    (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at)
  values ($1, $2, $3, $4, $5, $6)
  on conflict (org_id) do update
  set plan = excluded.plan,
      status = excluded.status,
      stripe_customer_id = coalesce(excluded.stripe_customer_id, public.org_plans.stripe_customer_id),
      stripe_subscription_id = coalesce(excluded.stripe_subscription_id, public.org_plans.stripe_subscription_id),
      last_event_at = excluded.last_event_at,
      updated_at = now()
  where public.org_plans.last_event_at <= excluded.last_event_at
  returning plan, status`;

export const MARK_EVENT_APPLIED_SQL = `update public.stripe_events
  set applied = true
  where org_id = $1 and event_id = $2`;

/**
 * Start a Checkout for the signed-in company.
 *
 * Owner and admin only: a member must not be able to spend the company's money,
 * and the check is here, on the server, not in the prompt. The session id is
 * recorded against the company before the link is returned; the webhook finds the
 * company from that row.
 */
export async function startCheckout(
  deps: BillingDeps,
  plan: "pro" | "team",
): Promise<{ url: string } | { error: string }> {
  const identity = deps.identity;

  if (!isAdmin(identity)) {
    return {
      error: `Only an owner or admin of ${identity.orgName} can change its plan; your role is ${identity.role}. Ask an admin to upgrade. Nothing was charged.`,
    };
  }

  let session;
  try {
    session = await createCheckoutSession(deps.env, {
      plan,
      orgId: identity.orgId,
      userId: identity.userId,
      baseUrl: deps.baseUrl,
    });
  } catch (error) {
    if (error instanceof StripeSetupError) return { error: error.message };
    return {
      error: `Stripe could not be reached: ${redactSecrets(error instanceof Error ? error.message : String(error))} Nothing was charged; try again in a moment.`,
    };
  }

  try {
    await deps.db.forTenant(identity.orgId, ({ query }) =>
      query(RECORD_CHECKOUT_SQL, [session.id, identity.orgId, plan, identity.userId]),
    );
  } catch (error) {
    return {
      error: `The checkout page was created but this server could not record it, so it was not offered: ${redactSecrets(error instanceof Error ? error.message : String(error))} Nothing was charged. Try again.`,
    };
  }

  return { url: session.url };
}

export type StripeWebhookEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

/** A shape check on the parsed body. The signature has already been verified. */
export function parseStripeEvent(raw: string): StripeWebhookEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const event = parsed as Partial<StripeWebhookEvent> | null;
  if (!event || typeof event.id !== "string" || !event.id) return null;
  if (typeof event.type !== "string" || !event.type) return null;
  if (typeof event.created !== "number") return null;
  const object = (event.data as { object?: unknown } | undefined)?.object;
  if (!object || typeof object !== "object") return null;

  return {
    id: event.id,
    type: event.type,
    created: event.created,
    data: { object: object as Record<string, unknown> },
  };
}

export type ApplyOutcome =
  | { status: "applied"; orgId: string; plan: PlanId }
  | { status: "duplicate" }
  | { status: "stale"; orgId: string }
  | { status: "ignored"; reason: string };

/**
 * The webhook's whole job: turn one verified Stripe event into one plan change,
 * exactly once.
 *
 * Finding the company uses a webhook-only read path (`db.forBilling`), because a
 * webhook has no signed-in user and therefore no company to set as the tenant.
 * That path can only read the mapping tables; the write below still runs inside
 * the company's own transaction, under row-level security.
 */
export async function applyStripeWebhookEvent(
  db: Database,
  event: StripeWebhookEvent,
): Promise<ApplyOutcome> {
  const lookup = async (text: string, params: unknown[]) => {
    if (!db.forBilling) {
      throw new Error(
        "This database client has no webhook path, so a Stripe event cannot be resolved to a company.",
      );
    }
    const [row] = await db.forBilling(({ query }) => query<Record<string, unknown>>(text, params));
    return row ?? null;
  };

  let orgId: string | null = null;
  let nextPlan: PlanId | null = null;
  let nextStatus: PlanStatus = "active";
  let customerId: string | null = null;
  let subscriptionId: string | null = null;

  if (event.type === "checkout.session.completed") {
    const sessionId = typeof event.data.object.id === "string" ? event.data.object.id : "";
    if (!sessionId) return { status: "ignored", reason: "The event has no session id." };

    // The company comes from the row written when the session was created. The
    // event's metadata is deliberately ignored: it is editable in Stripe's
    // dashboard and by anything holding the key.
    const record = await lookup(CHECKOUT_BY_SESSION_SQL, [sessionId]);
    if (!record) {
      return {
        status: "ignored",
        reason: "No checkout session with that id was created by this server.",
      };
    }

    const plan = record.plan;
    if (!isPlanId(plan) || plan === "free") {
      return { status: "ignored", reason: "The recorded session has no paid plan." };
    }

    orgId = String(record.org_id);
    nextPlan = plan;
    customerId = typeof event.data.object.customer === "string" ? event.data.object.customer : null;
    subscriptionId =
      typeof event.data.object.subscription === "string" ? event.data.object.subscription : null;
  } else if (event.type === "customer.subscription.deleted") {
    const subscription = typeof event.data.object.id === "string" ? event.data.object.id : "";
    if (!subscription) return { status: "ignored", reason: "The event has no subscription id." };

    const record = await lookup(ORG_BY_SUBSCRIPTION_SQL, [subscription]);
    if (!record) {
      return { status: "ignored", reason: "No company has that subscription." };
    }

    orgId = String(record.org_id);
    nextPlan = "free";
    nextStatus = "cancelled";
    subscriptionId = subscription;
  } else {
    return { status: "ignored", reason: `This server does not act on ${event.type}.` };
  }

  const targetOrg = orgId;
  const targetPlan = nextPlan;
  if (!targetOrg || !targetPlan) return { status: "ignored", reason: "Nothing to apply." };

  return db.forTenant(targetOrg, async ({ query }) => {
    // Idempotency: the primary key on the event id is the guard. A redelivery
    // inserts nothing and stops here, so the plan changes once.
    const inserted = await query(EVENT_INSERT_SQL, [
      event.id,
      targetOrg,
      event.type,
      event.created,
    ]);
    if (inserted.length === 0) return { status: "duplicate" } as ApplyOutcome;

    const [current] = await query<Record<string, unknown>>(PLAN_FOR_UPDATE_SQL, [targetOrg]);

    // Ordering: a late `subscription.deleted` from before the latest upgrade must
    // not downgrade a company that has already paid again.
    if (current && Number(current.last_event_at ?? 0) > event.created) {
      return { status: "stale", orgId: targetOrg } as ApplyOutcome;
    }

    const updated = await query(APPLY_PLAN_SQL, [
      targetOrg,
      targetPlan,
      nextStatus,
      customerId,
      subscriptionId,
      event.created,
    ]);

    if (updated.length === 0) return { status: "stale", orgId: targetOrg } as ApplyOutcome;

    await query(MARK_EVENT_APPLIED_SQL, [targetOrg, event.id]);
    return { status: "applied", orgId: targetOrg, plan: targetPlan } as ApplyOutcome;
  });
}

// ---------------------------------------------------------------------------
// The plan screen
// ---------------------------------------------------------------------------

export type PlanCard =
  | { kind: "kpi"; id: string; title: string; value: string | number; format?: "count" | "text"; note?: string }
  | {
      kind: "table";
      id: string;
      title: string;
      columns: { key: string; label: string; format?: "money" | "count" | "text" }[];
      rows: Record<string, unknown>[];
      note?: string;
    }
  | { kind: "report"; id: string; title: string; body: string; facts?: { label: string; value: string }[]; tone?: "info" | "warning" };

/**
 * The `get_my_plan` screen, built from the same card vocabulary as step 19, so
 * the plan page is one more composition rather than a new design. It contains no
 * checkout: an upgrade happens in the chat (a URL the person opens) or in the
 * Stripe dashboard.
 */
export function buildPlanScreen(
  identity: Identity,
  snapshot: PlanSnapshot,
  options: { upgradeUrl: string | null; canUpgrade: boolean } = {
    upgradeUrl: null,
    canUpgrade: false,
  },
): { title: string; company: string; cards: PlanCard[] } {
  const plan = snapshot.plan;
  const share = snapshot.limit > 0 ? Math.round((snapshot.used / snapshot.limit) * 100) : 0;

  const cards: PlanCard[] = [
    {
      kind: "kpi",
      id: "plan",
      title: "Plan",
      value: plan.name,
      format: "text",
      note: `$${plan.priceUsd}/month`,
    },
    {
      kind: "kpi",
      id: "used",
      title: `Calls used in ${snapshot.period}`,
      value: snapshot.used,
      format: "count",
      note: `${share}% of ${snapshot.limit}`,
    },
    {
      kind: "kpi",
      id: "remaining",
      title: "Calls left",
      value: snapshot.remaining,
      format: "count",
      note: "Resets on the first of next month",
    },
    {
      kind: "table",
      id: "plans",
      title: "Plans",
      columns: [
        { key: "plan", label: "Plan" },
        { key: "price", label: "USD / month", format: "count" },
        { key: "calls", label: "Calls / month", format: "count" },
        { key: "imports", label: "Imports" },
        { key: "reports", label: "Reports" },
      ],
      rows: PLAN_IDS.map((id) => ({
        plan: `${PLANS[id].name}${id === plan.id ? " (current)" : ""}`,
        price: PLANS[id].priceUsd,
        calls: PLANS[id].callsPerMonth,
        imports: PLANS[id].features.imports ? "yes" : "no",
        reports: PLANS[id].features.reports ? "yes" : "no",
      })),
      note: "Usage is counted per company, in the company's own meter.",
    },
  ];

  if (snapshot.status === "cancelled") {
    cards.push({
      kind: "report",
      id: "cancelled",
      title: "Subscription ended",
      tone: "warning",
      body: "Stripe says this subscription has ended, so the company is back on Free. Imports and year-end reports stop at their next run-time check; existing data is untouched.",
    });
  }

  if (options.canUpgrade) {
    cards.push({
      kind: "report",
      id: "upgrade",
      title: "Upgrading",
      body: options.upgradeUrl
        ? "Ask me to upgrade and I will send a Stripe Checkout link. Card details are typed on Stripe's page, never in this chat."
        : "Ask me to upgrade and I will send a Stripe Checkout link once the Stripe keys are set on this server.",
    });
  } else {
    cards.push({
      kind: "report",
      id: "upgrade",
      title: "Changing the plan",
      body: `Only an owner or admin of ${identity.orgName} can change the plan; your role is ${identity.role}.`,
    });
  }

  return { title: "Plan and usage", company: identity.orgName, cards };
}

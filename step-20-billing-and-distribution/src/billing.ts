import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, safePostgresErrorSummary, withTransaction } from "./postgres";
import type { ToolTenantContext } from "./tenant";

/**
 * Billing.
 *
 * The plan is checked by the server, and payment happens on Stripe's pages,
 * outside the chat (book lesson 17.9). Two halves live here:
 *
 * - Checkout: the server creates a Stripe Checkout session for the signed-in
 *   company, records its ID against that company in Neon, and hands the user
 *   the URL. Card details never reach the chat or a widget.
 * - Webhook: Stripe POSTs to /stripe/webhook with no signed-in user. The only
 *   trust is the signature. The company is found from the stored session or
 *   subscription record, never from event metadata, and each event is applied
 *   at most once and never out of order.
 *
 * This module owns the Stripe secrets (read through stripeSettingsFromEnv) so
 * tool code never touches them, the same way auth.ts owns the auth secrets.
 */

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const PAID_PLAN_IDS = ["pro", "team"] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];

export type StripeSettings = {
  secretKey: string;
  webhookSecret: string;
  priceIds: Record<PaidPlanId, string | undefined>;
};

/** The Stripe settings for this deployment. Never log the result. */
export function stripeSettingsFromEnv(): StripeSettings {
  return {
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    priceIds: { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM }
  };
}

// ---------------------------------------------------------------------------
// Webhook signature
// ---------------------------------------------------------------------------

/** Stripe's `Stripe-Signature` header is `t=<unix>,v1=<hex>[,v1=<hex>...]`. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Compare two hex digests without leaking where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Verify Stripe's signature over the exact raw body bytes.
 *
 * The signature covers `${timestamp}.${payload}` with HMAC-SHA256 under the
 * endpoint's signing secret. The timestamp check rejects a replayed old event.
 */
export async function verifyStripeSignature(options: {
  payload: string;
  header: string | null;
  secret: string;
  nowSeconds?: number;
}): Promise<boolean> {
  const { payload, header, secret } = options;
  if (!header || !secret) return false;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") timestamp = Number(value);
    else if (key === "v1" && value) signatures.push(value);
  }
  if (timestamp === null || !Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(now - timestamp) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) return false;

  const expected = await hmacSha256Hex(secret, `${timestamp}.${payload}`);
  return signatures.some((signature) => constantTimeEqual(signature, expected));
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

export type CheckoutSession = { id: string; url: string };

const checkoutResponseSchema = z.object({ id: z.string().min(1), url: z.string().min(1) });

/**
 * Create a subscription Checkout session on Stripe's API.
 *
 * `client_reference_id` carries the company for Stripe's dashboard, but the
 * webhook never trusts it: it looks the company up from the recorded session.
 */
export async function createStripeCheckoutSession(options: {
  secretKey: string;
  priceId: string;
  orgId: string;
  successUrl: string;
  cancelUrl: string;
  customerId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<CheckoutSession> {
  const body = new URLSearchParams();
  body.set("mode", "subscription");
  body.set("line_items[0][price]", options.priceId);
  body.set("line_items[0][quantity]", "1");
  body.set("success_url", options.successUrl);
  body.set("cancel_url", options.cancelUrl);
  body.set("client_reference_id", options.orgId);
  if (options.customerId) body.set("customer", options.customerId);

  const response = await (options.fetchImpl ?? fetch)("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.secretKey}`,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });
  if (!response.ok) {
    // Never the response body: it can echo request values.
    throw new Error(`Stripe Checkout could not be created (HTTP ${response.status}).`);
  }
  const parsed = checkoutResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("Stripe returned an unexpected Checkout response.");
  return parsed.data;
}

/** Record a Checkout session against the company that created it. */
export async function recordCheckoutSession(
  tenant: ToolTenantContext,
  databaseUrl: string,
  session: { id: string; planId: PaidPlanId }
): Promise<void> {
  await forTenant(tenant, databaseUrl, async (client) => {
    await client.query(
      `INSERT INTO public.stripe_checkout_sessions (session_id, org_id, plan_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (session_id) DO NOTHING`,
      [session.id, tenant.orgId, session.planId]
    );
  });
}

export type CompanyBilling = {
  planId: PlanId;
  name: string;
  monthlyUnits: number;
  priceCents: number;
  customerId: string | null;
  subscriptionId: string | null;
  updatedAt: string | null;
};

/** The company's current plan (free when it has no row yet). */
export async function getCompanyBilling(
  tenant: ToolTenantContext,
  databaseUrl: string
): Promise<CompanyBilling> {
  const row = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query(
      `SELECT cp.plan_id AS "planId", p.name, p.monthly_units AS "monthlyUnits",
              p.price_cents AS "priceCents", cp.stripe_customer_id AS "customerId",
              cp.stripe_subscription_id AS "subscriptionId", cp.updated_at::text AS "updatedAt"
       FROM public.company_plans cp
       JOIN public.plans p ON p.plan_id = cp.plan_id
       WHERE cp.org_id = $1`,
      [tenant.orgId]
    );
    return result.rows[0] ?? null;
  });
  if (row) return row as CompanyBilling;
  return {
    planId: "free",
    name: "Free",
    monthlyUnits: 50,
    priceCents: 0,
    customerId: null,
    subscriptionId: null,
    updatedAt: null
  };
}

const PLAN_RANK: Record<PlanId, number> = { free: 0, pro: 1, team: 2 };

/**
 * Run-time check for queued and in-flight work. A cancellation or downgrade in
 * Stripe sends a webhook that lowers the company's plan in Neon; this reads the
 * source of truth right before a consequential write, so work that started on a
 * paid plan stops instead of finishing on a plan the company no longer has.
 */
export async function planStillAllowsWork(options: {
  orgId: string;
  databaseUrl: string;
  minimumPlan: PlanId;
}): Promise<boolean> {
  const billing = await getCompanyBilling(
    { orgId: options.orgId, userId: "", role: "member" },
    options.databaseUrl
  );
  return PLAN_RANK[billing.planId] >= PLAN_RANK[options.minimumPlan];
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export const stripeEventSchema = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(100),
  created: z.number().int().nonnegative(),
  data: z.object({ object: z.record(z.string(), z.unknown()) })
});
export type StripeEvent = z.infer<typeof stripeEventSchema>;

export type BillingTarget =
  | { kind: "checkout"; id: string }
  | { kind: "subscription"; id: string };

/** Which stored record this event concerns (null for event types we ignore). */
export function billingTargetForEvent(event: StripeEvent): BillingTarget | null {
  const id = event.data.object.id;
  if (typeof id !== "string" || !id) return null;
  if (event.type === "checkout.session.completed") return { kind: "checkout", id };
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    return { kind: "subscription", id };
  }
  return null;
}

/** Map a Stripe price ID to a plan; null when the price is not one of ours. */
export function planForPrice(
  priceId: string | undefined,
  priceIds: Record<PaidPlanId, string | undefined>
): PlanId | null {
  if (!priceId) return null;
  if (priceIds.team && priceId === priceIds.team) return "team";
  if (priceIds.pro && priceId === priceIds.pro) return "pro";
  return null;
}

/** The plan a subscription event leaves the company on; null means "no change". */
export function planIdForSubscriptionEvent(
  event: StripeEvent,
  priceIds: Record<PaidPlanId, string | undefined>
): PlanId | null {
  if (event.type === "customer.subscription.deleted") return "free";
  const items = event.data.object.items as { data?: Array<{ price?: { id?: unknown } }> } | undefined;
  const priceId = items?.data?.[0]?.price?.id;
  return planForPrice(typeof priceId === "string" ? priceId : undefined, priceIds);
}

export type StripeWebhookDeps = {
  webhookSecret: string;
  /** Shared database first, then each dedicated one. */
  databaseUrls: string[];
  priceIds: Record<PaidPlanId, string | undefined>;
  nowSeconds?: number;
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status });
}

/**
 * Find the company for a Stripe record. Forced RLS hides the row, so this goes
 * through the migration's narrow SECURITY DEFINER lookup, one database at a
 * time, and keeps only the company ID it returns.
 */
async function findCompanyForTarget(
  databaseUrls: string[],
  target: BillingTarget
): Promise<{ orgId: string; databaseUrl: string } | null> {
  for (const databaseUrl of databaseUrls) {
    const orgId = await withTransaction(databaseUrl, async (client) => {
      const result = await client.query<{ org_id: string | null }>(
        target.kind === "checkout"
          ? "SELECT public.billing_company_for_checkout_session($1) AS org_id"
          : "SELECT public.billing_company_for_subscription($1) AS org_id",
        [target.id]
      );
      return result.rows[0]?.org_id ?? null;
    });
    if (orgId) return { orgId, databaseUrl };
  }
  return null;
}

export type ApplyOutcome = "applied" | "duplicate" | "stale" | "ignored";

/**
 * Apply one event inside the company's tenant transaction.
 *
 * The event ID is recorded first, so a redelivery changes nothing. The plan
 * update then refuses to go backwards in time, so an older event can never
 * undo a newer one.
 */
async function applyStripeEvent(
  databaseUrl: string,
  orgId: string,
  target: BillingTarget,
  event: StripeEvent,
  deps: StripeWebhookDeps
): Promise<ApplyOutcome> {
  return forTenant({ orgId }, databaseUrl, async (client) => {
    const recorded = await client.query(
      `INSERT INTO public.stripe_events (event_id, event_created)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.created]
    );
    if (recorded.rowCount === 0) return "duplicate";

    let planId: PlanId | null = null;
    let customerId: string | null = null;
    let subscriptionId: string | null = null;
    const object = event.data.object;

    if (target.kind === "checkout") {
      // The plan comes from the record the server wrote when it created the
      // session, never from the event's metadata or the client.
      const stored = await client.query<{ plan_id: string }>(
        "SELECT plan_id FROM public.stripe_checkout_sessions WHERE session_id = $1",
        [target.id]
      );
      if (stored.rowCount === 0) return "ignored";
      planId = stored.rows[0].plan_id as PlanId;
      customerId = typeof object.customer === "string" ? object.customer : null;
      subscriptionId = typeof object.subscription === "string" ? object.subscription : null;
    } else {
      planId = planIdForSubscriptionEvent(event, deps.priceIds);
      if (!planId) return "ignored";
      subscriptionId = target.id;
      customerId = typeof object.customer === "string" ? object.customer : null;
    }

    const updated = await client.query(
      `INSERT INTO public.company_plans AS cp
         (org_id, plan_id, stripe_customer_id, stripe_subscription_id, last_stripe_event_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = EXCLUDED.plan_id,
         stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, cp.stripe_customer_id),
         stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, cp.stripe_subscription_id),
         last_stripe_event_at = EXCLUDED.last_stripe_event_at,
         updated_at = now()
       WHERE cp.last_stripe_event_at <= EXCLUDED.last_stripe_event_at
       RETURNING plan_id`,
      [orgId, planId, customerId, subscriptionId, event.created]
    );
    return updated.rowCount === 0 ? "stale" : "applied";
  });
}

/**
 * Handle POST /stripe/webhook.
 *
 * 400 for a bad signature or payload (Stripe should not retry those), 500 for
 * a database failure (Stripe retries), 200 otherwise.
 */
export async function handleStripeWebhook(request: Request, deps: StripeWebhookDeps): Promise<Response> {
  const payload = await request.text();

  const valid = await verifyStripeSignature({
    payload,
    header: request.headers.get("stripe-signature"),
    secret: deps.webhookSecret,
    nowSeconds: deps.nowSeconds
  });
  if (!valid) return jsonResponse({ error: "invalid signature" }, 400);

  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    return jsonResponse({ error: "invalid payload" }, 400);
  }
  const parsed = stripeEventSchema.safeParse(raw);
  if (!parsed.success) return jsonResponse({ error: "invalid event" }, 400);
  const event = parsed.data;

  const target = billingTargetForEvent(event);
  if (!target) return jsonResponse({ received: true, ignored: "event type" });

  try {
    const company = await findCompanyForTarget(deps.databaseUrls, target);
    if (!company) return jsonResponse({ received: true, ignored: "no company for this record" });
    const outcome = await applyStripeEvent(company.databaseUrl, company.orgId, target, event, deps);
    return jsonResponse({ received: true, outcome });
  } catch (error) {
    // Only the error name and SQLSTATE: messages can carry SQL or values.
    console.error(`Stripe webhook failed: ${safePostgresErrorSummary(error)}`);
    return jsonResponse({ error: "temporary failure" }, 500);
  }
}

import { forTenant, safePostgresErrorSummary, withTransaction } from "./postgres";
import { isPlanTier, PLAN_RANK, planStillAllowsWork } from "./plan-check";

export { PLAN_RANK, planStillAllowsWork };

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = "free" | "pro" | "team";

export const PAID_PLAN_IDS = ["pro", "team"] as const;
export type PaidPlanId = "pro" | "team";

export interface StripeSettings {
  secretKey: string;
  webhookSecret: string;
  priceIds: Record<PaidPlanId, string>;
}

/** Build Stripe settings from explicit env values so Node scripts can call it too. Never log the result. */
export function stripeSettingsFromEnv(source: Record<string, string | undefined>): StripeSettings {
  return {
    secretKey: source.STRIPE_SECRET_KEY ?? "",
    webhookSecret: source.STRIPE_WEBHOOK_SECRET ?? "",
    priceIds: {
      pro: source.STRIPE_PRICE_PRO ?? "",
      team: source.STRIPE_PRICE_TEAM ?? ""
    }
  };
}

export interface CompanyBillingView {
  orgId: string;
  planId: PlanId;
  planName: string;
  name: string;
  monthlyUnits: number;
  priceCents: number;
  updatedAt: string | null;
}

function freeBillingView(orgId: string): CompanyBillingView {
  return {
    orgId,
    planId: "free",
    planName: "Free",
    name: "Free",
    monthlyUnits: 100,
    priceCents: 0,
    updatedAt: null
  };
}

/** The company's current plan from Neon, defaulting to free when no row exists. */
export async function getCompanyBilling(input: {
  orgId: string;
  databaseUrl: string | undefined;
}): Promise<CompanyBillingView> {
  if (!input.databaseUrl) return freeBillingView(input.orgId);

  return forTenant({ orgId: input.orgId }, input.databaseUrl, async (client) => {
    const result = await client.query<{
      plan_id: string;
      name: string;
      monthly_units: number | string;
      price_cents: number | string;
      updated_at: string | null;
    }>(
      `SELECT cp.plan_id, p.name, p.monthly_units, p.price_cents, cp.updated_at::text
       FROM public.company_plans cp
       JOIN public.plans p ON p.plan_id = cp.plan_id
       WHERE cp.org_id = $1`,
      [input.orgId]
    );
    const row = result.rows[0];
    if (row) {
      return {
        orgId: input.orgId,
        planId: isPlanTier(row.plan_id) ? row.plan_id : "free",
        planName: row.name,
        name: row.name,
        monthlyUnits: Number(row.monthly_units),
        priceCents: Number(row.price_cents),
        updatedAt: row.updated_at ?? null
      };
    }

    const freeResult = await client.query<{
      name: string;
      monthly_units: number | string;
      price_cents: number | string;
    }>("SELECT name, monthly_units, price_cents FROM public.plans WHERE plan_id = 'free'");
    const free = freeResult.rows[0];
    if (!free) return freeBillingView(input.orgId);
    return {
      orgId: input.orgId,
      planId: "free",
      planName: free.name,
      name: free.name,
      monthlyUnits: Number(free.monthly_units),
      priceCents: Number(free.price_cents),
      updatedAt: null
    };
  });
}

export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Verify Stripe's `t=<unix>,v1=<hex>` header against HMAC-SHA256 of `${t}.${rawBody}`.
 * Every v1 entry is compared so timing does not reveal which signature matched.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds: number = STRIPE_SIGNATURE_TOLERANCE_SECONDS
): Promise<boolean> {
  try {
    if (!signatureHeader || !webhookSecret) return false;

    let timestamp: number | null = null;
    const signatures: string[] = [];
    for (const rawPart of signatureHeader.split(",")) {
      const part = rawPart.trim();
      const separator = part.indexOf("=");
      if (separator === -1) continue;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (key === "t" && value !== "") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) timestamp = parsed;
      } else if (key === "v1" && value !== "") {
        signatures.push(value);
      }
    }
    if (timestamp === null || signatures.length === 0) return false;
    if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

    const expected = await hmacSha256Hex(webhookSecret, `${timestamp}.${rawBody}`);
    let matched = 0;
    for (const signature of signatures) {
      if (constantTimeEqual(signature, expected)) matched |= 1;
    }
    return matched === 1;
  } catch {
    return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Create a Stripe subscription Checkout session. Card details stay on Stripe's
 * pages; `client_reference_id` helps Stripe's dashboard, never our webhook trust.
 */
export async function createCheckoutSession(
  settings: StripeSettings,
  input: {
    orgId: string;
    planId: PaidPlanId;
    successUrl: string;
    cancelUrl: string;
    customerId?: string | null;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ sessionId: string; url: string }> {
  if (!settings.secretKey.startsWith("sk_test_")) {
    throw new Error("Stockroom checkout requires a Stripe test-mode key.");
  }
  const priceId = settings.priceIds[input.planId];
  if (!priceId) {
    throw new Error(`Stripe price ID is not configured for plan "${input.planId}".`);
  }

  const body = new URLSearchParams();
  body.set("mode", "subscription");
  body.set("line_items[0][price]", priceId);
  body.set("line_items[0][quantity]", "1");
  body.set("success_url", input.successUrl);
  body.set("cancel_url", input.cancelUrl);
  body.set("client_reference_id", input.orgId);
  if (input.customerId) body.set("customer", input.customerId);

  const response = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });
  if (!response.ok) {
    // Never include Stripe's raw error body: it can echo request values.
    throw new Error(`Stripe checkout session could not be created (HTTP ${response.status}).`);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("Stripe returned an invalid checkout session response.");
  }
  if (!isPlainObject(data) || typeof data.id !== "string" || !data.id || typeof data.url !== "string" || !data.url) {
    throw new Error("Stripe returned an invalid checkout session response.");
  }
  return { sessionId: data.id, url: data.url };
}

/** Bind a Stripe Checkout session ID to the company that asked for it. */
export async function recordCheckoutSession(
  databaseUrl: string,
  input: { orgId: string; sessionId: string; planId: PaidPlanId }
): Promise<void> {
  await forTenant({ orgId: input.orgId }, databaseUrl, async (client) => {
    await client.query(
      "INSERT INTO public.stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, $3) ON CONFLICT (session_id) DO NOTHING",
      [input.sessionId, input.orgId, input.planId]
    );
  });
}

function priceIdFromSubscriptionObject(object: Record<string, unknown>): string | null {
  const items = object.items;
  if (!isPlainObject(items) || !Array.isArray(items.data)) return null;
  const first: unknown = items.data[0];
  if (!isPlainObject(first) || !isPlainObject(first.price)) return null;
  return typeof first.price.id === "string" ? first.price.id : null;
}

type WebhookEvent = {
  id: string;
  type: string;
  created: number;
  object: Record<string, unknown>;
};

/**
 * Handle POST /stripe/webhook. The signature is the only trust on this route:
 * the company comes from our stored session or subscription rows, the checkout
 * plan from our recorded session row, and each event applies at most once.
 */
export async function handleStripeWebhook(
  request: Request,
  deps: {
    webhookSecret: string;
    priceIds: Record<PaidPlanId, string>;
    databaseUrl: string | undefined;
  }
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  }
  if (!deps.webhookSecret || !deps.databaseUrl) {
    return Response.json({ error: "Billing webhook is not configured." }, { status: 503 });
  }
  const databaseUrl = deps.databaseUrl;
  const webhookSecret = deps.webhookSecret;

  const rawBody = await request.text();
  const validSignature = await verifyStripeSignature(
    rawBody,
    request.headers.get("stripe-signature"),
    webhookSecret
  );
  if (!validSignature) {
    return Response.json({ error: "Invalid signature." }, { status: 400 });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }
  if (
    !isPlainObject(raw) ||
    typeof raw.id !== "string" ||
    !raw.id ||
    typeof raw.type !== "string" ||
    !raw.type ||
    typeof raw.created !== "number" ||
    !Number.isFinite(raw.created) ||
    !isPlainObject(raw.data) ||
    !isPlainObject(raw.data.object)
  ) {
    return Response.json({ error: "Invalid event payload." }, { status: 400 });
  }
  const event: WebhookEvent = {
    id: raw.id,
    type: raw.type,
    created: raw.created,
    object: raw.data.object
  };

  const handledTypes = [
    "checkout.session.completed",
    "customer.subscription.updated",
    "customer.subscription.deleted"
  ];
  if (!handledTypes.includes(event.type)) {
    return Response.json({ received: true, ignored: true });
  }

  try {
    let orgId: string | null = null;
    let planId: PlanId | null = null;
    let customerId: string | null = null;
    let subscriptionId: string | null = null;

    if (event.type === "checkout.session.completed") {
      const sessionId = String(event.object.id ?? "");
      if (sessionId) {
        orgId = await withTransaction(databaseUrl, async (client) => {
          const result = await client.query<{ org_id: string | null }>(
            "SELECT public.billing_company_for_checkout_session($1) AS org_id",
            [sessionId]
          );
          return result.rows[0]?.org_id ?? null;
        });
      }
      if (!orgId) {
        return Response.json({ received: true, ignored: true, reason: "unknown_company" });
      }

      const storedPlanId = await forTenant({ orgId }, databaseUrl, async (client) => {
        const result = await client.query<{ plan_id: string }>(
          "SELECT plan_id FROM public.stripe_checkout_sessions WHERE session_id = $1 AND org_id = $2",
          [sessionId, orgId]
        );
        return result.rows[0]?.plan_id ?? null;
      });
      if (storedPlanId !== "pro" && storedPlanId !== "team") {
        return Response.json({ received: true, ignored: true, reason: "unknown_plan" });
      }
      planId = storedPlanId;
      customerId = typeof event.object.customer === "string" ? event.object.customer : null;
      subscriptionId = typeof event.object.subscription === "string" ? event.object.subscription : null;
    } else {
      subscriptionId = String(event.object.id ?? "");
      if (subscriptionId) {
        orgId = await withTransaction(databaseUrl, async (client) => {
          const result = await client.query<{ org_id: string | null }>(
            "SELECT public.billing_company_for_subscription($1) AS org_id",
            [subscriptionId]
          );
          return result.rows[0]?.org_id ?? null;
        });
      }
      if (!orgId) {
        return Response.json({ received: true, ignored: true, reason: "unknown_company" });
      }

      customerId = typeof event.object.customer === "string" ? event.object.customer : null;
      if (event.type === "customer.subscription.deleted") {
        planId = "free";
      } else {
        const priceId = priceIdFromSubscriptionObject(event.object);
        planId =
          priceId && deps.priceIds.pro && priceId === deps.priceIds.pro
            ? "pro"
            : priceId && deps.priceIds.team && priceId === deps.priceIds.team
              ? "team"
              : null;
        if (!planId) {
          return Response.json({ received: true, ignored: true, reason: "unknown_price" });
        }
      }
    }

    const outcome = await forTenant({ orgId }, databaseUrl, async (client) => {
      const recorded = await client.query(
        "INSERT INTO public.stripe_events (event_id, event_created) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING",
        [event.id, event.created]
      );
      if (recorded.rowCount === 0) {
        return { duplicate: true, applied: false };
      }

      const updated = await client.query(
        `INSERT INTO public.company_plans (org_id, plan_id, stripe_customer_id, stripe_subscription_id, last_stripe_event_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (org_id) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, public.company_plans.stripe_customer_id),
           stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, public.company_plans.stripe_subscription_id),
           last_stripe_event_at = EXCLUDED.last_stripe_event_at,
           updated_at = now()
         WHERE public.company_plans.last_stripe_event_at <= EXCLUDED.last_stripe_event_at`,
        [orgId, planId, customerId, subscriptionId, event.created]
      );
      return { duplicate: false, applied: (updated.rowCount ?? 0) > 0 };
    });

    if (outcome.duplicate) {
      return Response.json({ received: true, duplicate: true });
    }
    return Response.json({ received: true });
  } catch (error) {
    console.error("stripe webhook failed:", safePostgresErrorSummary(error));
    return Response.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}

/** Static post-checkout landing page. Inline styles only, no scripts or external links. */
export function renderBillingResultPage(kind: "success" | "cancel"): string {
  const isSuccess = kind === "success";
  const title = isSuccess ? "Checkout submitted — Stockroom Inventory" : "Checkout cancelled — Stockroom Inventory";
  const heading = isSuccess ? "Payment details submitted" : "Checkout cancelled";
  const message = isSuccess
    ? "Your payment details were submitted to Stripe. Your Stockroom Inventory plan updates automatically once Stripe confirms your subscription."
    : "Your checkout was cancelled. Your Stockroom Inventory plan is unchanged and you have not been charged.";
  const accent = isSuccess ? "#1a7f37" : "#57606a";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body style="margin:0;font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;color:#1f2328;display:flex;min-height:100vh;align-items:center;justify-content:center;">
  <main style="background:#ffffff;border:1px solid #d0d7de;border-radius:12px;padding:32px;max-width:440px;margin:16px;">
    <h1 style="margin:0 0 12px;font-size:22px;color:${accent};">${heading}</h1>
    <p style="margin:0;font-size:15px;line-height:1.6;">${message}</p>
  </main>
</body>
</html>`;
}

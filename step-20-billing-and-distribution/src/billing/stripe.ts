// Step 20: Stripe (TEST MODE). No Stripe SDK; plain `fetch` to the Stripe REST API with form encoding.
// SECRET KEY is a Wrangler secret `STRIPE_SECRET_KEY` (sk_test_...); webhook secret `STRIPE_WEBHOOK_SECRET`
// (whsec_...). NEVER committed, never logged, never in tool output. See .dev.vars.example.
// Checkout session is created SERVER-SIDE for the signed-in company; only owner/admin may start it.
// org is taken from the verified tenant; NOTHING org-related is trusted back from Stripe (metadata ignored).
import { normalizePlan, type PlanName } from "./plans.js";

export const STRIPE_API_BASE = "https://api.stripe.com";
export const STRIPE_API_VERSION = "2025-06-30.basil"; // pin; harmless if Stripe ignores

export interface StripeConfig {
  secretKey: string;          // Wrangler secret; required
  apiBase?: string;           // override for tests; default Stripe
}

export interface CreatedCheckoutSession {
  id: string;
  url: string | null;
  status: string | null;
  customer: string | null;
  subscription: string | null;
  paymentStatus: string | null;
}

/** Stripe form-encoding for nested params (a[b]=c style). */
function encodeForm(params: Record<string, string | number | undefined | null>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) usp.append(k, String(v));
  return usp.toString();
}

export interface CreateCheckoutParams {
  plan: PlanName;             // must be paid plan; resolved server-side
  priceId: string;            // Stripe price id from Neon `plans.stripe_price_id`; not a secret
  successUrl: string;         // absolute; we add ?session_id={CHECKOUT_SESSION_ID}
  cancelUrl: string;
  customerId?: string | null; // known Stripe customer for this company, if any
  customerEmail?: string | null;
  /** org/user recorded for OUR audit; webhook NEVER trusts these back. */
  metadata?: Record<string, string>;
}

export class StripeNotConfiguredError extends Error {
  constructor(message = "Stripe is not configured (STRIPE_SECRET_KEY missing). No checkout was created.") { super(message); this.name = "StripeNotConfiguredError"; }
}

/** Create a Stripe Checkout session server-side. Caller has already verified owner/admin + recorded org. */
export async function createCheckoutSession(cfg: StripeConfig, params: CreateCheckoutParams): Promise<CreatedCheckoutSession> {
  if (!cfg.secretKey) throw new StripeNotConfiguredError();
  if (!params.priceId) throw new StripeNotConfiguredError(`No Stripe price id for plan '${params.plan}'; configure plans.stripe_price_id. No checkout was created.`);
  const body = encodeForm({
    mode: "subscription",
    "line_items[0][price]": params.priceId,
    "line_items[0][quantity]": 1,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    "customer": params.customerId ?? undefined,
    "customer_email": params.customerId ? undefined : (params.customerEmail ?? undefined),
    // metadata is harmless audit info; webhook org resolution NEVER reads it.
    ...flattenMetadata(params.metadata ?? {}),
  });
  const res = await fetch(`${cfg.apiBase ?? STRIPE_API_BASE}/v1/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": STRIPE_API_VERSION,
    },
    body,
  });
  // do NOT include response body in thrown errors (could echo sensitive detail); keep generic.
  if (!res.ok) throw new Error(`Stripe checkout session creation failed (HTTP ${res.status}). No checkout was created.`);
  const j = (await res.json()) as Record<string, unknown>;
  const id = typeof j.id === "string" ? j.id : "";
  if (!id) throw new Error("Stripe checkout session creation returned no id. No checkout was created.");
  return {
    id,
    url: typeof j.url === "string" ? j.url : null,
    status: typeof j.status === "string" ? j.status : null,
    customer: typeof j.customer === "string" ? j.customer : null,
    subscription: typeof j.subscription === "string" ? j.subscription : null,
    paymentStatus: typeof j.payment_status === "string" ? j.payment_status : null,
  };
}

function flattenMetadata(meta: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) out[`metadata[${k}]`] = v;
  return out;
}

// ------------------------------------------------------------ event shape ----
/** Minimal Stripe event. `data.object` is UNTRUSTED; org is never read from it. */
export interface StripeEvent {
  id: string;
  type: string;
  created: number;            // unix seconds; out-of-order guard
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

export function parseStripeEvent(raw: unknown): StripeEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== "string" || e.id.length === 0) return null;
  if (typeof e.type !== "string" || e.type.length === 0) return null;
  const created = typeof e.created === "number" && Number.isFinite(e.created) ? Math.floor(e.created) : 0;
  const data = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>;
  const object = (data.object && typeof data.object === "object" ? data.object : {}) as Record<string, unknown>;
  return { id: e.id, type: e.type, created, livemode: e.livemode === true, data: { object } };
}

// ------------------------------------------------------------ handled events ----
export const CHECKOUT_COMPLETED = "checkout.session.completed" as const;
export const CHECKOUT_ASYNC_PAID = "checkout.session.async_payment_succeeded" as const;
export const CHECKOUT_EXPIRED = "checkout.session.expired" as const;
export const SUBSCRIPTION_CREATED = "customer.subscription.created" as const;
export const SUBSCRIPTION_UPDATED = "customer.subscription.updated" as const;
export const SUBSCRIPTION_DELETED = "customer.subscription.deleted" as const;

export const PLAN_APPLYING_EVENTS: ReadonlySet<string> = new Set([CHECKOUT_COMPLETED, CHECKOUT_ASYNC_PAID]);
export const CANCELLATION_EVENTS: ReadonlySet<string> = new Set([SUBSCRIPTION_DELETED]);

export function str(v: unknown): string | null { return typeof v === "string" && v.length > 0 ? v : null; }

/** Plan purchased in checkout: read back from OUR stored session record, never from event metadata. Fallback normalize. */
export function normalizePurchasedPlan(v: unknown): PlanName { return normalizePlan(v); }

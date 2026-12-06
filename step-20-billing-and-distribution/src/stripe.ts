/**
 * Step 20: the two places Stripe touches this server.
 *
 * 1. **Out: a Checkout session.** The server asks Stripe for a hosted payment
 *    page and sends the person a link. Card details are typed on Stripe's page,
 *    never in the chat and never in a widget, which is the rule book lesson 20.15
 *    gives.
 * 2. **In: a webhook.** Stripe calls this Worker when the payment succeeds or a
 *    subscription ends. The call is authenticated by its signature — an HMAC
 *    over the raw body with the endpoint's signing secret — because anyone can
 *    POST to a public URL.
 *
 * There is no Stripe SDK here on purpose: both pieces are one `fetch` and one
 * Web Crypto HMAC, so the learner can read exactly what leaves the Worker and
 * what is checked when Stripe answers.
 *
 * Secrets come from Wrangler secrets (`STRIPE_SECRET_KEY`,
 * `STRIPE_WEBHOOK_SECRET`); the two price ids are public and come from `vars`.
 */

export type StripeEnv = {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO?: string;
  STRIPE_PRICE_TEAM?: string;
};

export class StripeSetupError extends Error {}

export type CheckoutRequest = {
  /** "pro" or "team": the free plan never needs a payment. */
  plan: "pro" | "team";
  orgId: string;
  userId: string;
  /** This Worker's origin, used for the return pages and for the record. */
  baseUrl: string;
};

export type CheckoutSession = { id: string; url: string };

/**
 * Create a subscription Checkout session for one company.
 *
 * The company is sent as `client_reference_id` and in metadata for Stripe's own
 * dashboard, but the webhook never trusts either: it looks the session id up in
 * our own table to find the company (see src/billing.ts).
 */
export async function createCheckoutSession(
  env: StripeEnv,
  request: CheckoutRequest,
): Promise<CheckoutSession> {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new StripeSetupError(
      "Stripe is not configured on this server yet. An admin needs to run `npx wrangler secret put STRIPE_SECRET_KEY` with the test-mode secret key, set STRIPE_WEBHOOK_SECRET and the two price ids, and deploy again.",
    );
  }

  const price = request.plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
  if (!price) {
    throw new StripeSetupError(
      `The ${request.plan} price is not set. Add STRIPE_PRICE_${request.plan.toUpperCase()} to the Worker's vars with the Stripe price id (price_...), then deploy again.`,
    );
  }

  const base = request.baseUrl.replace(/\/$/, "");
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    success_url: `${base}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/billing/cancelled`,
    client_reference_id: request.orgId,
    // Informational only. The webhook finds the company in our own table.
    "metadata[org_id]": request.orgId,
    "metadata[user_id]": request.userId,
    "subscription_data[metadata][org_id]": request.orgId,
  });

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
      // Stripe deduplicates a retried request with the same key.
      "idempotency-key": `${request.orgId}:${request.plan}:${crypto.randomUUID()}`,
    },
    body: form.toString(),
  });

  if (!response.ok) {
    // Stripe answers a bad request with a small error object that names the
    // offending parameter and the reason, for example "No such price" or
    // "This price does not support recurring payments". That reason is what
    // tells you what to fix, so it is passed on; nothing here contains the key
    // or card details. Without it, every 400 looks the same.
    let detail = "";
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string; param?: string };
      };
      const parts = [
        body.error?.message,
        body.error?.param ? `parameter ${body.error.param}` : undefined,
        body.error?.code,
      ].filter((part): part is string => Boolean(part));
      if (parts.length > 0) detail = ` Stripe said: ${parts.join(" — ")}.`;
    } catch {
      // Not JSON, so the status alone has to do.
    }
    throw new Error(
      `Stripe refused to create a checkout session (HTTP ${response.status}).${detail} Check that the secret key is a test-mode key and that both price ids belong to the same test-mode account.`,
    );
  }

  const session = (await response.json()) as { id?: string; url?: string };
  if (!session.id || !session.url) {
    throw new Error("Stripe answered without a checkout URL, so there is nothing to open.");
  }

  return { id: session.id, url: session.url };
}

// ---------------------------------------------------------------------------
// Webhook signature
// ---------------------------------------------------------------------------

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

/** Stripe's recommended tolerance: older deliveries are refused as replays. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < hex.length; index += 2) {
    const byte = Number.parseInt(hex.slice(index, index + 2), 16);
    if (Number.isNaN(byte)) return null;
    bytes[index / 2] = byte;
  }
  return bytes;
}

/**
 * Verify a `Stripe-Signature` header against the raw request body.
 *
 * The header looks like `t=1700000000,v1=<hex>,v1=<hex>`: the timestamp and one
 * or more signatures, each an HMAC-SHA256 of `<timestamp>.<raw body>`. Signing
 * the timestamp is what stops an old, valid delivery from being replayed later.
 *
 * The body must be the exact bytes Stripe sent. Parsing the JSON and
 * re-serialising it changes whitespace and the signature stops matching.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string | undefined,
  options: { nowMs?: number; toleranceSeconds?: number } = {},
): Promise<SignatureCheck> {
  if (!secret) {
    return {
      ok: false,
      reason:
        "STRIPE_WEBHOOK_SECRET is not set on this server, so a webhook cannot be verified. Run `npx wrangler secret put STRIPE_WEBHOOK_SECRET` and try again.",
    };
  }
  if (!header) return { ok: false, reason: "The request has no Stripe-Signature header." };

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(",")) {
    const [field, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (field === "t" && /^\d+$/.test(value)) timestamp = Number(value);
    if (field === "v1" && value) signatures.push(value);
  }

  if (timestamp === null) return { ok: false, reason: "The signature header has no timestamp." };
  if (signatures.length === 0) return { ok: false, reason: "The signature header has no v1 signature." };

  const nowMs = options.nowMs ?? Date.now();
  const tolerance = options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS;
  if (Math.abs(nowMs / 1000 - timestamp) > tolerance) {
    return { ok: false, reason: "The signature is older than five minutes and was refused as a replay." };
  }

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = encoder.encode(`${timestamp}.${rawBody}`);

  for (const signature of signatures) {
    const bytes = hexToBytes(signature);
    if (!bytes) continue;
    const valid = await crypto.subtle.verify("HMAC", key, bytes, signed);
    if (valid) return { ok: true };
  }

  return { ok: false, reason: "The signature does not match the body and was refused." };
}

/** The signature Stripe would send for this body: used by the tests, not the Worker. */
export async function signStripePayload(
  rawBody: string,
  secret: string,
  timestamp: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

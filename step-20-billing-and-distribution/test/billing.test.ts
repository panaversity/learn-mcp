import { describe, expect, it } from "vitest";
import {
  billingTargetForEvent,
  createStripeCheckoutSession,
  handleStripeWebhook,
  planForPrice,
  planIdForSubscriptionEvent,
  verifyStripeSignature,
  type StripeEvent
} from "../src/billing";

const SECRET = "whsec_test_secret";
const NOW = 1_800_000_000;
const PRICE_IDS = { pro: "price_pro", team: "price_team" };

/** An independent HMAC-SHA256 signer, the way Stripe signs: `t=<unix>,v1=<hex>`. */
async function sign(payload: string, secret: string, timestamp: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

const checkoutEvent: StripeEvent = {
  id: "evt_1",
  type: "checkout.session.completed",
  created: 100,
  data: {
    object: {
      id: "cs_test_1",
      customer: "cus_1",
      subscription: "sub_1",
      // A hostile value the client could have influenced: it must never decide.
      metadata: { org_id: "org-b" }
    }
  }
};

describe("Stripe webhook signature", () => {
  const payload = JSON.stringify(checkoutEvent);

  it("accepts a correctly signed payload", async () => {
    const header = await sign(payload, SECRET, NOW);
    await expect(verifyStripeSignature({ payload, header, secret: SECRET, nowSeconds: NOW })).resolves.toBe(true);
  });

  it("rejects a tampered payload, a wrong secret and an old timestamp", async () => {
    const header = await sign(payload, SECRET, NOW);
    await expect(verifyStripeSignature({ payload: `${payload} `, header, secret: SECRET, nowSeconds: NOW })).resolves.toBe(false);
    await expect(verifyStripeSignature({ payload, header, secret: "whsec_other", nowSeconds: NOW })).resolves.toBe(false);
    await expect(verifyStripeSignature({ payload, header, secret: SECRET, nowSeconds: NOW + 301 })).resolves.toBe(false);
  });

  it("rejects a missing header or an empty secret", async () => {
    await expect(verifyStripeSignature({ payload, header: null, secret: SECRET, nowSeconds: NOW })).resolves.toBe(false);
    await expect(verifyStripeSignature({ payload, header: `t=${NOW},v1=abc`, secret: "", nowSeconds: NOW })).resolves.toBe(false);
  });
});

describe("Stripe Checkout session", () => {
  it("creates a subscription session for the company and returns its URL", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Response.json({ id: "cs_test_9", url: "https://checkout.stripe.com/c/pay/cs_test_9" });
    }) as typeof fetch;

    const session = await createStripeCheckoutSession({
      secretKey: "sk_test_x",
      priceId: "price_pro",
      orgId: "org-a",
      successUrl: "https://example.com/billing/success",
      cancelUrl: "https://example.com/billing/cancel",
      customerId: "cus_1",
      fetchImpl
    });

    expect(session).toEqual({ id: "cs_test_9", url: "https://checkout.stripe.com/c/pay/cs_test_9" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer sk_test_x");
    const body = new URLSearchParams(String(calls[0].init.body));
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_pro");
    expect(body.get("line_items[0][quantity]")).toBe("1");
    expect(body.get("client_reference_id")).toBe("org-a");
    expect(body.get("customer")).toBe("cus_1");
    expect(body.get("success_url")).toBe("https://example.com/billing/success");
    expect(body.get("cancel_url")).toBe("https://example.com/billing/cancel");
  });

  it("fails with the status only, never the key, when Stripe refuses", async () => {
    const fetchImpl = (async () => new Response("denied", { status: 401 })) as typeof fetch;
    await expect(
      createStripeCheckoutSession({
        secretKey: "sk_test_x",
        priceId: "price_pro",
        orgId: "org-a",
        successUrl: "https://example.com/s",
        cancelUrl: "https://example.com/c",
        fetchImpl
      })
    ).rejects.toThrow("HTTP 401");
  });
});

describe("Stripe event mapping", () => {
  it("targets the stored checkout session or subscription record", () => {
    expect(billingTargetForEvent(checkoutEvent)).toEqual({ kind: "checkout", id: "cs_test_1" });
    expect(billingTargetForEvent({ ...checkoutEvent, type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } }))
      .toEqual({ kind: "subscription", id: "sub_1" });
    expect(billingTargetForEvent({ ...checkoutEvent, type: "customer.created" })).toBeNull();
    expect(billingTargetForEvent({ ...checkoutEvent, data: { object: {} } })).toBeNull();
  });

  it("maps known prices and refuses unknown ones", () => {
    expect(planForPrice("price_pro", PRICE_IDS)).toBe("pro");
    expect(planForPrice("price_team", PRICE_IDS)).toBe("team");
    expect(planForPrice("price_other", PRICE_IDS)).toBeNull();
    expect(planForPrice(undefined, PRICE_IDS)).toBeNull();
    expect(planForPrice("price_pro", { pro: undefined, team: undefined })).toBeNull();
  });

  it("reads a cancellation as free and an unknown subscription price as no change", () => {
    const deleted: StripeEvent = {
      id: "evt_2",
      type: "customer.subscription.deleted",
      created: 101,
      data: { object: { id: "sub_1" } }
    };
    expect(planIdForSubscriptionEvent(deleted, PRICE_IDS)).toBe("free");

    const updated: StripeEvent = {
      id: "evt_3",
      type: "customer.subscription.updated",
      created: 102,
      data: { object: { id: "sub_1", items: { data: [{ price: { id: "price_team" } }] } } }
    };
    expect(planIdForSubscriptionEvent(updated, PRICE_IDS)).toBe("team");

    const unknown: StripeEvent = {
      ...updated,
      id: "evt_4",
      data: { object: { id: "sub_1", items: { data: [{ price: { id: "price_other" } }] } } }
    };
    expect(planIdForSubscriptionEvent(unknown, PRICE_IDS)).toBeNull();
  });
});

describe("Stripe webhook handler", () => {
  async function webhookRequest(event: unknown, secret = SECRET, timestamp = NOW): Promise<Request> {
    const payload = JSON.stringify(event);
    const header = await sign(payload, secret, timestamp);
    return new Request("https://example.com/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": header },
      body: payload
    });
  }

  it("refuses a bad signature before touching any database", async () => {
    const request = await webhookRequest(checkoutEvent, "whsec_wrong");
    const response = await handleStripeWebhook(request, {
      webhookSecret: SECRET,
      priceIds: PRICE_IDS,
      // If the handler tried this one, the failure would surface as a 500.
      databaseUrls: ["postgresql://nobody:nobody@127.0.0.1:1/none"],
      nowSeconds: NOW
    });
    expect(response.status).toBe(400);
  });

  it("acknowledges an event type it does not handle", async () => {
    const request = await webhookRequest({ ...checkoutEvent, id: "evt_9", type: "customer.created" });
    const response = await handleStripeWebhook(request, {
      webhookSecret: SECRET,
      priceIds: PRICE_IDS,
      databaseUrls: [],
      nowSeconds: NOW
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ received: true, ignored: "event type" });
  });

  it("acknowledges a known event when no database is configured", async () => {
    const request = await webhookRequest(checkoutEvent);
    const response = await handleStripeWebhook(request, {
      webhookSecret: SECRET,
      priceIds: PRICE_IDS,
      databaseUrls: [],
      nowSeconds: NOW
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ received: true, ignored: "no company for this record" });
  });
});

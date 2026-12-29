import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCheckoutSession,
  getCompanyBilling,
  handleStripeWebhook,
  renderBillingResultPage,
  stripeSettingsFromEnv,
  verifyStripeSignature,
  type StripeSettings
} from "../src/billing";

async function signBody(secret: string, timestamp: number, rawBody: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("stripeSettingsFromEnv", () => {
  it("reads Stripe settings from the provided source without logging secrets", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const settings = stripeSettingsFromEnv({
      STRIPE_SECRET_KEY: "sk_test_super_secret_value",
      STRIPE_WEBHOOK_SECRET: "whsec_super_secret_value",
      STRIPE_PRICE_PRO: "price_pro_123",
      STRIPE_PRICE_TEAM: "price_team_456"
    });

    expect(settings).toEqual({
      secretKey: "sk_test_super_secret_value",
      webhookSecret: "whsec_super_secret_value",
      priceIds: { pro: "price_pro_123", team: "price_team_456" }
    });
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("defaults missing environment values to empty strings", () => {
    expect(stripeSettingsFromEnv({})).toEqual({
      secretKey: "",
      webhookSecret: "",
      priceIds: { pro: "", team: "" }
    });
  });
});

describe("verifyStripeSignature", () => {
  const secret = "whsec_test_signing_secret";
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", created: 1_800_000_000 });
  const now = 1_800_000_000;

  it("accepts a valid signature within the timestamp tolerance", async () => {
    const signature = await signBody(secret, now, body);
    const header = `t=${now},v1=${signature}`;
    expect(await verifyStripeSignature(body, header, secret, now)).toBe(true);
    expect(await verifyStripeSignature(body, header, secret, now + 300)).toBe(true);
    expect(await verifyStripeSignature(body, header, secret, now - 300)).toBe(true);
  });

  it("rejects a tampered body or wrong secret", async () => {
    const signature = await signBody(secret, now, body);
    const header = `t=${now},v1=${signature}`;
    expect(await verifyStripeSignature(`${body} `, header, secret, now)).toBe(false);
    expect(await verifyStripeSignature(body, header, "whsec_wrong_secret", now)).toBe(false);

    const wrongSigned = await signBody("whsec_other", now, body);
    expect(await verifyStripeSignature(body, `t=${now},v1=${wrongSigned}`, secret, now)).toBe(false);
  });

  it("never throws and returns false on malformed headers", async () => {
    const signature = await signBody(secret, now, body);
    const malformed: Array<string | null> = [
      null,
      "",
      "   ",
      "not-a-header",
      "t=abc,v1=zzzz",
      "t=,v1=abcd",
      `v1=${signature}`,
      `t=${now}`,
      `t=${now},v1=`,
      `t=${now},v1`,
      `foo=${now},bar=${signature}`
    ];
    for (const header of malformed) {
      await expect(verifyStripeSignature(body, header, secret, now)).resolves.toBe(false);
    }
    await expect(verifyStripeSignature(body, `t=${now},v1=${signature}`, "", now)).resolves.toBe(false);
  });

  it("rejects timestamps older than 300 seconds (and future timestamps beyond tolerance)", async () => {
    const oldTimestamp = now - 301;
    const oldSig = await signBody(secret, oldTimestamp, body);
    expect(await verifyStripeSignature(body, `t=${oldTimestamp},v1=${oldSig}`, secret, now)).toBe(false);

    const futureTimestamp = now + 301;
    const futureSig = await signBody(secret, futureTimestamp, body);
    expect(await verifyStripeSignature(body, `t=${futureTimestamp},v1=${futureSig}`, secret, now)).toBe(false);

    const sixtySecondsOld = now - 61;
    const sixtySig = await signBody(secret, sixtySecondsOld, body);
    expect(await verifyStripeSignature(body, `t=${sixtySecondsOld},v1=${sixtySig}`, secret, now, 60)).toBe(false);
    expect(await verifyStripeSignature(body, `t=${sixtySecondsOld},v1=${sixtySig}`, secret, now, 120)).toBe(true);
  });

  it("accepts a header with multiple v1 values when any one matches", async () => {
    const signature = await signBody(secret, now, body);
    const badA = "0".repeat(64);
    const badB = "f".repeat(64);
    expect(await verifyStripeSignature(body, `t=${now},v1=${badA},v1=${signature},v1=${badB}`, secret, now)).toBe(true);
    expect(await verifyStripeSignature(body, `t=${now},v1=${signature},v1=${badB}`, secret, now)).toBe(true);
    expect(await verifyStripeSignature(body, `t=${now},v1=${badA},v1=${badB}`, secret, now)).toBe(false);
  });
});

describe("renderBillingResultPage", () => {
  it("renders a self-contained success page mentioning Stripe and the plan", () => {
    const html = renderBillingResultPage("success");
    expect(html.trimStart().toLowerCase()).toMatch(/^<!doctype html>/);
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toMatch(/<link\b|\bsrc\s*=|\bhref\s*=/i);
    expect(html).toContain("Stripe");
    expect(html.toLowerCase()).toContain("plan");
    expect(html).toMatch(/submitted to Stripe/i);
  });

  it("renders a self-contained cancel page saying the plan is unchanged", () => {
    const html = renderBillingResultPage("cancel");
    expect(html.trimStart().toLowerCase()).toMatch(/^<!doctype html>/);
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).not.toMatch(/<link\b|\bsrc\s*=|\bhref\s*=/i);
    expect(html).toMatch(/cancelled/i);
    expect(html.toLowerCase()).toContain("plan");
    expect(html).toMatch(/unchanged/i);
  });
});

describe("getCompanyBilling fallback", () => {
  it("returns the free plan view without a database when databaseUrl is undefined", async () => {
    const view = await getCompanyBilling({ orgId: "company-no-db", databaseUrl: undefined });
    expect(view).toEqual({
      orgId: "company-no-db",
      planId: "free",
      planName: "Free",
      name: "Free",
      monthlyUnits: 100,
      priceCents: 0,
      updatedAt: null
    });
    expect(view.name).toBe(view.planName);
  });
});

describe("createCheckoutSession (injected fetch only)", () => {
  const settings: StripeSettings = {
    secretKey: "sk_test_checkout_key",
    webhookSecret: "whsec_checkout_webhook",
    priceIds: { pro: "price_pro_abc", team: "price_team_xyz" }
  };

  it("posts form-encoded subscription parameters and returns sessionId and url", async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(JSON.stringify({ id: "cs_test_123", url: "https://checkout.stripe.test/c/pay/cs_test_123" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    ) as unknown as typeof fetch;

    const result = await createCheckoutSession(
      settings,
      {
        orgId: "company-77",
        planId: "pro",
        successUrl: "https://app.example.test/billing/success",
        cancelUrl: "https://app.example.test/billing/cancel",
        customerId: "cus_123"
      },
      fakeFetch
    );

    expect(result).toEqual({ sessionId: "cs_test_123", url: "https://checkout.stripe.test/c/pay/cs_test_123" });
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const call = (fakeFetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(call[1].method).toBe("POST");
    const headers = call[1].headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk_test_checkout_key");
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");

    const params = new URLSearchParams(String(call[1].body));
    expect(params.get("mode")).toBe("subscription");
    expect(params.get("line_items[0][price]")).toBe("price_pro_abc");
    expect(params.get("line_items[0][quantity]")).toBe("1");
    expect(params.get("success_url")).toBe("https://app.example.test/billing/success");
    expect(params.get("cancel_url")).toBe("https://app.example.test/billing/cancel");
    expect(params.get("client_reference_id")).toBe("company-77");
    expect(params.get("customer")).toBe("cus_123");
  });

  it("omits customer when not supplied and never leaks raw Stripe error bodies", async () => {
    const okFetch = vi.fn(async () =>
      new Response(JSON.stringify({ id: "cs_test_9", url: "https://checkout.stripe.test/c/pay/cs_test_9" }), { status: 200 })
    ) as unknown as typeof fetch;
    await createCheckoutSession(
      settings,
      { orgId: "company-1", planId: "team", successUrl: "https://ok.test", cancelUrl: "https://cancel.test" },
      okFetch
    );
    const okCall = (okFetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(new URLSearchParams(String(okCall[1].body)).has("customer")).toBe(false);

    const failFetch = vi.fn(async () =>
      new Response("raw stripe error detail that must not leak", { status: 402 })
    ) as unknown as typeof fetch;
    await expect(
      createCheckoutSession(
        settings,
        { orgId: "company-1", planId: "team", successUrl: "https://ok.test", cancelUrl: "https://cancel.test" },
        failFetch
      )
    ).rejects.toThrow("Stripe checkout session could not be created (HTTP 402).");
  });

  it("throws a clear non-secret error without calling Stripe when the price ID is missing", async () => {
    const fakeFetch = vi.fn() as unknown as typeof fetch;
    const incomplete: StripeSettings = { ...settings, priceIds: { pro: "", team: "" } };
    await expect(
      createCheckoutSession(
        incomplete,
        { orgId: "company-1", planId: "pro", successUrl: "https://ok.test", cancelUrl: "https://cancel.test" },
        fakeFetch
      )
    ).rejects.toThrow(/price ID is not configured/i);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe("handleStripeWebhook early guards (no network or database)", () => {
  const deps = {
    webhookSecret: "whsec_guard_test",
    priceIds: { pro: "price_pro_abc", team: "price_team_xyz" },
    databaseUrl: undefined
  };

  it("returns 405 with allow: POST for non-POST methods", async () => {
    const response = await handleStripeWebhook(new Request("https://mcp.example.test/stripe/webhook", { method: "GET" }), deps);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("returns 503 without secrets when billing is not configured", async () => {
    const response = await handleStripeWebhook(
      new Request("https://mcp.example.test/stripe/webhook", { method: "POST", body: "{}" }),
      deps
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Billing webhook is not configured." });
  });

  it("returns 400 for an invalid signature before touching any database", async () => {
    const response = await handleStripeWebhook(
      new Request("https://mcp.example.test/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=bad" },
        body: "{}"
      }),
      { ...deps, databaseUrl: "postgresql://user:pass@localhost:5432/db" }
    );
    expect(response.status).toBe(400);
  });
});

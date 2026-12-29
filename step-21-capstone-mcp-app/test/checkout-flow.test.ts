import { describe, expect, it, vi } from "vitest";
import { createCheckoutSession } from "../src/billing";

describe("subscription checkout", () => {
  it("creates a hosted checkout for the selected company plan", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "cs_test_demo", url: "https://checkout.stripe.com/demo" }));
    const result = await createCheckoutSession(
      { secretKey: "sk_test_demo", webhookSecret: "", priceIds: { pro: "price_pro", team: "price_team" } },
      { orgId: "demo", planId: "pro", successUrl: "https://example.com/billing/success", cancelUrl: "https://example.com/billing/cancel" }, request
    );
    expect(result).toEqual({ sessionId: "cs_test_demo", url: "https://checkout.stripe.com/demo" });
    const body = new URLSearchParams(String(request.mock.calls[0]?.[1]?.body));
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_pro");
    expect(body.get("client_reference_id")).toBe("demo");
  });

  it("does not start a live checkout", async () => {
    const request = vi.fn<typeof fetch>();
    await expect(createCheckoutSession(
      { secretKey: "sk_live_demo", webhookSecret: "", priceIds: { pro: "price_pro", team: "price_team" } },
      { orgId: "demo", planId: "pro", successUrl: "https://example.com/success", cancelUrl: "https://example.com/cancel" }, request
    )).rejects.toThrow("test-mode");
    expect(request).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import { EVENT_NAMES, checkPayload, eventDescriptors } from "../../src/events/definitions";

// Step 15, prompt 3: the two event definitions. These run without Neon.
describe("event definitions", () => {
  it("defines exactly order.created and sales.threshold_reached, each with poll and webhook delivery", () => {
    expect(EVENT_NAMES).toEqual(["order.created", "sales.threshold_reached"]);
    for (const d of eventDescriptors()) {
      expect(d.delivery).toEqual(["poll", "webhook"]);
      expect(d.description.length).toBeGreaterThan(40);
      expect(d.payloadSchema).toMatchObject({ type: "object" });
      // No subscription arguments: the company comes from the token, never from input.
      expect(d.inputSchema).toMatchObject({ type: "object", properties: {} });
    }
  });

  it("accepts a small order.created payload", () => {
    const data = { order_number: "SO-01042", order_date: "2026-12-03", customer_name: "Acme Traders", total: 1250.5, item_count: 3 };
    expect(checkPayload("order.created", data)).toEqual(data);
  });

  it("strips anything that isn't in the payload schema, such as an email or a company ID", () => {
    const data = checkPayload("order.created", {
      order_number: "SO-01042",
      order_date: "2026-12-03",
      customer_name: "Acme Traders",
      total: 10,
      item_count: 1,
      customer_email: "buyer@acme.example",
      org_id: "someone-else",
    });
    expect(data).not.toHaveProperty("customer_email");
    expect(data).not.toHaveProperty("org_id");
  });

  it("refuses a payload that breaks its schema", () => {
    expect(() => checkPayload("order.created", { order_number: "42", order_date: "2026-12-03", customer_name: "A", total: 1, item_count: 1 })).toThrow();
    expect(() => checkPayload("order.created", { order_number: "SO-00001", order_date: "2026-12-03", customer_name: "x".repeat(101), total: 1, item_count: 1 })).toThrow();
    expect(() => checkPayload("sales.threshold_reached", { month: "2026-13", total: 1, threshold: 1, order_number: "SO-00001" })).toThrow();
  });

  it("accepts a sales.threshold_reached payload", () => {
    const data = { month: "2026-12", total: 10_250, threshold: 10_000, order_number: "SO-01042" };
    expect(checkPayload("sales.threshold_reached", data)).toEqual(data);
  });
});

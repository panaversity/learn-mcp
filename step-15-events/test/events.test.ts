import { describe, expect, it } from "vitest";
import {
  EVENT_NAMES,
  EVENTS,
  canonicalJson,
  eventDescriptor,
  eventDescriptors,
  eventQueueMessageSchema,
  eventSubscriptionKey,
  orderCreatedEventId,
  orderCreatedOccurrence,
  orderCreatedPayloadSchema,
  salesThresholdReachedEventId,
  salesThresholdReachedOccurrence,
  salesThresholdReachedPayloadSchema
} from "../src/events";
import { checkWebhookSecret, checkWebhookUrl, signWebhook } from "../src/event-webhook";

describe("event catalog", () => {
  it("offers both events with only the delivery modes this server can serve", () => {
    expect(EVENT_NAMES).toEqual(["order.created", "sales.threshold_reached"]);
    for (const name of EVENT_NAMES) {
      expect(EVENTS[name].delivery).toEqual(["poll", "webhook"]);
    }
  });

  it("describes each event as a JSON Schema for events/list", () => {
    const descriptors = eventDescriptors();
    expect(descriptors).toHaveLength(2);
    const order = eventDescriptor("order.created");
    expect(order.name).toBe("order.created");
    expect(order.delivery).toEqual(["poll", "webhook"]);
    expect(order.inputSchema).toMatchObject({ type: "object" });
    expect(order.payloadSchema).toMatchObject({ type: "object" });
  });
});

describe("order.created", () => {
  const order = {
    orderId: "SO-ABC123",
    customerId: "cus-1",
    customerName: "Ada Lovelace",
    totalAmount: 42.5,
    lineCount: 2,
    orderedAt: "2026-12-21"
  };

  it("carries IDs and the total, not the full order or customer record", () => {
    const occurrence = orderCreatedOccurrence(order, { currency: "USD", timestamp: "2026-12-21T10:00:00.000Z" });
    expect(occurrence).toEqual({
      eventId: "order.created:SO-ABC123",
      name: "order.created",
      timestamp: "2026-12-21T10:00:00.000Z",
      data: {
        orderId: "SO-ABC123",
        customerId: "cus-1",
        customerName: "Ada Lovelace",
        totalAmount: 42.5,
        currency: "USD",
        lineCount: 2,
        orderedAt: "2026-12-21"
      }
    });
    expect(occurrence.data).not.toHaveProperty("items");
    expect(occurrence.data).not.toHaveProperty("customerEmail");
  });

  it("derives the same event ID every time for the same order", () => {
    expect(orderCreatedEventId(order.orderId)).toBe("order.created:SO-ABC123");
    expect(orderCreatedEventId(order.orderId)).toBe(orderCreatedEventId(order.orderId));
  });

  it("rejects extra fields, so a payload cannot quietly grow", () => {
    const parsed = orderCreatedPayloadSchema.safeParse({
      ...order,
      currency: "USD",
      customerEmail: "ada@example.test"
    });
    expect(parsed.success).toBe(false);
  });
});

describe("sales.threshold_reached", () => {
  it("carries the month, total, threshold and currency", () => {
    const occurrence = salesThresholdReachedOccurrence(
      { orgId: "org-a", month: "2026-12", total: 10500, threshold: 10000, currency: "USD" },
      { timestamp: "2026-12-21T10:00:00.000Z" }
    );
    expect(occurrence).toEqual({
      eventId: "sales.threshold_reached:org-a:2026-12:1000000",
      name: "sales.threshold_reached",
      timestamp: "2026-12-21T10:00:00.000Z",
      data: { month: "2026-12", total: 10500, threshold: 10000, currency: "USD" }
    });
  });

  it("keys the event by company, month and threshold in minor units", () => {
    expect(salesThresholdReachedEventId("org-a", "2026-12", 10000)).toBe(
      salesThresholdReachedEventId("org-a", "2026-12", 10000)
    );
    expect(salesThresholdReachedEventId("org-a", "2026-12", 10000)).not.toBe(
      salesThresholdReachedEventId("org-b", "2026-12", 10000)
    );
    expect(salesThresholdReachedEventId("org-a", "2026-11", 10000)).not.toBe(
      salesThresholdReachedEventId("org-a", "2026-12", 10000)
    );
  });

  it("rejects a bad month and negative money", () => {
    expect(salesThresholdReachedPayloadSchema.safeParse({
      month: "2026-13", total: 1, threshold: 1, currency: "USD"
    }).success).toBe(false);
    expect(salesThresholdReachedPayloadSchema.safeParse({
      month: "2026-12", total: -1, threshold: 1, currency: "USD"
    }).success).toBe(false);
  });
});

describe("subscription identity", () => {
  it("gives the same key for equal arguments in a different order", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }));
    expect(eventSubscriptionKey("order.created", { b: 2, a: 1 }, "poll")).toBe(
      eventSubscriptionKey("order.created", { a: 1, b: 2 }, "poll")
    );
  });

  it("keeps modes and webhook URLs apart", () => {
    expect(eventSubscriptionKey("order.created", {}, "poll")).not.toBe(
      eventSubscriptionKey("order.created", {}, "webhook", "https://example.com/hook")
    );
    expect(eventSubscriptionKey("order.created", {}, "webhook", "https://example.com/a")).not.toBe(
      eventSubscriptionKey("order.created", {}, "webhook", "https://example.com/b")
    );
  });

  it("validates the queue message tenant envelope", () => {
    expect(eventQueueMessageSchema.safeParse({
      v: 1,
      tenant: { orgId: "org-1", userId: "user-1", requestId: "req-1" },
      eventId: "order.created:SO-1"
    }).success).toBe(true);
    expect(eventQueueMessageSchema.safeParse({
      v: 1,
      tenant: { orgId: "org-1", userId: "user-1" },
      eventId: "order.created:SO-1"
    }).success).toBe(false);
  });
});

describe("webhook safety", () => {
  it("accepts public https URLs", () => {
    for (const url of ["https://example.com/hook", "https://8.8.8.8/hook", "https://sub.example.co.uk:8443/a?b=1"]) {
      expect(checkWebhookUrl(url).ok, url).toBe(true);
    }
  });

  it("rejects plain http, userinfo and local or private hosts", () => {
    for (const url of [
      "http://example.com/hook",
      "https://user:pass@example.com/hook",
      "https://localhost/hook",
      "https://app.localhost/hook",
      "https://example.local/hook",
      "https://service.internal/hook",
      "https://127.0.0.1/hook",
      "https://10.1.2.3/hook",
      "https://172.16.0.1/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/hook",
      "https://[fd00::1]/hook",
      "https://[fe80::1]/hook",
      "https://[::ffff:127.0.0.1]/hook"
    ]) {
      expect(checkWebhookUrl(url).ok, url).toBe(false);
    }
  });

  it("requires a whsec_ secret of 24 to 64 bytes", () => {
    const good = "whsec_" + btoa(String.fromCharCode(...new Array(24).fill(7)));
    expect(checkWebhookSecret(good).ok).toBe(true);
    expect(checkWebhookSecret("not-a-secret").ok).toBe(false);
    expect(checkWebhookSecret("whsec_" + btoa("short")).ok).toBe(false);
  });

  it("signs the id, timestamp and raw body deterministically", async () => {
    const secret = "whsec_" + btoa(String.fromCharCode(...new Array(32).fill(3)));
    const first = await signWebhook(secret, "msg_1", 1700000000, "{\"a\":1}");
    expect(first).toBe(await signWebhook(secret, "msg_1", 1700000000, "{\"a\":1}"));
    expect(first.startsWith("v1,")).toBe(true);
    expect(first).not.toBe(await signWebhook(secret, "msg_1", 1700000000, "{\"a\":2}"));
  });
});

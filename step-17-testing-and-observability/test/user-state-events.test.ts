import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { eventSubscriptionKey } from "../src/events";
import { userStateFor, type EventSubscription } from "../src/user-state";

const USER = "events-user";

function stubFor(org: string) {
  return userStateFor({ orgId: org, userId: USER }, env.USER_STATE);
}

function pollSubscription(key: string): Omit<EventSubscription, "createdAt" | "lastSeenAt"> {
  return { key, id: "sub_poll", name: "order.created", argsJson: "{}", mode: "poll", refreshBefore: null };
}

function webhookSubscription(key: string, url: string, refreshBefore: number): Omit<EventSubscription, "createdAt" | "lastSeenAt"> {
  return {
    key,
    id: "sub_webhook",
    name: "order.created",
    argsJson: "{}",
    mode: "webhook",
    url,
    secret: "whsec_test",
    refreshBefore
  };
}

function event(orderId: string) {
  return {
    eventId: `order.created:${orderId}`,
    name: "order.created",
    timestamp: "2026-12-21T10:00:00.000Z",
    data: { orderId, totalAmount: 10 }
  };
}

describe("UserState event subscriptions", () => {
  it("keeps the same user's subscriptions apart between companies", { timeout: 30_000 }, async () => {
    const key = eventSubscriptionKey("order.created", {}, "poll");
    await stubFor("events-org-isolation-a").upsertEventSubscription(pollSubscription(key));

    expect(await stubFor("events-org-isolation-b").listEventSubscriptions()).toEqual([]);
    expect((await stubFor("events-org-isolation-a").listEventSubscriptions()).map((sub) => sub.key)).toEqual([key]);
  });

  it("stores poll events in order and advances the cursor", { timeout: 30_000 }, async () => {
    const stub = stubFor("events-org-poll");
    const key = eventSubscriptionKey("order.created", {}, "poll");
    await stub.upsertEventSubscription(pollSubscription(key));

    const first = await stub.pollEvents(key, null, 10);
    expect(first).toMatchObject({ events: [], cursor: "0", truncated: false });

    await stub.deliverEvent(event("SO-1"));
    const second = await stub.pollEvents(key, first.cursor, 10);
    expect(second.events.map((item) => item.eventId)).toEqual(["order.created:SO-1"]);
    expect(second.cursor).toBe("1");
    expect(second.truncated).toBe(false);
  });

  it("ignores a duplicate delivery of the same event ID", { timeout: 30_000 }, async () => {
    const stub = stubFor("events-org-dedupe");
    const key = eventSubscriptionKey("order.created", {}, "poll");
    await stub.upsertEventSubscription(pollSubscription(key));

    await stub.deliverEvent(event("SO-2"));
    const duplicate = await stub.deliverEvent(event("SO-2"));
    expect(duplicate.pollStored).toBe(0);
    expect((await stub.pollEvents(key, "0", 10)).events).toHaveLength(1);
  });

  it("returns a webhook target until its delivery is marked, then stops", { timeout: 30_000 }, async () => {
    const stub = stubFor("events-org-webhook");
    const url = "https://example.com/hook";
    const key = eventSubscriptionKey("order.created", {}, "webhook", url);
    await stub.upsertEventSubscription(webhookSubscription(key, url, Date.now() + 60_000));

    const first = await stub.deliverEvent(event("SO-3"));
    expect(first.webhooks.map((target) => target.subscriptionId)).toEqual(["sub_webhook"]);
    // Still offered after a failed POST (no mark).
    expect((await stub.deliverEvent(event("SO-3"))).webhooks).toHaveLength(1);

    await stub.markWebhookDelivered(key, "order.created:SO-3");
    expect((await stub.deliverEvent(event("SO-3"))).webhooks).toHaveLength(0);
  });

  it("drops an expired webhook subscription instead of delivering", { timeout: 30_000 }, async () => {
    const stub = stubFor("events-org-expired");
    const url = "https://example.com/old-hook";
    const key = eventSubscriptionKey("order.created", {}, "webhook", url);
    await stub.upsertEventSubscription(webhookSubscription(key, url, Date.now() - 1));

    expect((await stub.deliverEvent(event("SO-4"))).webhooks).toEqual([]);
    expect(await stub.listEventSubscriptions()).toEqual([]);
  });

  it("removes a subscription", { timeout: 30_000 }, async () => {
    const stub = stubFor("events-org-remove");
    const key = eventSubscriptionKey("order.created", {}, "poll");
    await stub.upsertEventSubscription(pollSubscription(key));
    expect(await stub.removeEventSubscription(key)).toBe(true);
    expect(await stub.removeEventSubscription(key)).toBe(false);
    expect(await stub.listEventSubscriptions()).toEqual([]);
  });

  it("marks a cursor older than the ring as truncated", { timeout: 60_000 }, async () => {
    const stub = stubFor("events-org-truncated");
    const key = eventSubscriptionKey("order.created", {}, "poll");
    await stub.upsertEventSubscription(pollSubscription(key));
    for (let index = 0; index < 101; index++) await stub.deliverEvent(event(`SO-T-${index}`));

    const polled = await stub.pollEvents(key, "0", 10);
    expect(polled.truncated).toBe(true);
    expect(polled.events).toHaveLength(10);
  });
});

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { deliverEventToCompany } from "../src/event-consumer";
import { eventSubscriptionKey, type EventOccurrence } from "../src/events";
import { userStateFor } from "../src/user-state";

// The same user ID in two companies: the strongest form of the isolation
// check, because only the company in the Durable Object name keeps them apart.
const USER = "shared-event-user";
const ORG_A = "events-delivery-org-a";
const ORG_B = "events-delivery-org-b";

const KEY = eventSubscriptionKey("order.created", {}, "poll");

function occurrence(orderId: string): EventOccurrence {
  return {
    eventId: `order.created:${orderId}`,
    name: "order.created",
    timestamp: "2026-12-21T10:00:00.000Z",
    data: { orderId, totalAmount: 10 }
  };
}

function stateFor(orgId: string) {
  return userStateFor({ orgId, userId: USER }, env.USER_STATE);
}

beforeAll(async () => {
  // Only the member table is needed by the fan-out, so the test builds it
  // directly instead of replaying the whole auth schema.
  await env.AUTH_DB.prepare(
    `CREATE TABLE IF NOT EXISTS member (
       id text PRIMARY KEY,
       organizationId text NOT NULL,
       userId text NOT NULL,
       role text NOT NULL,
       createdAt integer NOT NULL
     )`
  ).run();
  const now = Date.now();
  for (const [id, orgId] of [["delivery-a", ORG_A], ["delivery-b", ORG_B]] as const) {
    await env.AUTH_DB.prepare("INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)")
      .bind(id, orgId, USER, "member", now).run();
  }
  for (const orgId of [ORG_A, ORG_B]) {
    await stateFor(orgId).upsertEventSubscription({
      key: KEY,
      id: `sub_${orgId}`,
      name: "order.created",
      argsJson: "{}",
      mode: "poll",
      refreshBefore: null
    });
  }
}, 60_000);

describe("event fan-out", () => {
  it("delivers only to members of the event's company", { timeout: 30_000 }, async () => {
    const result = await deliverEventToCompany(env, ORG_A, occurrence("SO-A1"));
    expect(result.members).toBe(1);
    expect(result.pollStored).toBe(1);

    const a = await stateFor(ORG_A).pollEvents(KEY, "0", 10);
    const b = await stateFor(ORG_B).pollEvents(KEY, "0", 10);
    expect(a.events.map((event) => event.eventId)).toEqual(["order.created:SO-A1"]);
    expect(b.events).toEqual([]);
  });

  it("ignores a duplicate delivery of the same event", { timeout: 30_000 }, async () => {
    await deliverEventToCompany(env, ORG_A, occurrence("SO-A2"));
    const duplicate = await deliverEventToCompany(env, ORG_A, occurrence("SO-A2"));
    expect(duplicate.pollStored).toBe(0);

    const polled = await stateFor(ORG_A).pollEvents(KEY, "0", 10);
    expect(polled.events.filter((event) => event.eventId === "order.created:SO-A2")).toHaveLength(1);
  });
});

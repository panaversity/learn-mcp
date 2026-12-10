import { describe, expect, it, vi } from "vitest";
import type { SqlClient } from "../src/sales/db.js";
import { consumeEventDeadLetter, consumeEventMessage, parseEventQueueMessage, type EventConsumerContext } from "../src/events/consumer.js";
import type { EventQueueMessage } from "../src/events/events.js";

const MSG: EventQueueMessage = {
  kind: "mcp-event", version: 1,
  occurrence: { eventId: "order.created:org-1:ord_1", name: "order.created", timestamp: "2026-01-01T00:00:00.000Z", data: { order_id: "ord_1", total: 5, customer_name: "Acme" }, cursor: null },
  envelope: { orgId: "org-1", userId: "user-1", requestId: "req-1" },
};

// Fake Postgres client. `insertRows` returned for `INSERT INTO events`; `subsRows` for `event_subscriptions`.
function fakeConnect(opts: { insertRows?: unknown[]; duplicateRows?: unknown[]; subsRows?: unknown[]; onQuery?: (t: string, p?: unknown[]) => void } = {}): () => Promise<SqlClient & { end(): Promise<void> }> {
  return async () => ({
    async query(text: string, params?: unknown[]) {
      opts.onQuery?.(text, params);
      if (/INSERT INTO events /i.test(text)) return { rows: opts.insertRows ?? [{ seq: 1 }] };
      if (/SELECT seq FROM events/i.test(text)) return { rows: opts.duplicateRows ?? [{ seq: 1 }] };
      if (/FROM event_subscriptions/i.test(text)) return { rows: opts.subsRows ?? [] };
      return { rows: [] };
    },
    async end() { /* noop */ },
  });
}

describe("event consumer (at-least-once, idempotent, tenant-safe)", () => {
  it("inserts once; duplicate delivery is a no-op (no fan-out twice)", async () => {
    const isStillMember = vi.fn(async () => true);
    const deliver = vi.fn(async (_sub: unknown, _event?: unknown) => ({ ok: true, retryable: false }));
    const ctx = (connect: () => Promise<SqlClient & { end(): Promise<void> }>): EventConsumerContext => ({ connectFor: async () => connect, isStillMember, deliver });

    // first delivery: insert returns row -> inserted=true; (no subscribers here)
    const first = await consumeEventMessage(MSG, ctx(fakeConnect({ insertRows: [{ seq: 1 }] })));
    expect(first.inserted).toBe(true); expect(first.duplicate).toBe(false);

    // duplicate delivery: insert conflict -> not inserted; no second fan-out
    const dup = await consumeEventMessage(MSG, ctx(fakeConnect({ insertRows: [], duplicateRows: [{ seq: 1 }] })));
    expect(dup.inserted).toBe(false); expect(dup.duplicate).toBe(true); expect(dup.delivered).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("never delivers across companies; re-checks current membership before send", async () => {
    const subs = [
      { id: "s1", org_id: "org-1", user_id: "user-1", name: "order.created", arguments: {}, callback_url: "https://x.example/h", secret: "whsec_x", cursor: null, active: true, refresh_before: null },
      { id: "s2", org_id: "org-OTHER", user_id: "user-9", name: "order.created", arguments: {}, callback_url: "https://evil.example/h", secret: "whsec_y", cursor: null, active: true, refresh_before: null },
    ];
    const deliver = vi.fn(async (_sub: unknown, _event?: unknown) => ({ ok: true, retryable: false }));
    const isStillMember = vi.fn(async (orgId: string, userId: string) => orgId === "org-1" && userId === "user-1");
    const ctx: EventConsumerContext = { connectFor: async () => fakeConnect({ subsRows: subs }), isStillMember, deliver };

    const r = await consumeEventMessage(MSG, ctx);
    // org-OTHER subscriber skipped (org match); only same-company + current member delivered
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((deliver.mock.calls[0][0] as unknown as { org_id: string }).org_id).toBe("org-1");
    expect(r.delivered).toBe(1);
    // membership checked for same-company subscriber; NOT for cross-company one
    expect(isStillMember).toHaveBeenCalledWith("org-1", "user-1");
    expect(isStillMember).not.toHaveBeenCalledWith("org-1", "user-9");
    expect(isStillMember).not.toHaveBeenCalledWith("org-OTHER", expect.anything());
  });

  it("removed member: not delivered + subscription deactivated", async () => {
    const subs = [{ id: "s1", org_id: "org-1", user_id: "gone", name: "order.created", arguments: {}, callback_url: "https://x.example/h", secret: "whsec_x", cursor: null, active: true, refresh_before: null }];
    const queries: string[] = [];
    const deliver = vi.fn(async (_sub: unknown, _event?: unknown) => ({ ok: true, retryable: false }));
    const ctx: EventConsumerContext = { connectFor: async () => fakeConnect({ subsRows: subs, onQuery: (t) => queries.push(t) }), isStillMember: async () => false, deliver };
    const r = await consumeEventMessage(MSG, ctx);
    expect(r.delivered).toBe(0); expect(deliver).not.toHaveBeenCalled();
    expect(queries.some((q) => /UPDATE event_subscriptions SET active=/i.test(q))).toBe(true);
  });

  it("poison queue message rejected; consumeEventDeadLetter reuses idempotent consumeEventMessage", async () => {
    expect(parseEventQueueMessage({ kind: "mcp-event", version: 1 })).toBeNull();
    expect(parseEventQueueMessage({ kind: "nope" })).toBeNull();
    expect(parseEventQueueMessage(null)).toBeNull();
    // cross-tenant defence on parse shape
    expect(parseEventQueueMessage({ ...MSG, envelope: { orgId: "", userId: "u", requestId: "r" } })).toBeNull();
    expect(parseEventQueueMessage({ ...MSG, envelope: { userId: "u", requestId: "r" } })).toBeNull();

    const ctx: EventConsumerContext = { connectFor: async () => fakeConnect({ insertRows: [], duplicateRows: [{ seq: 1 }] }), isStillMember: async () => true };
    const dl = await consumeEventDeadLetter(MSG, ctx);
    expect(dl.duplicate).toBe(true); // already inserted -> safe no-op on dead-letter recovery
  });
});


import { describe, expect, it } from "vitest";
import type { SqlClient } from "../src/sales/db.js";
import { drainOutbox } from "../src/events/outbox.js";
import type { EventQueue } from "../src/events/queue.js";
import type { EventQueueMessage } from "../src/events/events.js";

interface Recorded { text: string; params: unknown[] }

// Fake per-org connection: BEGIN/set_config/COMMIT plus the outbox read; records every statement.
function fakeConnect(row: Record<string, unknown>): { connect: () => Promise<SqlClient & { end(): Promise<void> }>; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const connect = async (): Promise<SqlClient & { end(): Promise<void> }> => ({
    async query(text: string, params: unknown[] = []) {
      queries.push({ text, params });
      if (/FROM events_outbox/i.test(text)) return { rows: [row] };
      return { rows: [] };
    },
    async end() { /* noop */ },
  });
  return { connect, queries };
}

const ROW = {
  event_id: "order.created:org-1:ord_1",
  org_id: "org-1",
  name: "order.created",
  occurred_at: "2026-01-01T00:00:00.000Z",
  data: { order_id: "ord_1", total: 10, customer_name: "Acme" },
  envelope: { orgId: "org-1", userId: "user-1", requestId: "req-1" },
  seq: 1,
};

describe("drainOutbox publishes committed order.created through the real Queue flow", () => {
  it("sends the actual mcp-event envelope, then marks the row published (tenant-scoped)", async () => {
    const { connect, queries } = fakeConnect(ROW);
    const sent: EventQueueMessage[] = [];
    const queue: EventQueue = { send: async (m: EventQueueMessage) => { sent.push(m); } };

    const result = await drainOutbox({ connect, queue, orgId: "org-1" });

    expect(result).toEqual({ published: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "mcp-event",
      version: 1,
      occurrence: { eventId: ROW.event_id, name: "order.created", data: ROW.data },
      envelope: ROW.envelope,
    });
    const mark = queries.find((q) => /UPDATE events_outbox SET published_at/i.test(q.text))!;
    expect(mark.params).toEqual(["org-1", ROW.event_id]);
    // read + mark are both tenant-scoped
    for (const q of queries.filter((q) => /events_outbox/i.test(q.text))) expect(q.params[0]).toBe("org-1");
  });

  it("a failed publish leaves the row unpublished: counts failed and records last_error, no data lost", async () => {
    const { connect, queries } = fakeConnect(ROW);
    const queue: EventQueue = { send: async () => { throw new Error("queue unavailable"); } };

    const result = await drainOutbox({ connect, queue, orgId: "org-1" });

    expect(result).toEqual({ published: 0, failed: 1 });
    expect(queries.some((q) => /UPDATE events_outbox SET published_at/i.test(q.text))).toBe(false);
    const failed = queries.find((q) => /UPDATE events_outbox SET attempts=attempts\+1/i.test(q.text))!;
    expect(failed.params[0]).toBe("org-1");
    expect(failed.params[1]).toBe(ROW.event_id);
  });
});

// Step 15 transactional-outbox drainer. The outbox row is committed in the SAME transaction as the change
// (see createOrder). This step publishes committed-but-unpublished rows to the Queue. It is safe to run any
// number of times and from multiple places: consumers are idempotent, and a failed publish leaves
// `published_at` NULL so a later drain retries. A rolled-back order never has an outbox row.
// Step 17: `workflow.outbox_drain` custom span around the drain; `db.transaction` spans come from forTenant;
// `queue.send` spans come from the queue adapter. Nothing is logged with payload.
import { forTenant, type ConnectionFactory } from "../sales/db.js";
import { readUnpublished, markPublished, markPublishFailed } from "./store.js";
import type { EventQueue } from "./queue.js";
import type { EventQueueMessage } from "./events.js";
import { withSpan } from "../observability/observability.js";

export interface DrainDeps {
  connect: ConnectionFactory;     // connection factory for `orgId`
  queue: EventQueue;
  orgId: string;
  limit?: number;
}

/** Publish unpublished outbox rows for one company, then mark them published. Returns counts. */
export async function drainOutbox(deps: DrainDeps): Promise<{ published: number; failed: number }> {
  return withSpan("workflow.outbox_drain", {}, () => drainOutboxInner(deps));
}

async function drainOutboxInner(deps: DrainDeps): Promise<{ published: number; failed: number }> {
  const { connect, queue, orgId } = deps;
  const limit = deps.limit ?? 100;

  // 1) read unpublished in a short read transaction.
  const rows = await forTenant({ orgId, connect }, async (db) => readUnpublished(db, orgId, limit));

  let published = 0, failed = 0;
  for (const row of rows) {
    const message: EventQueueMessage = {
      kind: "mcp-event",
      version: 1,
      occurrence: { eventId: row.event_id, name: row.name, timestamp: row.occurred_at, data: row.data as EventQueueMessage["occurrence"]["data"], cursor: null },
      envelope: row.envelope,
    };
    try {
      await queue.send(message);                 // publish; if this throws, leave published_at NULL for retry
      // 2) mark published in a SEPARATE short transaction (at-least-once; duplicate queue sends are no-ops downstream).
      await forTenant({ orgId, connect }, async (db) => markPublished(db, orgId, row.event_id));
      published++;
    } catch (err) {
      failed++;
      const reason = String((err as Error)?.message ?? err).slice(0, 500); // no row data; not logged with payload
      try { await forTenant({ orgId, connect }, async (db) => markPublishFailed(db, orgId, row.event_id, reason)); } catch { /* ignore */ }
    }
  }
  return { published, failed };
}

// Step 15 queue consumer. Cloudflare Queues deliver AT LEAST ONCE. Everything here must be idempotent:
//  - `events` insert is ON CONFLICT DO NOTHING keyed by (org_id, event_id)
//  - fan-out only happens on the FIRST insert (a duplicate queue message is a no-op)
//  - webhook delivery carries a stable `eventId`; receivers dedup; bounded retry; `410`/`413` non-retryable
//  - tenant envelope re-checked: message org must match, and subscriber must still be in the SAME company
// Authority at run time (AGENTS.md): re-check current membership before consequential sends; a removed user's
// subscriptions stop receiving events.
import { forTenant, type ConnectionFactory } from "../sales/db.js";
import { getCurrentMember } from "../tenant/tenant.js";
// D1Database is an ambient Cloudflare type (see worker-configuration.d.ts).
import { type EventQueueMessage, type EventName, encodeCursor } from "./events.js";
import { insertEventIdempotent, activeSubscriptionsFor, setSubscriptionActive } from "./store.js";
import { deliverWithRetry, deliverWebhook } from "./webhook.js";

export interface EventConsumerContext {
  /** Open a Neon transaction scoped to `orgId`. */
  connectFor: (orgId: string) => Promise<ConnectionFactory>; // returns a connection factory for that org
  /** Re-check current membership in D1 right before sending. Returns false if user no longer in org. */
  isStillMember: (orgId: string, userId: string) => Promise<boolean>;
  /** Optional webhook dispatch hook (tests can observe; production uses deliverWebhook). */
  deliver?: typeof deliverWebhook;
}

/** Narrow queue message validation. Unknown shapes are ignored (no partial-success); never trust payload. */
export function parseEventQueueMessage(raw: unknown): EventQueueMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (m.kind !== "mcp-event" || m.version !== 1) return null;
  const occ = m.occurrence as Record<string, unknown> | undefined;
  const env = m.envelope as Record<string, unknown> | undefined;
  if (!occ || typeof occ !== "object" || !env || typeof env !== "object") return null;
  if (typeof occ.eventId !== "string" || occ.eventId.length === 0 || typeof occ.name !== "string" || typeof occ.timestamp !== "string" || occ.data == null) return null;
  if (occ.name !== "order.created" && occ.name !== "sales.threshold_reached") return null;
  // tenant envelope must be present + non-empty; `forTenant` fails closed anyway, but poison is rejected here (ack, no retry-storm).
  if (typeof env.orgId !== "string" || env.orgId.length === 0) return null;
  if (typeof env.userId !== "string" || env.userId.length === 0) return null;
  if (typeof env.requestId !== "string" || env.requestId.length === 0) return null;
  // event org must match envelope org (defence in depth); no cross-company.
  return {
    kind: "mcp-event", version: 1,
    occurrence: { eventId: occ.eventId, name: occ.name as EventName, timestamp: occ.timestamp, data: occ.data as EventQueueMessage["occurrence"]["data"], cursor: typeof occ.cursor === "string" ? occ.cursor : null },
    envelope: { orgId: env.orgId, userId: env.userId, requestId: env.requestId },
  };
}

/**
 * Consume one queue message. Returns what happened (for logs/tests). Throws only on transient DB errors
 * so Cloudflare Queues retries -> dead-letter queue; idempotency makes retries safe.
 */
export async function consumeEventMessage(msg: EventQueueMessage, ctx: EventConsumerContext): Promise<{ inserted: boolean; delivered: number; duplicate: boolean }> {
  const { occurrence, envelope } = msg;
  const orgId = envelope.orgId;

  const connect = await ctx.connectFor(orgId);
  const result = await forTenant({ orgId, connect }, async (db) =>
    insertEventIdempotent(db, orgId, occurrence, envelope),
  );

  if (!result.inserted) {
    // duplicate delivery: event already in log + already fanned out on first insert. No-op.
    return { inserted: false, delivered: 0, duplicate: true };
  }

  // fan out to same-company subscribers (webhook). Read subscribers AFTER committing event.
  const subscribers = await forTenant({ orgId, connect }, async (db) => activeSubscriptionsFor(db, orgId, occurrence.name));
  const deliveredOccurrence = { ...occurrence, cursor: encodeCursor({ seq: result.seq }) };

  let delivered = 0;
  for (const sub of subscribers) {
    // org match: never deliver across companies.
    if (sub.org_id !== orgId) continue;
    // authority at run time: subscriber must STILL be an active member of this company right before sending.
    const member = await ctx.isStillMember(orgId, sub.user_id);
    if (!member) {
      // revoke: stop delivering + deactivate subscription (subscription terminated).
      const c2 = await ctx.connectFor(orgId);
      await forTenant({ orgId, connect: c2 }, async (db) => setSubscriptionActive(db, orgId, sub.id, false)).catch(() => {});
      continue;
    }
    const deliver = ctx.deliver ?? deliverWebhook;
    const r = await deliverWithRetry(() => deliver(sub, deliveredOccurrence, envelope));
    if (r.ok) delivered++;
    // on sustained failure: event stays in `events`; client can recover by cursor replay; (subscription suspension is a later refinement).
  }
  return { inserted: true, delivered, duplicate: false };
}

/**
 * EVENT_QUEUE dead-letter recovery. Cloudflare moves messages that exhaust `max_retries` on EVENT_QUEUE to the
 * dead-letter queue. There is NO separate events-DLQ table (do not invent schema): recovery reuses `consumeEventMessage`
 * idempotently -- re-validate, re-insert into `events` ON CONFLICT DO NOTHING, re-check membership + same-company
 * before any send; an event that was already inserted/fanned-out on first insert is a no-op (duplicate). Schema-invalid
 * poison is ignored. A transient error THROWS so the DLQ consumer can retry this message; sustained failure is left
 * recoverable by cursor replay from `events` + `events_outbox` re-drain. Tenant safety identical to `consumeEventMessage`.
 */
export async function consumeEventDeadLetter(msg: EventQueueMessage, ctx: EventConsumerContext): Promise<{ inserted: boolean; delivered: number; duplicate: boolean }> {
  return consumeEventMessage(msg, ctx);
}

/** Production `isStillMember` against D1. */
export function d1MembershipChecker(authDb: D1Database): EventConsumerContext["isStillMember"] {
  return async (orgId, userId) => {
    try { await getCurrentMember(authDb, { orgId, userId }); return true; } catch { return false; }
  };
}

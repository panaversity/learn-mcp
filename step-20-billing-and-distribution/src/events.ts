/**
 * Step 15: Events.
 *
 * An event is a small, server-initiated notice that something happened in the
 * business: a new order, or monthly sales crossing a threshold. Clients that
 * support the MCP Events extension subscribe to them; clients that do not call
 * `list_recent_events` instead.
 *
 * Three rules, same as the rest of this server:
 *
 *  - **Small payloads.** An event carries ids and numbers, never full records
 *    and never personal data. The model that receives it decides what to do
 *    with it; the payload only has to be enough to act (order id, total,
 *    customer name, month, threshold).
 *  - **Idempotent delivery.** Every event has a unique id, and storing it uses
 *    `on conflict (event_id) do nothing`, so delivering the same event twice
 *    does no harm. A client that sees the same id twice ignores the copy.
 *  - **Tenant scoped.** An event belongs to one company (`org_id`), and every
 *    read filters on it. One company never sees another's events.
 *
 * Events travel through a queue (like step 12's imports) so emitting one never
 * blocks the tool call that caused it, and the consumer re-checks the user's
 * membership before it stores anything, because the message may be consumed
 * minutes later.
 */

import type { Auth } from "./auth";
import type { Database, Row } from "./db";
import { recheckMembership } from "./identity";

/** The two events this step defines. */
export type EventName = "order.created" | "sales.threshold_reached";

/** The payload of `order.created`: ids and totals, no personal data. */
export type OrderCreatedPayload = {
  order_id: string;
  customer_id: string;
  customer_name: string;
  order_date: string | null;
  lines: number;
  units: number;
  total: number;
};

/** The payload of `sales.threshold_reached`. */
export type SalesThresholdReachedPayload = {
  month: string;
  total: number;
  threshold: number;
};

export type EventPayload = OrderCreatedPayload | SalesThresholdReachedPayload;

/** One stored event, as returned by `list_recent_events`. */
export type EventRecord = {
  event_id: string;
  name: EventName;
  org_id: string;
  created_at: string;
  payload: Record<string, unknown>;
};

/** The message that travels on the queue. */
export type EventMessage = {
  /** Tenant envelope, step 7. Never taken from tool input. */
  orgId: string;
  orgName: string;
  userId: string;
  requestId: string;
  eventId: string;
  name: EventName;
  payload: Record<string, unknown>;
  createdAt: string;
};

/** What the tool needs from the queue binding, so a test can pass a stub. */
export type EventQueue = {
  sendBatch(messages: { body: EventMessage }[]): Promise<void>;
};

export class EventInputError extends Error {}
export class EventSetupError extends Error {}

/** Build a unique event id. */
export function createEventId(): string {
  return `evt-${crypto.randomUUID()}`;
}

/** ---------------------------------------------------------------------------\n * SQL\n * ------------------------------------------------------------------------- */

export const INSERT_EVENT_SQL = `insert into public.events\n       (org_id, event_id, name, payload, created_by, created_at)\nvalues ($1, $2, $3, $4::jsonb, $5, $6::timestamptz)\non conflict (event_id) do nothing\nreturning event_id`;

export const LIST_RECENT_EVENTS_SQL = `select event_id, name,\n       to_char(created_at, 'YYYY-MM-DD\"T\"HH24:MI:SSOF') as created_at,\n       payload\n  from public.events\n where org_id = $1\n order by created_at desc\n limit $2`;

export const COUNT_RECENT_EVENTS_SQL = `select count(*)::int as total from public.events where org_id = $1`;

/** ---------------------------------------------------------------------------\n * The consumer\n * ------------------------------------------------------------------------- */

export type EventRunContext = {
  auth: Auth;
  db: Database;
};

export type EventOutcome =
  | { status: "handled"; eventId: string; duplicate: boolean }
  | { status: "refused"; reason: string }
  | { status: "skipped"; reason: "missing" };

/**
 * Process one queue message.
 *
 * Returns "handled" when the event was stored (or found to be a duplicate,
 * which is still a successful delivery). Throws on a database failure so the
 * queue retries.
 */
export async function processEventMessage(
  context: EventRunContext,
  message: EventMessage,
): Promise<EventOutcome> {
  const { auth, db } = context;
  const { orgId, userId, eventId, name, payload, createdAt } = message;

  if (!orgId || !userId || !eventId || !name) {
    return { status: "skipped", reason: "missing" };
  }

  // Authority at run time: the message may be consumed minutes later.
  const membership = await recheckMembership(auth, userId, orgId);
  if (!membership.member) {
    return { status: "refused", reason: "You are no longer a member of this company, so the event was not stored." };
  }

  return db.forTenant(orgId, async ({ query }) => {
    const inserted = await query<Row>(INSERT_EVENT_SQL, [
      orgId,
      eventId,
      name,
      JSON.stringify(payload ?? {}),
      userId,
      createdAt,
    ]);
    const duplicate = inserted.length === 0;
    return { status: "handled", eventId, duplicate };
  });
}

/** ---------------------------------------------------------------------------\n * Helpers\n * ------------------------------------------------------------------------- */

/** The default number of recent events `list_recent_events` returns. */
export const DEFAULT_RECENT_EVENT_LIMIT = 20;
export const MAX_RECENT_EVENT_LIMIT = 50;

export function clampRecentEventLimit(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_RECENT_EVENT_LIMIT;
  return Math.min(MAX_RECENT_EVENT_LIMIT, Math.floor(n));
}

/** Short, model-sized description of a stored event. */
export function describeEvent(record: EventRecord): string {
  const payload = record.payload ?? {};
  return `${record.created_at}  ${record.name}  ${JSON.stringify(payload)}`;
}

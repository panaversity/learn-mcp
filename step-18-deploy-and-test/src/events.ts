import type { Client } from "pg";
import type { TenantEnvelope } from "./tenant";

declare global {
  namespace Cloudflare {
    interface Env {
      EVENTS: Queue<EventMessage>;
    }
  }
}

export const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// What create_order enqueues. The actual Neon write (recordEvent) and,
// for sales.threshold_reached, the once-per-month dedup check
// (claimThresholdMonth) both happen in the queue consumer
// (processEventMessage in src/index.ts) - never in create_order's own
// tool handler - so a slow or unreachable subscriber never adds
// latency to placing an order, the same reasoning step 12's
// bulk_import_orders already follows for its own queue.
export interface EventMessage {
  envelope: TenantEnvelope;
  eventId: string;
  type: EventType;
  payload: Record<string, unknown>;
  // Present only for sales.threshold_reached - the calendar month
  // (YYYY-MM) a crossing is claimed against. See claimThresholdMonth.
  dedupeKey?: string;
}

// True only the first time this org/month pair is claimed - a second
// order in the same month that's still over threshold calls this
// again and gets false, so sales.threshold_reached fires at most once
// per company per month. The insert itself, not a prior read, is what
// decides the race: two orders landing in the same queue batch can
// both attempt this, but only one INSERT actually succeeds.
export async function claimThresholdMonth(client: Client, orgId: string, month: string): Promise<boolean> {
  const result = await client.query(
    "insert into threshold_notifications (org_id, month) values ($1, $2) on conflict do nothing returning month",
    [orgId, month],
  );
  return result.rows.length > 0;
}

// `on conflict do nothing` on the real primary key (org_id, event_id)
// is the actual deduplication: a queue message redelivered after an
// ack was lost writes the exact same row a second time as a no-op,
// never a second event a client could double-count.
export async function recordEvent(
  client: Client,
  orgId: string,
  eventId: string,
  type: EventType,
  payload: Record<string, unknown>,
): Promise<void> {
  await client.query(
    "insert into events (org_id, event_id, type, payload) values ($1, $2, $3, $4) on conflict do nothing",
    [orgId, eventId, type, JSON.stringify(payload)],
  );
}

export interface StoredEvent {
  eventId: string;
  type: EventType;
  payload: Record<string, unknown>;
  createdAt: string;
}

const MAX_RECENT_EVENTS = 50;

export async function listRecentEvents(client: Client, orgId: string, limit: number): Promise<StoredEvent[]> {
  const result = await client.query<{
    event_id: string;
    type: EventType;
    payload: Record<string, unknown>;
    created_at: string;
  }>(
    "select event_id, type, payload, created_at from events where org_id = $1 order by created_at desc limit $2",
    [orgId, Math.min(limit, MAX_RECENT_EVENTS)],
  );
  return result.rows.map((row) => ({
    eventId: row.event_id,
    type: row.type,
    payload: row.payload,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

// subscriptions/listen's own backing query: events after a cursor
// (the caller's own last-seen timestamp, kept in their UserState), of
// only the types they subscribed to. This is deliberately a single
// poll-and-return, not a held-open stream - see NOTES.md for why: no
// client in the real support matrix currently keeps a long-lived
// connection open for this extension, so building one here couldn't
// be tested against anything real. "The client polls" is one of the
// extension's own three sanctioned delivery modes.
export async function listEventsSince(
  client: Client,
  orgId: string,
  afterCreatedAt: string | null,
  types: readonly EventType[],
): Promise<StoredEvent[]> {
  const result = await client.query<{
    event_id: string;
    type: EventType;
    payload: Record<string, unknown>;
    created_at: string;
  }>(
    `select event_id, type, payload, created_at from events
     where org_id = $1
       and ($2::timestamptz is null or created_at > $2)
       and type = any($3)
     order by created_at asc
     limit $4`,
    [orgId, afterCreatedAt, types, MAX_RECENT_EVENTS],
  );
  return result.rows.map((row) => ({
    eventId: row.event_id,
    type: row.type,
    payload: row.payload,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function getMonthlyTotal(client: Client, orgId: string, month: string): Promise<number> {
  const result = await client.query<{ total: string | null }>(
    `select sum(oi.quantity * oi.unit_price) as total
     from orders o
     join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id
     where o.org_id = $1 and to_char(o.order_date, 'YYYY-MM') = $2`,
    [orgId, month],
  );
  return Number(result.rows[0]?.total ?? 0);
}

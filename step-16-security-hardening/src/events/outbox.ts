import type { Client } from "pg";
import type { TenantEnvelope } from "../tenant";
import { checkPayload, type EventName, type EventOccurrence, type EventPayload } from "./definitions";

/**
 * Step 15: the transactional outbox (migration 0016).
 *
 * Every function here takes a `db` that is ALREADY inside a forTenant
 * transaction, so the company is set and row-level security applies. The
 * writers are called in the same transaction as the order they describe:
 * if the order rolls back, so do its events, and if it commits, they commit.
 * Sending happens later, from the queue, and never inside a tool call.
 */

/** An event written to the outbox, to be queued once the transaction commits. */
export type PendingEvent = { eventId: string; name: EventName };

/** What an order-writing tool knows about the order it just saved. */
export type SavedOrder = {
  order_number: string;
  order_date: string;
  customer: string;
  total: number;
  items: ReadonlyArray<unknown>;
};

const cents = (n: number) => Math.round(n * 100) / 100;

async function insertEvent<N extends EventName>(db: Client, envelope: TenantEnvelope, name: N, data: EventPayload[N]): Promise<PendingEvent> {
  // Checked against the schema before it is stored: a malformed payload, or a
  // field that shouldn't be there (an email), never reaches the outbox.
  const payload = checkPayload(name, data);
  const { rows: [row] } = await db.query<{ event_id: string }>(
    `insert into events (org_id, name, data, user_id, request_id) values ($1, $2, $3::jsonb, $4, $5) returning event_id`,
    [envelope.orgId, name, JSON.stringify(payload), envelope.userId, envelope.requestId],
  );
  return { eventId: row!.event_id, name };
}

/**
 * Writes order.created for a new order, and sales.threshold_reached if this
 * order takes its month to the company's monthly target for the first time.
 * Call it right after insertOrder, inside the same forTenant transaction, and
 * only for a NEW order (not one returned as already_submitted).
 */
export async function recordOrderEvents(db: Client, envelope: TenantEnvelope, order: SavedOrder): Promise<PendingEvent[]> {
  const pending: PendingEvent[] = [];
  pending.push(
    await insertEvent(db, envelope, "order.created", {
      order_number: order.order_number,
      order_date: order.order_date,
      // The display name only, capped: never the email, which stays in Neon.
      customer_name: order.customer.slice(0, 100),
      total: cents(order.total),
      item_count: order.items.length,
    }),
  );

  // The monthly target, read in this same transaction. No target, no event.
  const { rows: [settings] } = await db.query<{ target: string | null }>(
    "select monthly_sales_target as target from company_settings where org_id = $1",
    [envelope.orgId],
  );
  const target = settings?.target == null ? null : Number(settings.target);
  if (target === null) return pending;

  // The month's total INCLUDING this order (it is already inserted, uncommitted,
  // and this transaction sees its own writes). The order lock held by
  // insertOrder means no other order of this company is being counted at once.
  const month = order.order_date.slice(0, 7);
  const { rows: [sum] } = await db.query<{ total: number }>(
    `select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as total
     from orders o join order_items i on i.org_id = o.org_id and i.order_number = o.order_number
     where o.org_id = $1 and o.order_date >= ($2 || '-01')::date and o.order_date < ($2 || '-01')::date + interval '1 month'`,
    [envelope.orgId, month],
  );
  const monthTotal = cents(sum!.total);
  if (monthTotal < target) return pending;

  // Reached. Only the first order to get here, per month and target, sends it.
  // insertOrder holds this company's order lock until COMMIT, so no other
  // order can be between this check and the insert below; the primary key on
  // threshold_events is the backstop if that ever changes.
  const { rows: [already] } = await db.query(
    "select 1 from threshold_events where org_id = $1 and month = $2 and threshold = $3",
    [envelope.orgId, month, target],
  );
  if (already) return pending;

  const event = await insertEvent(db, envelope, "sales.threshold_reached", {
    month,
    total: monthTotal,
    threshold: target,
    order_number: order.order_number,
  });
  await db.query(`insert into threshold_events (org_id, month, threshold, event_id) values ($1, $2, $3, $4)`, [
    envelope.orgId,
    month,
    target,
    event.eventId,
  ]);
  pending.push(event);
  return pending;
}

/** One stored event, as the poll, the fallback tool and the consumer read it. */
type Row = { seq: string; event_id: string; name: EventName; data: unknown; occurred_at: Date; user_id: string; published_at: Date | null };

function toOccurrence(row: Row): EventOccurrence {
  return { eventId: row.event_id, name: row.name, timestamp: row.occurred_at.toISOString(), data: row.data as EventPayload[EventName] };
}

/** Reads one event of the transaction's company by its ID (another company's is simply not found). */
export async function loadEvent(db: Client, orgId: string, eventId: string): Promise<(EventOccurrence & { published: boolean; userId: string }) | null> {
  const { rows: [row] } = await db.query<Row>(
    `select seq::text, event_id, name, data, occurred_at, user_id, published_at from events where org_id = $1 and event_id = $2`,
    [orgId, eventId],
  );
  return row ? { ...toOccurrence(row), published: row.published_at !== null, userId: row.user_id } : null;
}

/** Marks an event as handled by the consumer. */
export async function markPublished(db: Client, orgId: string, eventId: string): Promise<void> {
  await db.query("update events set published_at = now() where org_id = $1 and event_id = $2 and published_at is null", [orgId, eventId]);
}

/** The highest seq this company has, as a poll cursor meaning "from now on". */
export async function latestSeq(db: Client, orgId: string): Promise<number> {
  const { rows: [row] } = await db.query<{ seq: string | null }>("select max(seq)::text as seq from events where org_id = $1", [orgId]);
  return row?.seq ? Number(row.seq) : 0;
}

/** Events after a cursor, oldest first, for events/poll. */
export async function readEventsAfter(
  db: Client,
  orgId: string,
  options: { afterSeq: number; names: readonly EventName[]; notBefore?: Date; limit: number },
): Promise<{ events: EventOccurrence[]; lastSeq: number; hasMore: boolean }> {
  const { rows } = await db.query<Row>(
    `select e.seq::text, e.event_id, e.name, e.data, e.occurred_at, e.user_id, e.published_at
     from events e
     where e.org_id = $1 and e.seq > $2 and e.name = any($3::text[])
       and ($4::timestamptz is null or e.occurred_at >= $4)
     order by e.seq
     limit $5`,
    [orgId, options.afterSeq, options.names, options.notBefore ?? null, options.limit + 1],
  );
  const hasMore = rows.length > options.limit;
  const page = rows.slice(0, options.limit);
  const lastSeq = page.length ? Number(page[page.length - 1]!.seq) : options.afterSeq;
  return { events: page.map(toOccurrence), lastSeq, hasMore };
}

/** The most recent events, newest first, for list_recent_events. */
export async function readRecentEvents(db: Client, orgId: string, options: { names: readonly EventName[]; limit: number; beforeSeq?: number }) {
  const { rows } = await db.query<Row>(
    `select e.seq::text, e.event_id, e.name, e.data, e.occurred_at, e.user_id, e.published_at
     from events e
     where e.org_id = $1 and e.name = any($2::text[]) and ($3::bigint is null or e.seq < $3)
     order by e.seq desc
     limit $4`,
    [orgId, options.names, options.beforeSeq ?? null, options.limit + 1],
  );
  const hasMore = rows.length > options.limit;
  const page = rows.slice(0, options.limit);
  return { events: page.map(toOccurrence), oldestSeq: page.length ? Number(page[page.length - 1]!.seq) : null, hasMore };
}

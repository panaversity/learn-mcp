// Step 15 event store. All queries run INSIDE forTenant (RLS + org filter). `events` is the durable log;
// `events_outbox` is the transactional outbox; `event_subscriptions` is the org-scoped webhook registry.
import type { TxQueryable } from "../sales/db.js";
import { redactString } from "../security/redact.js";
import { type EventOccurrence, type EventName, type EventTenantEnvelope, encodeCursor, type EventCursor } from "./events.js";

// ------------------------------------------------------------- event log ----
/** Insert one occurrence into the durable `events` log. IDEMPOTENT: ON CONFLICT (org_id,event_id) DO NOTHING.
 *  Returns { inserted, seq }. `seq` is the (existing or new) per-org cursor for this event. */
export async function insertEventIdempotent(
  db: TxQueryable, orgId: string, occ: EventOccurrence, envelope: EventTenantEnvelope,
): Promise<{ inserted: boolean; seq: number }> {
  const ins = await db.query(
    `INSERT INTO events (event_id, org_id, name, occurred_at, data, envelope)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)
     ON CONFLICT (org_id, event_id) DO NOTHING
     RETURNING seq`,
    [occ.eventId, orgId, occ.name, occ.timestamp, JSON.stringify(occ.data), JSON.stringify(envelope)],
  );
  if (ins.rows.length > 0) return { inserted: true, seq: Number(ins.rows[0].seq) };
  const existing = await db.query(`SELECT seq FROM events WHERE org_id=$1 AND event_id=$2`, [orgId, occ.eventId]);
  return { inserted: false, seq: existing.rows.length > 0 ? Number(existing.rows[0].seq) : 0 };
}

export interface PollParams { name?: EventName; afterSeq: number; maxEvents: number; maxAgeMs?: number; }
export interface PollResult { events: EventOccurrence[]; cursor: string; truncated: boolean; hasMore: boolean; }

const POLL_SQL = `
SELECT event_id, name, occurred_at, data, seq
  FROM events
 WHERE org_id=$1
   AND seq > $2
   AND ($3::text IS NULL OR name = $3::text)`;

/** `events/poll`. `afterSeq` = last persisted cursor; we return events strictly after it, in order, capped. */
export async function pollEvents(db: TxQueryable, orgId: string, p: PollParams): Promise<PollResult> {
  // maxAgeMs floor: do not replay events older than (now - maxAgeMs); truncated if that advances past supplied cursor.
  let ageFloorMs: number | null = null;
  let truncated = false;
  if (typeof p.maxAgeMs === "number" && Number.isFinite(p.maxAgeMs) && p.maxAgeMs >= 0) {
    ageFloorMs = Date.now() - p.maxAgeMs;
    // We can't compare event seq to a time; we detect truncation by checking if any matching event in (afterSeq, ...) is older than floor.
    const older = await db.query(
      `SELECT 1 FROM events WHERE org_id=$1 AND seq > $2 AND ($3::text IS NULL OR name=$3::text) AND occurred_at < to_timestamp($4::double precision/1000.0) LIMIT 1`,
      [orgId, p.afterSeq, p.name ?? null, ageFloorMs],
    );
    if (older.rows.length > 0) truncated = true;
  }
  const res = await db.query(
    `${POLL_SQL}
     AND ($4::bigint IS NULL OR occurred_at >= to_timestamp($4::double precision/1000.0))
     ORDER BY seq ASC
     LIMIT $5`,
    [orgId, p.afterSeq, p.name ?? null, ageFloorMs, p.maxEvents + 1],
  );
  const rows = res.rows as Array<{ event_id: string; name: EventName; occurred_at: string; data: unknown; seq: string | number }>;
  const hasMore = rows.length > p.maxEvents;
  const page = hasMore ? rows.slice(0, p.maxEvents) : rows;
  // Determine cursor advancement. We always return a fresh safe cursor.
  const currentMax = await db.query(`SELECT COALESCE(MAX(seq),0)::bigint AS m FROM events WHERE org_id=$1 AND ($2::text IS NULL OR name=$2::text)`, [orgId, p.name ?? null]);
  const maxSeq = Number(currentMax.rows[0]?.m ?? 0);
  let lastSeq: number;
  if (page.length > 0) lastSeq = Number(page[page.length - 1].seq);
  else lastSeq = hasMore ? p.afterSeq : Math.max(p.afterSeq, maxSeq);
  const events: EventOccurrence[] = page.map((r) => ({
    eventId: r.event_id, name: r.name, timestamp: normalizeTs(r.occurred_at),
    data: (typeof r.data === "string" ? JSON.parse(r.data) : r.data) as EventOccurrence["data"],
    cursor: encodeCursor({ seq: Number(r.seq) }),
  }));
  return { events, cursor: encodeCursor({ seq: lastSeq }), truncated, hasMore };
}

/** Current safe watermark for a subscription (no events replayed on `cursor:null` start-from-now). */
export async function currentCursor(db: TxQueryable, orgId: string, name?: EventName): Promise<string> {
  const res = await db.query(`SELECT COALESCE(MAX(seq),0)::bigint AS m FROM events WHERE org_id=$1 AND ($2::text IS NULL OR name=$2::text)`, [orgId, name ?? null]);
  return encodeCursor({ seq: Number(res.rows[0]?.m ?? 0) });
}

/** `list_recent_events` fallback + webhook `truncated` source. Newest first. */
export async function listRecentEvents(db: TxQueryable, orgId: string, opts: { name?: EventName; limit: number }): Promise<EventOccurrence[]> {
  const res = await db.query(
    `SELECT event_id, name, occurred_at, data, seq FROM events
      WHERE org_id=$1 AND ($2::text IS NULL OR name=$2::text)
      ORDER BY seq DESC LIMIT $3`,
    [orgId, opts.name ?? null, opts.limit],
  );
  return (res.rows as Array<{ event_id: string; name: EventName; occurred_at: string; data: unknown; seq: string | number }>).map((r) => ({
    eventId: r.event_id, name: r.name, timestamp: normalizeTs(r.occurred_at),
    data: (typeof r.data === "string" ? JSON.parse(r.data) : r.data) as EventOccurrence["data"],
    cursor: encodeCursor({ seq: Number(r.seq) }),
  }));
}

function normalizeTs(v: string): string { const d = new Date(v); return Number.isNaN(d.getTime()) ? v : d.toISOString(); }

// --------------------------------------------------------- transactional outbox ----
/** Write an event to the outbox INSIDE the caller's transaction. If the transaction rolls back, no event. */
export async function enqueueOutbox(db: TxQueryable, orgId: string, occ: EventOccurrence, envelope: EventTenantEnvelope): Promise<void> {
  await db.query(
    `INSERT INTO events_outbox (event_id, org_id, name, occurred_at, data, envelope)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)
     ON CONFLICT (org_id, event_id) DO NOTHING`,
    [occ.eventId, orgId, occ.name, occ.timestamp, JSON.stringify(occ.data), JSON.stringify(envelope)],
  );
}

export interface OutboxRow { event_id: string; org_id: string; name: EventName; occurred_at: string; data: unknown; envelope: EventTenantEnvelope; seq: number; }

/** Unpublished outbox rows for one org, oldest first. Caller publishes then marks published. */
export async function readUnpublished(db: TxQueryable, orgId: string, limit: number): Promise<OutboxRow[]> {
  const res = await db.query(
    `SELECT event_id, org_id, name, occurred_at, data, envelope, seq FROM events_outbox
      WHERE org_id=$1 AND published_at IS NULL ORDER BY seq ASC LIMIT $2`, [orgId, limit]);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    event_id: String(r.event_id), org_id: String(r.org_id), name: r.name as EventName, occurred_at: normalizeTs(String(r.occurred_at)),
    data: typeof r.data === "string" ? JSON.parse(r.data) : r.data,
    envelope: (typeof r.envelope === "string" ? JSON.parse(r.envelope) : r.envelope) as EventTenantEnvelope,
    seq: Number(r.seq),
  }));
}

export async function markPublished(db: TxQueryable, orgId: string, eventId: string): Promise<void> {
  await db.query(`UPDATE events_outbox SET published_at=now() WHERE org_id=$1 AND event_id=$2`, [orgId, eventId]);
}
export async function markPublishFailed(db: TxQueryable, orgId: string, eventId: string, err: string): Promise<void> {
  await db.query(`UPDATE events_outbox SET attempts=attempts+1, last_error=$3 WHERE org_id=$1 AND event_id=$2`, [orgId, eventId, redactString(err).slice(0, 500)]);
}

// ----------------------------------------------------- webhook subscriptions ----
export interface EventSubscriptionRow {
  id: string; org_id: string; user_id: string; name: EventName; arguments: Record<string, unknown>;
  callback_url: string; secret: string; cursor: string | null; active: boolean; refresh_before: string | null;
}

export async function upsertSubscription(db: TxQueryable, s: Omit<EventSubscriptionRow, "active"> & { active?: boolean }): Promise<void> {
  await db.query(
    `INSERT INTO event_subscriptions (id, org_id, user_id, name, arguments, callback_url, secret, cursor, active, refresh_before, updated_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,COALESCE($9,true),$10,now())
     ON CONFLICT (org_id, id) DO UPDATE SET
       arguments=EXCLUDED.arguments, callback_url=EXCLUDED.callback_url, secret=EXCLUDED.secret,
       cursor=EXCLUDED.cursor, active=COALESCE(EXCLUDED.active,true), refresh_before=EXCLUDED.refresh_before, updated_at=now()`,
    [s.id, s.org_id, s.user_id, s.name, JSON.stringify(s.arguments ?? {}), s.callback_url, s.secret, s.cursor ?? null, s.active ?? true, s.refresh_before ?? null],
  );
}

/** Active subscriptions for fan-out, same company only, not expired. */
export async function activeSubscriptionsFor(db: TxQueryable, orgId: string, name: EventName): Promise<EventSubscriptionRow[]> {
  const res = await db.query(
    `SELECT id, org_id, user_id, name, arguments, callback_url, secret, cursor, active, refresh_before
       FROM event_subscriptions
      WHERE org_id=$1 AND name=$2 AND active AND (refresh_before IS NULL OR refresh_before > now())`,
    [orgId, name],
  );
  return (res.rows as Array<Record<string, unknown>>).map(rowToSub);
}

export async function getSubscription(db: TxQueryable, orgId: string, id: string): Promise<EventSubscriptionRow | null> {
  const res = await db.query(`SELECT id, org_id, user_id, name, arguments, callback_url, secret, cursor, active, refresh_before FROM event_subscriptions WHERE org_id=$1 AND id=$2`, [orgId, id]);
  return res.rows.length > 0 ? rowToSub(res.rows[0]) : null;
}

/** Unsubscribe resolves by key (principal,url,name,arguments); derived id not accepted as input by callers. */
export async function deleteSubscriptionByKey(db: TxQueryable, orgId: string, id: string, userId: string): Promise<boolean> {
  const res = await db.query(`DELETE FROM event_subscriptions WHERE org_id=$1 AND id=$2 AND user_id=$3 RETURNING id`, [orgId, id, userId]);
  return res.rows.length > 0;
}

export async function setSubscriptionActive(db: TxQueryable, orgId: string, id: string, active: boolean): Promise<void> {
  await db.query(`UPDATE event_subscriptions SET active=$3, updated_at=now() WHERE org_id=$1 AND id=$2`, [orgId, id, active]);
}

function rowToSub(r: Record<string, unknown>): EventSubscriptionRow {
  return {
    id: String(r.id), org_id: String(r.org_id), user_id: String(r.user_id), name: r.name as EventName,
    arguments: (typeof r.arguments === "string" ? JSON.parse(r.arguments) : r.arguments) as Record<string, unknown> ?? {},
    callback_url: String(r.callback_url), secret: String(r.secret), cursor: r.cursor == null ? null : String(r.cursor),
    active: r.active === true, refresh_before: r.refresh_before == null ? null : normalizeTs(String(r.refresh_before)),
  };
}

export type { EventCursor };

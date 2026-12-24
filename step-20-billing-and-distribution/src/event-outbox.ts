import type { Client } from "pg";
import { forTenant } from "./postgres";
import {
  orderCreatedOccurrence,
  salesThresholdReachedOccurrence,
  type EventName,
  type EventQueueMessage,
  type OrderCreatedSource
} from "./events";
import { queueNames } from "./queue-names";
import { makeTenantEnvelope, type TenantEnvelope, type ToolTenantContext } from "./tenant";
import { withSpan } from "./telemetry";

/**
 * The transactional outbox. Business code writes an event row in the same
 * transaction as the change it describes, then a Queue publishes it.
 *
 * Why this shape:
 * - inside the transaction: a rolled-back order leaves no event, and a
 *   committed order cannot lose one to a crash before the send;
 * - through the queue: the tool call returns without waiting for any client;
 * - `sent_at`: a failed send leaves the row for the next sweep instead of
 *   dropping it, and a send that succeeded twice is harmless because the
 *   event ID is stable.
 */

/** The columns a queued message needs to rebuild its tenant envelope. */
type UnsentRow = { event_id: string; user_id: string; request_id: string };

/** Insert one event; false when this event ID was already written. */
export async function insertOutboxEvent(
  client: Client,
  envelope: TenantEnvelope,
  event: { eventId: string; name: EventName; payload: Record<string, unknown> }
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO public.event_outbox (org_id, event_id, name, payload, user_id, request_id)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (org_id, event_id) DO NOTHING`,
    [envelope.orgId, event.eventId, event.name, JSON.stringify(event.payload), envelope.userId, envelope.requestId]
  );
  return (result.rowCount ?? 0) > 0;
}

type CompanyEventSettings = { currency: string; threshold: number };

async function readEventSettings(client: Client, orgId: string): Promise<CompanyEventSettings> {
  const result = await client.query<CompanyEventSettings>(
    `SELECT trim(currency) AS currency, event_sales_threshold::float8 AS threshold
     FROM public.company_settings WHERE org_id = $1`,
    [orgId]
  );
  return result.rows[0] ?? { currency: "USD", threshold: 10000 };
}

/**
 * Record the events one saved order causes, inside the order's transaction:
 * `order.created` always, and `sales.threshold_reached` when the order's month
 * first reaches the configured target.
 *
 * Returns the event IDs written (or already present), so the caller can
 * publish them after the commit.
 */
export async function recordOrderEvents(
  client: Client,
  envelope: TenantEnvelope,
  order: OrderCreatedSource
): Promise<string[]> {
  const { currency, threshold } = await readEventSettings(client, envelope.orgId);
  const eventIds: string[] = [];

  const created = orderCreatedOccurrence(order, { currency });
  if (await insertOutboxEvent(client, envelope, {
    eventId: created.eventId,
    name: created.name,
    payload: created.data
  })) eventIds.push(created.eventId);

  const month = order.orderedAt.slice(0, 7);
  const monthTotal = await client.query<{ total: number }>(
    `SELECT COALESCE(sum(i.quantity * i.unit_price), 0)::float8 AS total
     FROM public.orders o
     JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.ordered_at >= $2::date
       AND o.ordered_at < ($2::date + interval '1 month')`,
    [envelope.orgId, `${month}-01`]
  );
  const total = Number(monthTotal.rows[0]?.total ?? 0);
  if (total >= threshold) {
    const reached = salesThresholdReachedOccurrence({
      orgId: envelope.orgId,
      month,
      total,
      threshold,
      currency
    });
    if (await insertOutboxEvent(client, envelope, {
      eventId: reached.eventId,
      name: reached.name,
      payload: reached.data
    })) eventIds.push(reached.eventId);
  }

  return eventIds;
}

export type DispatchResult = { queued: number; failed: number };

/**
 * Publish unsent outbox rows for one company through the queue, then mark the
 * ones the queue accepted. Called right after a commit (with the new IDs) and
 * on every later event tool call (sweeping whatever a failed send left).
 */
export async function dispatchOutboxEvents(options: {
  tenant: Pick<ToolTenantContext, "orgId" | "userId">;
  databaseUrl: string | undefined;
  queue: Queue<EventQueueMessage> | undefined;
  deployEnv: string;
}): Promise<DispatchResult> {
  const { tenant, databaseUrl, queue, deployEnv } = options;
  if (!databaseUrl || !queue) return { queued: 0, failed: 0 };
  const eventsQueueName = queueNames(deployEnv).events;

  const rows = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query<UnsentRow>(
      `SELECT event_id, user_id, request_id
       FROM public.event_outbox
       WHERE org_id = $1 AND sent_at IS NULL
       ORDER BY created_at
       LIMIT 20`,
      [tenant.orgId]
    );
    return result.rows;
  });

  let queued = 0;
  let failed = 0;
  for (const row of rows) {
    const message: EventQueueMessage = {
      v: 1,
      tenant: makeTenantEnvelope({ orgId: tenant.orgId, userId: row.user_id }, row.request_id),
      eventId: row.event_id
    };
    try {
      await withSpan(
        "queue.send",
        { "messaging.system": "cloudflare_queues", "messaging.operation": "send", "messaging.destination.name": eventsQueueName },
        () => queue.send(message)
      );
      queued++;
      await forTenant(tenant, databaseUrl, (client) =>
        client.query(
          `UPDATE public.event_outbox
           SET sent_at = now(), attempts = attempts + 1
           WHERE org_id = $1 AND event_id = $2 AND sent_at IS NULL`,
          [tenant.orgId, row.event_id]
        )
      );
    } catch (error) {
      failed++;
      // Leave sent_at NULL so the next sweep tries again; record the attempt.
      await forTenant(tenant, databaseUrl, (client) =>
        client.query(
          `UPDATE public.event_outbox SET attempts = attempts + 1
           WHERE org_id = $1 AND event_id = $2 AND sent_at IS NULL`,
          [tenant.orgId, row.event_id]
        )
      ).catch(() => undefined);
      console.error("Event queue send failed; the outbox row stays for the next sweep", {
        orgId: tenant.orgId,
        eventId: row.event_id,
        error: error instanceof Error ? error.name : "UnknownError"
      });
    }
  }
  return { queued, failed };
}

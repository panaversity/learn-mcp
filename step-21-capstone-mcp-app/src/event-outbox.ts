import type { Client } from "pg";
import { forTenant } from "./postgres";
import { userStateFor, type UserEvent } from "./user-state";
import type { ToolTenantContext } from "./tenant";

export type StockroomEventName = "stock.low" | "po.approved" | "delivery.received";

export interface OutboxInsertInput {
  orgId: string;
  eventId: string;
  name: StockroomEventName;
  payload: Record<string, unknown>;
  userId?: string;
  requestId?: string;
}

export async function insertOutboxEvent(client: Client, input: OutboxInsertInput): Promise<void> {
  await client.query(
    `INSERT INTO public.event_outbox (org_id, event_id, name, payload, user_id, request_id)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (org_id, event_id) DO NOTHING`,
    [
      input.orgId,
      input.eventId,
      input.name,
      JSON.stringify(input.payload),
      input.userId ?? "system",
      input.requestId ?? input.eventId,
    ],
  );
}

export type EventQueueMessage = { orgId: string; userId: string; requestId: string; event: UserEvent };

export async function dispatchOutboxEvents(tenant: ToolTenantContext, databaseUrl: string, queue: Queue<EventQueueMessage>): Promise<void> {
  const rows = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query<{ event_id: string; name: string; payload: Record<string, unknown>; created_at: string; user_id: string; request_id: string }>(
      "SELECT event_id,name,payload,created_at::text,user_id,request_id FROM public.event_outbox WHERE org_id=$1 AND sent_at IS NULL ORDER BY created_at LIMIT 20",
      [tenant.orgId]
    );
    return result.rows;
  });
  for (const row of rows) {
    const event = { eventId: row.event_id, name: row.name, payload: row.payload, createdAt: row.created_at };
    await queue.send({ orgId: tenant.orgId, userId: row.user_id, requestId: row.request_id, event });
    await forTenant(tenant, databaseUrl, async (client) => {
      await client.query("UPDATE public.event_outbox SET sent_at=now(),attempts=attempts+1 WHERE org_id=$1 AND event_id=$2 AND sent_at IS NULL", [tenant.orgId, row.event_id]);
    });
  }
}

export async function handleEventQueue(batch: MessageBatch<EventQueueMessage>, userState: DurableObjectNamespace): Promise<void> {
  for (const message of batch.messages) {
    const item = message.body;
    try {
      const stub = userStateFor({ orgId: item.orgId, userId: item.userId }, userState);
      await stub.pushEvent(item.event);
      message.ack();
    } catch {
      message.retry();
    }
  }
}

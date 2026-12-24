import {
  eventOccurrenceSchema,
  eventQueueMessageSchema,
  toEventPayload,
  type EventOccurrence
} from "./events";
import { queueNames } from "./queue-names";
import { deliverWebhook } from "./event-webhook";
import { safePostgresErrorSummary, forTenant } from "./postgres";
import { resolveTenantDatabase } from "./tenant-db";
import { userStateFor } from "./user-state";

/**
 * The events queue consumer. One message names one committed outbox row; the
 * consumer loads that row under row-level security, then hands the occurrence
 * to each company member's Durable Object.
 *
 * Delivery is at least once (Queues retry, and a webhook may be POSTed twice
 * after a crash), so every receiver deduplicates: the user object by event ID,
 * and a webhook receiver by the webhook-id / eventId in the delivery.
 */

type OutboxRow = {
  event_id: string;
  name: string;
  payload: Record<string, unknown>;
  created_at: Date | string;
};

async function handleEventMessage(message: Message, env: Env): Promise<void> {
  const parsed = eventQueueMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    // Nothing in a malformed message can be trusted or retried into success.
    console.error("Discarding a malformed event message", {
      messageId: message.id,
      paths: parsed.error.issues.map((issue) => issue.path.join("."))
    });
    message.ack();
    return;
  }
  const { tenant, eventId } = parsed.data;

  const database = await resolveTenantDatabase(env, { orgId: tenant.orgId });
  if (!database) {
    console.error("No database configured for the event's company", { orgId: tenant.orgId, eventId });
    message.ack();
    return;
  }

  let row: OutboxRow | undefined;
  try {
    row = await forTenant({ orgId: tenant.orgId }, database.connectionString, async (client) => {
      const result = await client.query<OutboxRow>(
        `SELECT event_id, name, payload, created_at
         FROM public.event_outbox
         WHERE org_id = $1 AND event_id = $2`,
        [tenant.orgId, eventId]
      );
      return result.rows[0];
    });
  } catch (error) {
    console.error("Could not read the outbox row; retrying", { eventId, error: safePostgresErrorSummary(error) });
    message.retry();
    return;
  }

  // Gone (already cleaned up) or the wrong company: acknowledge without sending.
  if (!row) {
    message.ack();
    return;
  }

  const occurrence = eventOccurrenceSchema.safeParse({
    eventId: row.event_id,
    name: row.name,
    timestamp: new Date(row.created_at).toISOString(),
    data: row.payload
  });
  if (!occurrence.success) {
    console.error("Outbox row does not match the event catalog; discarding", { eventId: row.event_id });
    message.ack();
    return;
  }

  const delivered = await deliverEventToCompany(env, tenant.orgId, occurrence.data);
  if (delivered.failures > 0) message.retry();
  else message.ack();
}

export type CompanyDelivery = {
  members: number;
  pollStored: number;
  webhooksDelivered: number;
  failures: number;
};

/**
 * Deliver one occurrence to every member of one company, and no one else.
 *
 * The scope is the company on the occurrence, and the member list is read now,
 * at delivery time, not from the tool call that caused the event: a user
 * removed since then is simply not in it. Each member's Durable Object is
 * named with the verified company and user IDs, so the same user ID in two
 * companies reaches two different objects.
 */
export async function deliverEventToCompany(
  env: Env,
  orgId: string,
  occurrence: EventOccurrence
): Promise<CompanyDelivery> {
  const members = await env.AUTH_DB
    .prepare("SELECT userId FROM member WHERE organizationId = ?")
    .bind(orgId)
    .all<{ userId: string }>();

  // Durable Object RPC is typed for flat payloads; the catalog guarantees it.
  const incoming = { ...occurrence, data: toEventPayload(occurrence.data) };

  let pollStored = 0;
  let webhooksDelivered = 0;
  let failures = 0;
  for (const member of members.results ?? []) {
    try {
      const stub = userStateFor({ orgId, userId: member.userId }, env.USER_STATE);
      const delivery = await stub.deliverEvent(incoming);
      pollStored += delivery.pollStored;
      for (const target of delivery.webhooks) {
        const posted = await deliverWebhook(target, occurrence);
        if (posted.ok) {
          await stub.markWebhookDelivered(target.subscriptionKey, occurrence.eventId);
          webhooksDelivered++;
        } else {
          failures++;
          // Never log the URL or secret; the status is enough to diagnose.
          console.error("Webhook delivery failed", {
            orgId,
            subscriptionId: target.subscriptionId,
            status: posted.status,
            error: posted.error
          });
        }
      }
    } catch (error) {
      failures++;
      console.error("Event fan-out failed for one member", {
        orgId,
        eventId: occurrence.eventId,
        error: error instanceof Error ? error.name : "UnknownError"
      });
    }
  }
  return { members: members.results?.length ?? 0, pollStored, webhooksDelivered, failures };
}

/**
 * Queue entry point for the events queue and its dead-letter queue.
 *
 * No person is behind a queue message, so the consumer runs under the
 * Worker's service identity, with no user token. Its least scope is the
 * company in the validated envelope: it re-reads the outbox row under RLS and
 * fans out only to that company's current members. It writes no business
 * rows; a dead-lettered message is only logged and acknowledged.
 */
export async function handleEventQueue(batch: MessageBatch, env: Env): Promise<void> {
  if (batch.queue === queueNames(env.DEPLOY_ENV).eventsDlq) {
    for (const message of batch.messages) {
      console.error("Event delivery gave up after its retries", {
        messageId: message.id,
        attempts: message.attempts
      });
      message.ack();
    }
    return;
  }
  for (const message of batch.messages) await handleEventMessage(message, env);
}

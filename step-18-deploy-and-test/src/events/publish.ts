import { withSpan } from "../observability/spans";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { isTenantEnvelope, tenantObjectName, type TenantContext, type TenantEnvelope } from "../tenant";
import type { CompanyEvents } from "./company-events";
import { EVENT_NAMES } from "./definitions";
import type { PendingEvent } from "./outbox";
import { errorCode } from "../security/redact";

/**
 * Step 15: putting committed events on the events queue.
 *
 * A message is only a pointer: the event's ID, its name and the tenant
 * envelope. The event itself stays in the outbox (Neon), so the consumer
 * always reads the committed truth, and a queue message never carries data.
 */
export const EVENTS_QUEUE = "learn-mcp-step-18-events";
// Step 18: staging's events queue is learn-mcp-step-18-staging-events, so the
// Worker's queue() handler matches the ending, which both environments share.
export const isEventsQueue = (queue: string): boolean => queue.endsWith("-events");

export const eventMessageSchema = z.object({
  v: z.literal(1),
  eventId: z.uuid(),
  name: z.enum(EVENT_NAMES as [string, ...string[]]),
  tenant: z.custom<TenantEnvelope>(isTenantEnvelope, "a tenant envelope"),
});
export type EventMessage = z.infer<typeof eventMessageSchema>;

/**
 * Queues events AFTER their transaction committed. If this fails (the queue is
 * briefly unavailable), nothing is lost: the events are in the outbox with
 * published_at null, and the sweep queues them within a few minutes. So a
 * failure here is logged, never thrown: the order was saved, and the tool
 * must say so.
 */
export async function publishEvents(envelope: TenantEnvelope, pending: readonly PendingEvent[], queue: Queue = env.EVENTS): Promise<void> {
  if (pending.length === 0) return;
  try {
    await withSpan("queue.send events", { "messaging.destination.name": EVENTS_QUEUE, "messaging.batch.message_count": pending.length, "stockroom.org_id": envelope.orgId }, () =>
      queue.sendBatch(pending.map((p) => ({ body: { v: 1, eventId: p.eventId, name: p.name, tenant: envelope } satisfies EventMessage }))),
    );
  } catch (error) {
    console.error(JSON.stringify({ event: "events_enqueue_failed", org_id: envelope.orgId, user_id: envelope.userId, request_id: envelope.requestId, count: pending.length, code: errorCode(error) }));
  }
}

/** The company's CompanyEvents object. The name comes only from the verified company ID. */
export function companyEventsFor(tenant: Pick<TenantContext, "orgId" | "userId">, namespace: DurableObjectNamespace<CompanyEvents> = env.COMPANY_EVENTS): DurableObjectStub<CompanyEvents> {
  return namespace.getByName(tenantObjectName(tenant, "company"));
}

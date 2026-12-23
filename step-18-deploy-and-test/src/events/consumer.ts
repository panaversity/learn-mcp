import { withSpan } from "../observability/spans";
import { databaseUrlFor, placementOf } from "../db/router";
import { forTenant } from "../db/tenant";
import { resolveTenant } from "../tenant";
import { EVENTS_SWEEP } from "../security/service-identities";
import { withNextActions } from "./actions";
import { loadEvent, markPublished } from "./outbox";
import { companyEventsFor, eventMessageSchema, EVENTS_QUEUE, type EventMessage } from "./publish";
import { defaultDeps, sendWebhook, type WebhookDeps } from "./webhook";
import { errorCode } from "../security/redact";

/**
 * Step 15: the events queue's CONSUMER, which delivers each committed event to
 * the company's webhook subscribers. (Pollers need nothing from here: they read
 * the outbox themselves.)
 *
 * For each message (one event):
 *   1. Read the event from the outbox, in its company's transaction. Not found
 *      (another company's ID, or a bad message): drop. Already published: a
 *      repeat of a finished message, so just acknowledge it.
 *   2. Ask the company's CompanyEvents object for the event's subscribers. They
 *      are this company's only: the object is named from the envelope's
 *      company, and the outbox read above proved the event is that company's.
 *   3. For each subscriber, AUTHORITY AT RUN TIME: re-check, right now in the
 *      auth database, that the subscriber is still an admin of the company
 *      (step 16: only admins may subscribe). If not, their subscriptions end
 *      and nothing is sent to them.
 *   4. Skip a subscriber that already got this event (the duplicate check),
 *      then send it, signed, with webhook-id = msg_<eventId> on every try.
 *   5. If any send failed in a way that may pass later, retry the whole message
 *      later: subscribers already served are skipped by step 4. Otherwise mark
 *      the event published.
 *
 * A slow or broken receiver costs at most one 5-second timeout here, in the
 * background, never in a tool call. After 5 failures in a row its
 * subscription is suspended, so it can't hold events back for ever.
 */
export async function handleEventBatch(batch: MessageBatch<unknown>, env: Env, deps: WebhookDeps = defaultDeps): Promise<void> {
  for (const message of batch.messages) {
    try {
      const outcome = await deliverEvent(message.body, env, deps);
      if (outcome === "retry") {
        const delaySeconds = Math.min(30 * 2 ** (message.attempts - 1), 600);
        message.retry({ delaySeconds });
      } else {
        message.ack();
      }
    } catch (error) {
      // Neon or the auth database unreachable: may pass next time.
      console.error(JSON.stringify({ event: "event_message_retry", queue: EVENTS_QUEUE, message_id: message.id, attempts: message.attempts, code: errorCode(error) }));
      message.retry({ delaySeconds: 30 });
    }
  }
}

/** What happened to one message: done (ack), retry later, or dropped as unusable (ack). */
export type DeliveryOutcome = "done" | "retry" | "dropped";

export async function deliverEvent(body: unknown, env: Env, deps: WebhookDeps = defaultDeps): Promise<DeliveryOutcome> {
  const parsed = eventMessageSchema.safeParse(body);
  if (!parsed.success) {
    console.warn(JSON.stringify({ event: "event_message_dropped", reason: "malformed message" }));
    return "dropped";
  }
  const m: EventMessage = parsed.data;
  const { orgId, requestId } = m.tenant;
  const ids = { org_id: orgId, request_id: requestId, event_id: m.eventId };

  // 1. The event, from its own company's database (the tenant router decides which).
  const databaseUrl = databaseUrlFor(env, await placementOf(env, orgId));
  const db = { tenant: { orgId }, databaseUrl };
  const event = await forTenant(db, (client) => loadEvent(client, orgId, m.eventId), { readOnly: true });
  if (!event || event.name !== m.name) {
    console.warn(JSON.stringify({ event: "event_message_dropped", reason: "event not found in this company", ...ids }));
    return "dropped";
  }
  if (event.published) return "done";

  // 2. This company's subscribers for this event.
  const hub = companyEventsFor({ orgId, userId: m.tenant.userId }, env.COMPANY_EVENTS);
  const subscribers = await hub.subscribersFor(event.name);

  let retry = false;
  const stillAllowed = new Map<string, boolean>();
  for (const sub of subscribers) {
    // 3. Authority at run time: is the subscriber still an admin of this
    // company? (Step 16: only admins may send events to a webhook, so a
    // demotion ends their subscriptions just as a removal does.)
    if (!stillAllowed.has(sub.userId)) {
      const tenant = await resolveTenant(env.DB, { orgId, userId: sub.userId }, requestId, (id) => placementOf(env, id));
      const allowed = tenant !== null && tenant.role === "admin";
      stillAllowed.set(sub.userId, allowed);
      if (!allowed) {
        const removed = await hub.removeUser(sub.userId);
        const reason = tenant === null ? "no longer a member" : "no longer an admin";
        console.warn(JSON.stringify({ event: "event_subscriptions_ended", reason, user_id: sub.userId, removed, ...ids }));
      }
    }
    if (!stillAllowed.get(sub.userId)) continue;

    // 4. Already delivered? Then this is a repeat: skip it.
    if (await hub.wasDelivered(sub.id, event.eventId)) continue;
    const sent = await sendWebhook(
      { url: sub.url, secret: sub.secret, subscriptionId: sub.id },
      `msg_${event.eventId}`,
      // The same shape a poller gets, with the suggested next calls in _meta.
      { ...withNextActions({ eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data }), cursor: null },
      deps,
    );
    if (sent.ok) {
      await hub.recordDelivered(sub.id, event.eventId);
      console.log(JSON.stringify({ event: "event_delivered", subscription_id: sub.id, user_id: sub.userId, ...ids }));
    } else if (sent.gone) {
      await hub.endSubscription(sub.id);
      console.log(JSON.stringify({ event: "event_subscription_gone", subscription_id: sub.id, user_id: sub.userId, ...ids }));
    } else {
      const { suspended } = await hub.recordFailure(sub.id, sent.reason);
      console.warn(JSON.stringify({ event: "event_delivery_failed", subscription_id: sub.id, user_id: sub.userId, reason: sent.reason, retryable: sent.retryable, suspended, ...ids }));
      if (sent.retryable && !suspended) retry = true;
    }
  }

  // 5. Everyone served (or given up on): the event is published.
  if (retry) return "retry";
  await forTenant(db, (client) => markPublished(client, orgId, event.eventId));
  return "done";
}

/**
 * The sweep, run by the Worker's cron (wrangler.jsonc "triggers"). It re-queues
 * events still unpublished a few minutes after they happened: the queue send
 * after COMMIT failed, or the consumer gave up after its retries.
 *
 * It runs with no user behind it (a service identity, book lesson 20.14), but
 * gets no special database rights: the connector role can't bypass row-level
 * security, and no SECURITY DEFINER function opens a side door (the tenant
 * matrix test forbids one). Instead it lists the companies from the auth
 * database and looks in each one's own transaction, exactly as a tool would,
 * in whichever database the tenant router says that company lives.
 */
export async function sweepUnpublishedEvents(env: Env): Promise<number> {
  const { results: companies } = await env.DB.prepare(`select "id" from "organization"`).all<{ id: string }>();
  let queued = 0;
  for (const { id: orgId } of companies) {
    try {
      const databaseUrl = databaseUrlFor(env, await placementOf(env, orgId));
      const rows = await forTenant(
        { tenant: { orgId }, databaseUrl },
        async (client) =>
          (await client.query<{ event_id: string; name: string; user_id: string; request_id: string }>(
            `select event_id, name, user_id, request_id from events
             where org_id = $1 and published_at is null
               and occurred_at < now() - interval '2 minutes'
               and occurred_at > now() - interval '1 day'
             order by seq limit 100`,
            [orgId],
          )).rows,
        { readOnly: true },
      );
      if (rows.length === 0) continue;
      await withSpan("queue.send events (sweep)", { "messaging.destination.name": EVENTS_QUEUE, "messaging.batch.message_count": rows.length, "stockroom.org_id": orgId }, () =>
        env.EVENTS.sendBatch(
          rows.map((r) => ({ body: { v: 1, eventId: r.event_id, name: r.name, tenant: { orgId, userId: r.user_id, requestId: r.request_id } } satisfies EventMessage })),
        ),
      );
      queued += rows.length;
    } catch (error) {
      // One company's database being down must not stop the others' sweep.
      console.error(JSON.stringify({ event: "events_sweep_failed", org_id: orgId, code: errorCode(error), by: EVENTS_SWEEP.id }));
    }
  }
  if (queued > 0) console.log(JSON.stringify({ event: "events_swept", queued, by: EVENTS_SWEEP.id }));
  return queued;
}

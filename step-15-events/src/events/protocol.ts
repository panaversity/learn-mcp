import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type ConnectionFactory } from "../sales/db.js";
import { getCurrentMember, type TenantContext } from "../tenant/tenant.js";
import type { UserState } from "../user-state.js";
import {
  EVENTS_EXTENSION_ID, EVENTS_ERROR, EventsError, eventTypeDescriptors, isEventName,
  validateSubscriptionArguments, decodeCursor, encodeCursor, MAX_EVENTS_DEFAULT, NEXT_POLL_MS,
} from "./events.js";
import { currentCursor, deleteSubscriptionByKey, pollEvents, upsertSubscription } from "./store.js";
import { deriveSubscriptionId, requireValidWebhookUrl, validateWebhookSecret, verifyWebhookEndpoint, deliverWithRetry, deliverWebhook } from "./webhook.js";
import type { EventSubscription } from "./subscriptions.js";
import type { EventSubscriptionRow } from "./store.js";
import { tenantEnvelope } from "../tenant/tenant.js";

const EventListParams = z.object({ cursor: z.string().optional() }).strict();
const EventPollParams = z.object({
  name: z.string().min(1), arguments: z.record(z.string(), z.unknown()).optional().default({}),
  cursor: z.string().nullable().optional(), maxAgeMs: z.number().int().nonnegative().optional(),
  maxEvents: z.number().int().min(1).max(100).optional(),
}).strict();
const WebhookSubscribeParams = z.object({
  name: z.string().min(1), arguments: z.record(z.string(), z.unknown()).optional().default({}),
  delivery: z.object({ mode: z.literal("webhook"), url: z.string(), secret: z.string() }).strict(),
  cursor: z.string().nullable().optional(), maxAgeMs: z.number().int().nonnegative().optional(),
  ttlMs: z.number().int().positive().nullable().optional(),
}).strict();
const WebhookUnsubscribeParams = z.object({
  name: z.string().min(1), arguments: z.record(z.string(), z.unknown()).optional().default({}),
  delivery: z.object({ url: z.string() }).strict(),
}).strict();

export interface EventProtocolDeps {
  authDb: D1Database;
  tenant: TenantContext;
  connect: ConnectionFactory;
  state: Pick<UserState, "listEventSubscriptions" | "addEventSubscription" | "removeEventSubscription">;
  verifyEndpoint?: typeof verifyWebhookEndpoint;
}

function protocolError(error: unknown): never {
  if (error instanceof EventsError) throw new ProtocolError(error.code, error.message, error.data);
  throw error;
}

/** Installs the Events extension on the SDK Protocol using its documented custom-method API. */
export function registerEventsProtocol(server: McpServer, deps: EventProtocolDeps): void {
  const protocol = server.server;
  protocol.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} } });
  for (const method of ["events/list", "events/poll", "events/subscribe", "events/unsubscribe"]) {
    protocol.assertCanSetRequestHandler(method);
  }

  const authorize = async () => {
    try { await getCurrentMember(deps.authDb, deps.tenant); } catch { throw new ProtocolError(EVENTS_ERROR.Forbidden, "The authenticated user is no longer a member of this company."); }
  };

  protocol.setRequestHandler("events/list", { params: EventListParams }, async () => {
    await authorize();
    // Event types are static, so one response contains the complete list and needs no nextCursor.
    return { resultType: "complete", events: eventTypeDescriptors() };
  });

  protocol.setRequestHandler("events/poll", { params: EventPollParams }, async (params) => {
    try {
      await authorize();
      if (!isEventName(params.name)) throw new EventsError(EVENTS_ERROR.NotFound, "Unknown event name", { kind: "event" });
      const eventName = params.name as import("./events.js").EventName;
      validateSubscriptionArguments(eventName, params.arguments);
      if (params.cursor == null) {
        const cursor = await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => currentCursor(db, deps.tenant.orgId, eventName));
        return { resultType: "complete", events: [], cursor, truncated: false, hasMore: false, nextPollMs: NEXT_POLL_MS };
      }
      const afterSeq = decodeCursor(params.cursor).seq;
      const result = await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => pollEvents(db, deps.tenant.orgId, {
        name: eventName, afterSeq, maxEvents: params.maxEvents ?? MAX_EVENTS_DEFAULT, maxAgeMs: params.maxAgeMs,
      }));
      return { resultType: "complete", ...result, nextPollMs: result.hasMore ? 0 : NEXT_POLL_MS };
    } catch (error) { return protocolError(error); }
  });

  protocol.setRequestHandler("events/subscribe", { params: WebhookSubscribeParams }, async (params) => {
    try {
      await authorize();
      if (!isEventName(params.name)) throw new EventsError(EVENTS_ERROR.NotFound, "Unknown event name", { kind: "event" });
      const eventName = params.name as import("./events.js").EventName;
      const args = validateSubscriptionArguments(eventName, params.arguments);
      const callbackUrl = requireValidWebhookUrl(params.delivery.url);
      validateWebhookSecret(params.delivery.secret);
      const id = await deriveSubscriptionId(`${deps.tenant.orgId}:${deps.tenant.userId}`, callbackUrl, eventName, args);
      const verify = deps.verifyEndpoint ?? verifyWebhookEndpoint;
      const verified = await verify(callbackUrl, params.delivery.secret, id);
      if (!verified.ok) throw new EventsError(EVENTS_ERROR.CallbackEndpointError, "Webhook endpoint verification failed", { reason: verified.reason ?? "challenge_failed" });

      const previous = await deps.state.listEventSubscriptions();
      const existing = previous.find((sub) => sub.id === id);
      const now = Date.now();
      const ttlMs = params.ttlMs === undefined ? 24 * 60 * 60 * 1000 : params.ttlMs;
      const grantMs = ttlMs === null ? null : Math.min(24 * 60 * 60 * 1000, Math.max(60_000, ttlMs));
      const refreshBefore = grantMs === null ? null : now + grantMs;
      let cursor = params.cursor == null
        ? await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => currentCursor(db, deps.tenant.orgId, eventName))
        : (decodeCursor(params.cursor), params.cursor);
      const sub: EventSubscription = {
        id, name: eventName, arguments: args, callbackUrl, secret: params.delivery.secret,
        mode: "webhook", createdAt: existing?.createdAt ?? now, refreshBefore,
      };
      const row: EventSubscriptionRow = {
        id, org_id: deps.tenant.orgId, user_id: deps.tenant.userId, name: eventName, arguments: args,
        callback_url: callbackUrl, secret: params.delivery.secret, cursor, active: true,
        refresh_before: refreshBefore === null ? null : new Date(refreshBefore).toISOString(),
      };
      // The per-user Durable Object is authoritative; the tenant-scoped Neon row is its fan-out index.
      await deps.state.addEventSubscription(sub);
      try {
        await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => upsertSubscription(db, row));
      } catch (error) {
        await deps.state.removeEventSubscription(id);
        throw error;
      }
      let truncated = false;
      if (params.cursor != null) {
        let afterSeq = decodeCursor(params.cursor).seq;
        for (;;) {
          const page = await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => pollEvents(db, deps.tenant.orgId, {
            name: eventName, afterSeq, maxEvents: 100, maxAgeMs: params.maxAgeMs,
          }));
          truncated ||= page.truncated;
          for (const occurrence of page.events) {
            await authorize();
            const sent = await deliverWithRetry(() => deliverWebhook(row, occurrence, tenantEnvelope(deps.tenant, "events:" + id)));
            if (!sent.ok) throw new EventsError(EVENTS_ERROR.CallbackEndpointError, "Webhook replay delivery failed", { reason: sent.reason ?? "connection_refused" });
            if (occurrence.cursor) cursor = occurrence.cursor;
          }
          afterSeq = decodeCursor(page.cursor).seq;
          if (!page.hasMore) { if (page.events.length === 0) cursor = page.cursor; break; }
        }
      }
      return { resultType: "complete", id, refreshBefore: refreshBefore === null ? null : new Date(refreshBefore).toISOString(), cursor, truncated };
    } catch (error) { return protocolError(error); }
  });

  protocol.setRequestHandler("events/unsubscribe", { params: WebhookUnsubscribeParams }, async (params) => {
    try {
      await authorize();
      if (!isEventName(params.name)) throw new EventsError(EVENTS_ERROR.NotFound, "Unknown event name", { kind: "event" });
      const eventName = params.name as import("./events.js").EventName;
      const args = validateSubscriptionArguments(eventName, params.arguments);
      const callbackUrl = requireValidWebhookUrl(params.delivery.url);
      const id = await deriveSubscriptionId(`${deps.tenant.orgId}:${deps.tenant.userId}`, callbackUrl, eventName, args);
      const removed = await forTenant({ orgId: deps.tenant.orgId, connect: deps.connect }, (db) => deleteSubscriptionByKey(db, deps.tenant.orgId, id, deps.tenant.userId));
      if (!removed) throw new EventsError(EVENTS_ERROR.NotFound, "Webhook subscription not found", { kind: "subscription" });
      await deps.state.removeEventSubscription(id);
      return { resultType: "complete" };
    } catch (error) { return protocolError(error); }
  });
}


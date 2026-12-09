import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { assertScope, FORBIDDEN, SCOPE } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { eventDescriptors, EVENT_DEFINITIONS, EVENT_NAMES, type EventName } from "./definitions";
import { withNextActions } from "./actions";
import { latestSeq, readEventsAfter } from "./outbox";
import { CompanyEvents } from "./company-events";
import { companyEventsFor } from "./publish";
import { CallbackUrlRefused, checkCallbackAddresses, checkCallbackUrl, defaultDeps, secretBytes, verifyEndpoint, type WebhookDeps } from "./webhook";

/**
 * Step 15: the MCP Events extension (io.modelcontextprotocol/events, Beta), on
 * the wire. MCP SDK 2.4.0 has no Events runtime (only Skills), so, as with
 * Tasks in step 14, we advertise the extension ourselves and register each
 * events/* method with the SDK's custom-method form of setRequestHandler.
 *
 *   events/list         the two event types, with their payload schemas
 *   events/poll         events after a cursor, straight from the outbox
 *   events/subscribe    webhook: create or refresh (after checking the URL)
 *   events/unsubscribe  webhook: stop
 *   events/stream       push: not offered (Unsupported); see NOTES.md
 *
 * The company is always the caller's, from the verified token (`tenant`);
 * nothing in any request names a company or user. A poll reads under
 * row-level security, and a subscription lives in the caller's company's
 * CompanyEvents object, tagged with the caller.
 */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

// The provisional error codes from the Events spec (SEP-3415).
const NOT_FOUND = -32023;
const RESOURCE_EXHAUSTED = -32025;
const UNSUPPORTED = -32026;
const CALLBACK_ENDPOINT_ERROR = -32027;

/** How often a poller should come back when there is nothing more right now. */
export const NEXT_POLL_MS = 30_000;
const MAX_EVENTS_PER_POLL = 100;
/** Webhook subscriptions last at most a day; the client refreshes before refreshBefore. */
export const MAX_SUBSCRIPTION_TTL_MS = 24 * 3600 * 1000;
const MIN_SUBSCRIPTION_TTL_MS = 60 * 1000;

// ---- Cursors ----------------------------------------------------------------

/** A poll cursor is opaque to clients: "e1." plus the last seq they have seen. */
export function encodeCursor(seq: number): string {
  return `e1.${seq}`;
}
function decodeCursor(cursor: string): number {
  const m = /^e1\.(\d{1,18})$/.exec(cursor);
  if (!m) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor. Start again with cursor null.");
  return Number(m[1]);
}

// ---- Params ----------------------------------------------------------------

const eventName = z.string().max(100);
/**
 * Neither event takes arguments; an unknown argument is refused, not ignored
 * (checkEvent). Step 16: bounded too, so a huge object is refused before it is read.
 */
const eventArguments = z
  .record(z.string().max(100), z.unknown())
  .refine((args) => Object.keys(args).length <= 10, "arguments can have at most 10 keys.")
  .optional();
/** Step 16: the outbox keeps a day of events to replay from, so a year is a generous ceiling. */
const YEAR_MS = 366 * 24 * 3600 * 1000;
const maxAgeMs = z.number().int().positive().max(YEAR_MS, "maxAgeMs can be at most a year.").optional();

const pollParams = z.object({
  name: eventName,
  arguments: eventArguments,
  cursor: z.string().max(64).nullable(),
  maxAgeMs,
  maxEvents: z.number().int().min(1).max(MAX_EVENTS_PER_POLL).optional(),
});

const subscribeParams = z.object({
  name: eventName,
  arguments: eventArguments,
  delivery: z.object({ mode: z.literal("webhook"), url: z.string().max(2048), secret: z.string().max(200) }),
  cursor: z.string().max(64).nullable().optional(),
  maxAgeMs,
  // A client may ask for any lifetime up to a year; we grant at most a day (MAX_SUBSCRIPTION_TTL_MS).
  ttlMs: z.number().int().positive().max(YEAR_MS, "ttlMs can be at most a year.").nullable().optional(),
});

const unsubscribeParams = z.object({
  name: eventName,
  arguments: eventArguments,
  delivery: z.object({ url: z.string().max(2048) }),
});

const streamParams = z.object({ name: eventName }).passthrough();

/** Checks the event name and that no arguments were given. Returns the name and canonical arguments. */
function checkEvent(name: string, args: Record<string, unknown> | undefined): { name: EventName; args: string } {
  if (!(EVENT_NAMES as string[]).includes(name)) {
    throw new ProtocolError(NOT_FOUND, `No event named "${name}". Call events/list for the events this server offers.`, { kind: "event", name });
  }
  if (args && Object.keys(args).length > 0) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `"${name}" takes no arguments: it is always your own company's events.`);
  }
  return { name: name as EventName, args: "{}" };
}

// ---- Handlers ---------------------------------------------------------------

export function registerEvents(server: McpServer, databaseUrl: string, tenant: TenantContext, deps: WebhookDeps = defaultDeps): void {
  // listChanged stays false: the event types only change with a deploy.
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } });
  const db = { tenant, databaseUrl };

  server.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().max(64).optional() }).optional() }, async () => ({
    resultType: "complete",
    events: eventDescriptors(),
  }));

  /**
   * events/poll. A null cursor means "from now on": it returns no events, only
   * a cursor at the newest event. After that, each poll returns the events
   * after its cursor, oldest first, and a new cursor.
   */
  server.server.setRequestHandler("events/poll", { params: pollParams }, async (params) => {
    const { name } = checkEvent(params.name, params.arguments);
    if (!EVENT_DEFINITIONS[name].delivery.includes("poll")) throw new ProtocolError(UNSUPPORTED, `"${name}" can't be polled.`);
    const limit = params.maxEvents ?? MAX_EVENTS_PER_POLL;
    const result = await forTenant(
      db,
      async (client) => {
        if (params.cursor === null) return { events: [], lastSeq: await latestSeq(client, tenant.orgId), hasMore: false };
        const notBefore = params.maxAgeMs ? new Date(Date.now() - params.maxAgeMs) : undefined;
        return readEventsAfter(client, tenant.orgId, { afterSeq: decodeCursor(params.cursor), names: [name], notBefore, limit });
      },
      { readOnly: true },
    );
    return {
      resultType: "complete",
      // Step 15, prompt 5: each event carries suggested next calls (a widget or a task) in _meta.
      events: result.events.map(withNextActions),
      cursor: encodeCursor(result.lastSeq),
      // Nothing is ever skipped: the outbox keeps every event, and the cursor
      // is a position in it. (maxAgeMs can skip old ones on purpose; that's the client's choice.)
      truncated: false,
      hasMore: result.hasMore,
      nextPollMs: result.hasMore ? 0 : NEXT_POLL_MS,
    };
  });

  /**
   * events/subscribe (webhook). Checks the URL's shape and addresses, proves
   * the URL's owner wants our events (the verification challenge, once per
   * user and URL), then creates or refreshes the subscription in the company's
   * CompanyEvents object.
   */
  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params, ctx) => {
    // Step 16 (SECURITY.md R7): a webhook sends the company's events to a server
    // outside it, so only an admin may set one up, through a connection the
    // user granted admin to. Members still poll (events/poll,
    // list_recent_events), which shows them only what they could already read.
    // The role is the one read from the database on THIS request.
    assertScope(ctx, SCOPE.admin, "events/subscribe");
    if (tenant.role !== "admin") {
      throw new ProtocolError(FORBIDDEN, `Forbidden (403): only admins of ${tenant.orgName} can send its events to a webhook. Use events/poll instead, or ask an admin.`, { reason: "admin_only" });
    }
    const { name, args } = checkEvent(params.name, params.arguments);
    if (!EVENT_DEFINITIONS[name].delivery.includes("webhook")) throw new ProtocolError(UNSUPPORTED, `"${name}" can't be delivered by webhook.`);
    if (!secretBytes(params.delivery.secret)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'delivery.secret must be "whsec_" followed by base64 of 24 to 64 random bytes.');
    }
    let url: URL;
    try {
      url = checkCallbackUrl(params.delivery.url);
      await checkCallbackAddresses(url, deps);
    } catch (error) {
      if (error instanceof CallbackUrlRefused) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message);
      throw new ProtocolError(CALLBACK_ENDPOINT_ERROR, "Couldn't look up the webhook URL's host. Try again.", { reason: "dns_failed" });
    }
    const href = url.toString();

    const hub = companyEventsFor(tenant);
    const subscriptionId = await CompanyEvents.subscriptionId(tenant.userId, href, name, args);
    if (!(await hub.isVerified(tenant.userId, href))) {
      const verified = await verifyEndpoint({ url: href, secret: params.delivery.secret, subscriptionId }, deps);
      if (!verified.ok) {
        throw new ProtocolError(CALLBACK_ENDPOINT_ERROR, `The webhook URL didn't pass verification (${verified.reason}). It must answer our verification POST with {"challenge": <the challenge it received>}.`, { reason: verified.reason });
      }
      await hub.markVerified(tenant.userId, href);
    }

    // The client may suggest a lifetime; we grant at most a day (null, "never
    // expire", also gets a day: a subscription nobody refreshes should end).
    const ttlMs = Math.min(Math.max(params.ttlMs ?? MAX_SUBSCRIPTION_TTL_MS, MIN_SUBSCRIPTION_TTL_MS), MAX_SUBSCRIPTION_TTL_MS);
    const saved = await hub.subscribe({ userId: tenant.userId, name, args, url: href, secret: params.delivery.secret, ttlMs });
    if (!saved.ok) throw new ProtocolError(RESOURCE_EXHAUSTED, "Too many webhook subscriptions for you or your company. Remove one with events/unsubscribe first.");

    const cursor = await forTenant(db, (client) => latestSeq(client, tenant.orgId), { readOnly: true });
    console.log(JSON.stringify({ event: saved.refreshed ? "event_subscription_refreshed" : "event_subscription_created", ...tenantEnvelopeLog(tenant), subscription_id: saved.id, name }));
    return {
      resultType: "complete",
      id: saved.id,
      refreshBefore: new Date(saved.expiresAt).toISOString(),
      cursor: encodeCursor(cursor),
      truncated: false,
    };
  });

  /** events/unsubscribe: removes the caller's own subscription. Anyone else's is untouched. */
  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    const { name, args } = checkEvent(params.name, params.arguments);
    let href: string;
    try {
      href = checkCallbackUrl(params.delivery.url).toString();
    } catch {
      return {}; // a URL we'd never have accepted has no subscription: nothing to do
    }
    const removed = await companyEventsFor(tenant).unsubscribe(tenant.userId, href, name, args);
    if (removed) console.log(JSON.stringify({ event: "event_subscription_removed", ...tenantEnvelopeLog(tenant), name }));
    return {};
  });

  /**
   * events/stream (push) isn't offered. A stateless Worker answers each request
   * and keeps nothing between them, so holding a stream open per subscriber
   * would need a Durable Object per connection, and no client we test with
   * uses push yet. Both events say so in events/list (delivery: poll, webhook).
   */
  server.server.setRequestHandler("events/stream", { params: streamParams }, async () => {
    throw new ProtocolError(UNSUPPORTED, "Push delivery (events/stream) isn't offered by this server. Use events/poll, or a webhook with events/subscribe.", {
      feature: "delivery",
      mode: "push",
    });
  });
}

function tenantEnvelopeLog(tenant: TenantContext) {
  const e = tenantEnvelope(tenant);
  return { org_id: e.orgId, user_id: e.userId, request_id: e.requestId };
}

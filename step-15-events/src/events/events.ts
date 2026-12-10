// Step 15: MCP Events extension (`io.modelcontextprotocol/events`, Beta, SEP-3415).
// Two event types on the sales server. Payloads are SMALL, actionable, and carry IDs, not full records or personal data
// (see "Payload minimality" in the Events spec). Clients fetch full content with tools. Payloads are UNTRUSTED data.
// Every event carries a stable `eventId` (idempotency key for at-least-once delivery) + a `cursor` + a tenant envelope.
import { z } from "zod";
import type { TenantEnvelope } from "../tenant/tenant.js";

/** Extension identifier (capability key in `capabilities.extensions`, `_meta["io.modelcontextprotocol/clientCapabilities"]`). */
export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

/** Reserved JSON-RPC method prefix + notification prefix owned by this extension. */
export const EVENTS_METHOD_PREFIX = "events/";
export const EVENTS_NOTIFICATION_PREFIX = "notifications/events/";
/** `_meta` key carrying the subscription id on push notifications. */
export const SUBSCRIPTION_ID_META_KEY = "io.modelcontextprotocol/subscriptionId";

/** Protocol revision this extension requires. */
export const EVENTS_PROTOCOL_REVISION = "2026-07-28";

// ---------------------------------------------------------------- event names ----
export const ORDER_CREATED = "order.created" as const;
export const SALES_THRESHOLD_REACHED = "sales.threshold_reached" as const;
export const EVENT_NAMES = [ORDER_CREATED, SALES_THRESHOLD_REACHED] as const;
export type EventName = (typeof EVENT_NAMES)[number];

// ------------------------------------------------------------------- payloads ----
/**
 * order.created: a new order was committed. Small + actionable.
 * order id, order total, customer NAME only -- NEVER full personal data (no email/phone/address; no line items here).
 * The model fetches full content with `list_orders` / `answer_business_question`. Tenant scope is NOT in `data`.
 */
export const OrderCreatedPayload = z
  .object({
    order_id: z.string().min(1).describe("New order id."),
    total: z.number().describe("Order total (sum of line totals, same currency as the company)."),
    customer_name: z.string().describe("Customer display name only; never contact details or address."),
  })
  .strict();
export type OrderCreatedPayload = z.infer<typeof OrderCreatedPayload>;

/** sales.threshold_reached: monthly sales crossed a configurable target. month + total + threshold. */
export const SalesThresholdReachedPayload = z
  .object({
    month: z.string().regex(/^\d{4}-\d{2}$/).describe("Calendar month, YYYY-MM."),
    total: z.number().describe("Month-to-date total for the company in this month."),
    threshold: z.number().describe("Configured monthly sales target that was crossed (company_settings.sales_threshold)."),
  })
  .strict();
export type SalesThresholdReachedPayload = z.infer<typeof SalesThresholdReachedPayload>;

// --------------------------------------------------------- subscription args ----
/** `inputSchema` for events/poll|stream|subscribe `arguments`. Both events are company-scoped; no per-user filter args. */
export const NoSubscriptionArguments = z.object({}).strict();
export type NoSubscriptionArguments = z.infer<typeof NoSubscriptionArguments>;

// ------------------------------------------------------------- occurrence ----
/** One delivered event. `data` conforms to the event type's `payloadSchema`. `_meta` not governed by payloadSchema. */
export interface EventOccurrence {
  eventId: string;        // stable id for dedup within a subscription (we use `<name>:<org-scoped natural key>`).
  name: EventName;
  timestamp: string;      // ISO 8601.
  data: OrderCreatedPayload | SalesThresholdReachedPayload;
  cursor: string | null;  // opaque subscription position after this event; we always support replay from `events`.
  _meta?: Record<string, unknown>;
}

/** Tenant envelope carried on every event + queue message; re-checked when handled. NOT trusted from input. */
export type EventTenantEnvelope = TenantEnvelope;

/** The queue message we publish from the outbox; consumer re-validates org + membership before touching data. */
export interface EventQueueMessage {
  kind: "mcp-event";                 // discriminator vs other queue traffic on the same queue.
  version: 1;
  occurrence: EventOccurrence;       // the event; eventId is the dedup key.
  envelope: EventTenantEnvelope;     // { orgId, userId, requestId }.
}

// ------------------------------------------------------------- delivery ----
export const DELIVERY_MODES = ["poll", "push", "webhook"] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/** One event type as returned by `events/list`. */
export interface EventTypeDescriptor {
  name: EventName;
  description: string;
  delivery: DeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
}

function jsonSchema(s: z.ZodType): Record<string, unknown> {
  // Zod 4 -> JSON Schema; safe for our flat object schemas.
  return z.toJSONSchema(s) as Record<string, unknown>;
}

const NO_ARGS_SCHEMA = jsonSchema(NoSubscriptionArguments);

/** The two event types this server emits. Schemas evolve additively; a breaking change ships under a new name. */
export function eventTypeDescriptors(): EventTypeDescriptor[] {
  return [
    {
      name: ORDER_CREATED,
      description: "Fires when a new order is committed for your company. Payload: order id, order total, customer name (never full personal data). Fetch details with list_orders.",
      delivery: ["poll", "webhook"],
      inputSchema: NO_ARGS_SCHEMA,
      payloadSchema: jsonSchema(OrderCreatedPayload),
    },
    {
      name: SALES_THRESHOLD_REACHED,
      description: "Fires once per month when your company's month-to-date sales cross your configured monthly target (company_settings.sales_threshold). Payload: month, total, threshold.",
      delivery: ["poll", "webhook"],
      inputSchema: NO_ARGS_SCHEMA,
      payloadSchema: jsonSchema(SalesThresholdReachedPayload),
    },
  ];
}

export function isEventName(name: unknown): name is EventName {
  return typeof name === "string" && (EVENT_NAMES as readonly string[]).includes(name);
}

/** Validate subscription arguments for an event name. We accept no filters; anything else is InvalidParams. */
export function validateSubscriptionArguments(name: EventName, args: unknown): Record<string, unknown> {
  const parsed = NoSubscriptionArguments.safeParse(args ?? {});
  if (!parsed.success) throw new EventsError(EVENTS_ERROR.InvalidParams, "invalid subscription arguments", { name });
  return parsed.data;
}

// -------------------------------------------------------------- JSON-RPC ----
/** Events extension error codes (allocated -32023..-32027 in core; -32601 Method not found; -32602 InvalidParams). */
export const EVENTS_ERROR = {
  MethodNotFound: -32601,
  InvalidParams: -32602,
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

export class EventsError extends Error {
  constructor(public code: number, message: string, public data?: unknown) { super(message); this.name = "EventsError"; }
}

// -------------------------------------------------------------- cursors ----
/** Cursor = opaque. We encode `{ seq }` (events.seq, per-org monotonic). base64url. */
export interface EventCursor { seq: number; }

export function encodeCursor(c: EventCursor): string {
  const s = JSON.stringify(c);
  const bytes = new TextEncoder().encode(s);
  let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeCursor(raw: string): EventCursor {
  try {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
    const bin = atob(b64); const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<EventCursor>;
    if (typeof parsed.seq !== "number" || !Number.isFinite(parsed.seq) || parsed.seq < 0) throw new Error("bad seq");
    return { seq: Math.floor(parsed.seq) };
  } catch { throw new EventsError(EVENTS_ERROR.InvalidParams, "invalid cursor"); }
}

/** Stable event id. `<name>:<orgId>:<natural key>`. Natural key = order_id for order.created; `<month>` for threshold. */
export function orderCreatedEventId(orgId: string, orderId: string): string { return `${ORDER_CREATED}:${orgId}:${orderId}`; }
export function thresholdEventId(orgId: string, month: string, threshold: number): string { return `${SALES_THRESHOLD_REACHED}:${orgId}:${month}:${threshold}`; }

/** Recommended client poll interval (ms). */
export const NEXT_POLL_MS = 3000;
/** Recommended push heartbeat (ms). */
export const HEARTBEAT_MS = 30000;
/** Cap events per poll batch. */
export const MAX_EVENTS_DEFAULT = 50;
/** Webhook subscription TTL grant (ms); clients refresh before refreshBefore. */
export const WEBHOOK_TTL_MS = 24 * 60 * 60 * 1000;
/** Max webhook delivery attempts; bounded retry, then abandoned (client can recover by cursor replay). */
export const WEBHOOK_MAX_ATTEMPTS = 5;

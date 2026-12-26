import { z } from "zod";
import { isoDateSchema } from "./sales-queries";
import { tenantEnvelopeSchema } from "./tenant";

/**
 * The MCP Events extension (Beta): the server tells a subscribed client when
 * something happens in the business, instead of waiting to be asked.
 * Identified as `io.modelcontextprotocol/events` in capabilities.
 */
export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

/**
 * Delivery modes this server can honestly offer. Push (`events/stream`) needs
 * a long-lived SSE response, and `/mcp` here is a stateless POST endpoint, so it
 * is not advertised. Poll and webhook cover stateless servers and remote ones.
 */
export const SERVER_DELIVERY_MODES = ["poll", "webhook"] as const;
export type ServerDeliveryMode = (typeof SERVER_DELIVERY_MODES)[number];
/** The extension's full vocabulary, including the mode this server can't offer. */
export type DeliveryMode = ServerDeliveryMode | "push";

/** The closed list of event names. A breaking change gets a new name. */
export const EVENT_NAMES = ["order.created", "sales.threshold_reached"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/**
 * Subscription arguments for both events are empty on purpose: what a user may
 * hear about comes from the verified token (company, user, role), never from
 * the model, so one company cannot subscribe to another's stream. A future
 * event may add filters here, and clients validate against this schema.
 */
export const eventSubscriptionArgsSchema = z.object({}).strict();

/** Money is a plain non-negative amount; the currency says what it means. */
const moneySchema = z.number().finite().nonnegative().max(1_000_000_000_000);
const currencySchema = z.string().regex(/^[A-Z]{3}$/, "Use a three-letter uppercase currency code such as USD.");
const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected a month in YYYY-MM format.");

/**
 * `order.created` fires once for each order that is saved, from `create_order`
 * (including a draft submit).
 *
 * It carries only what a client needs to triage and fetch more: the order ID,
 * who it was for, the total with its currency, the line count and the date.
 * Line items, addresses, emails and payment details are deliberately left out;
 * a client reads those with the normal tools, under their own checks. The
 * customer name is outsider text, so it is length-capped and must be treated
 * as data, never as instructions.
 */
export const orderCreatedPayloadSchema = z.object({
  orderId: z.string().min(1).max(128),
  customerId: z.string().min(1).max(128),
  customerName: z.string().max(200),
  totalAmount: moneySchema,
  currency: currencySchema,
  lineCount: z.number().int().positive().max(50),
  orderedAt: isoDateSchema
}).strict();
export type OrderCreatedPayload = z.infer<typeof orderCreatedPayloadSchema>;

/**
 * `sales.threshold_reached` fires once per company, month and threshold when
 * the month's booked sales reach the configured target.
 *
 * It carries the month, the month-to-date total, the threshold it crossed and
 * the currency, so a manager can decide whether to act. It does not carry the
 * orders behind the total; a client asks for those with the sales tools. The
 * event is a fact about the business, not an instruction.
 */
export const salesThresholdReachedPayloadSchema = z.object({
  month: monthSchema,
  total: moneySchema,
  threshold: moneySchema,
  currency: currencySchema
}).strict();
export type SalesThresholdReachedPayload = z.infer<typeof salesThresholdReachedPayloadSchema>;

/**
 * One delivered event, in the extension's wire shape. `eventId` is stable for
 * the upstream event, so a client that receives it twice can drop the copy;
 * `cursor` is the subscription position (absent for modes without replay).
 */
export const eventOccurrenceSchema = z.object({
  eventId: z.string().min(1).max(300),
  name: z.enum(EVENT_NAMES),
  timestamp: z.iso.datetime(),
  data: z.record(z.string(), z.unknown()),
  cursor: z.string().max(300).nullable().optional()
}).strict();
export type EventOccurrence = z.infer<typeof eventOccurrenceSchema>;

/**
 * Payloads stay flat JSON scalars: small for a model's context and safe to
 * pass through Durable Object RPC (which cannot type nested unknown values).
 */
export type EventPayloadValue = string | number | boolean | null;
export type EventPayload = Record<string, EventPayloadValue>;

/** Keep only flat scalar fields from a validated occurrence payload. */
export function toEventPayload(data: Record<string, unknown>): EventPayload {
  const payload: EventPayload = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      payload[key] = value;
    }
  }
  return payload;
}

/** What `events/list` returns for one event type. */
export type EventDefinition = {
  name: EventName;
  title: string;
  description: string;
  /** The subset of modes this server offers for this event. */
  delivery: readonly DeliveryMode[];
  inputSchema: typeof eventSubscriptionArgsSchema;
  payloadSchema: z.ZodType;
};

/**
 * The event catalog. Each entry is the whole contract with a client: its name,
 * how it can be delivered and the shapes of its arguments and payload. Evolve
 * these additively; publish anything breaking under a new name.
 */
export const EVENTS = {
  "order.created": {
    name: "order.created",
    title: "Order created",
    description: "Fires when an order is saved for the signed-in company.",
    delivery: SERVER_DELIVERY_MODES,
    inputSchema: eventSubscriptionArgsSchema,
    payloadSchema: orderCreatedPayloadSchema
  },
  "sales.threshold_reached": {
    name: "sales.threshold_reached",
    title: "Sales threshold reached",
    description: "Fires once a month when the company's booked sales reach the configured threshold.",
    delivery: SERVER_DELIVERY_MODES,
    inputSchema: eventSubscriptionArgsSchema,
    payloadSchema: salesThresholdReachedPayloadSchema
  }
} as const satisfies Record<EventName, EventDefinition>;

/**
 * Stable event IDs. They are derived from the business fact, not generated per
 * attempt, so a retried write, a redelivered queue message or a client that
 * reconnects all see the same ID and can deduplicate on it.
 */
export function orderCreatedEventId(orderId: string): string {
  return `order.created:${orderId}`;
}

/** The company is part of the key because month and threshold repeat across companies. */
export function salesThresholdReachedEventId(orgId: string, month: string, threshold: number): string {
  return `sales.threshold_reached:${orgId}:${month}:${Math.round(threshold * 100)}`;
}

/** The fields an order must have for its event; `CreatedOrder` fits structurally. */
export type OrderCreatedSource = {
  orderId: string;
  customerId: string;
  customerName: string;
  totalAmount: number;
  lineCount: number;
  orderedAt: string;
};

/**
 * Build the `order.created` occurrence. Parsing here enforces the payload
 * contract at the source, before anything reaches the outbox or a client.
 */
export function orderCreatedOccurrence(
  order: OrderCreatedSource,
  options: { currency: string; timestamp?: string }
): { eventId: string; name: "order.created"; timestamp: string; data: OrderCreatedPayload } {
  const data = orderCreatedPayloadSchema.parse({
    orderId: order.orderId,
    customerId: order.customerId,
    customerName: order.customerName,
    totalAmount: order.totalAmount,
    currency: options.currency,
    lineCount: order.lineCount,
    orderedAt: order.orderedAt
  });
  return {
    eventId: orderCreatedEventId(data.orderId),
    name: "order.created",
    timestamp: options.timestamp ?? new Date().toISOString(),
    data
  };
}

/** Build the `sales.threshold_reached` occurrence for one company's month. */
export function salesThresholdReachedOccurrence(
  source: { orgId: string; month: string; total: number; threshold: number; currency: string },
  options: { timestamp?: string } = {}
): { eventId: string; name: "sales.threshold_reached"; timestamp: string; data: SalesThresholdReachedPayload } {
  const data = salesThresholdReachedPayloadSchema.parse({
    month: source.month,
    total: source.total,
    threshold: source.threshold,
    currency: source.currency
  });
  return {
    eventId: salesThresholdReachedEventId(source.orgId, data.month, data.threshold),
    name: "sales.threshold_reached",
    timestamp: options.timestamp ?? new Date().toISOString(),
    data
  };
}

/** The JSON Schema form `events/list` sends for one event type. */
export function eventDescriptor(name: EventName): {
  name: EventName;
  title: string;
  description: string;
  delivery: DeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
} {
  const event = EVENTS[name];
  return {
    name: event.name,
    title: event.title,
    description: event.description,
    delivery: [...event.delivery],
    inputSchema: z.toJSONSchema(event.inputSchema) as Record<string, unknown>,
    payloadSchema: z.toJSONSchema(event.payloadSchema) as Record<string, unknown>
  };
}

/** Every event type, in the fixed order clients see. */
export function eventDescriptors(): ReturnType<typeof eventDescriptor>[] {
  return EVENT_NAMES.map(eventDescriptor);
}

/**
 * The queue that publishes committed outbox rows to the delivery fan-out.
 * The step number keeps a later step's copy of this code from consuming this
 * step's messages: a queue has exactly one consumer.
 */
export const EVENT_QUEUE_NAME = "learn-mcp-step-16-events";
export const EVENT_DLQ_NAME = "learn-mcp-step-16-events-dlq";

/**
 * What travels through the queue: only the tenant envelope and an event ID.
 * The payload is read back from the outbox under row-level security, so the
 * message can never carry another company's data, and a redelivery is harmless.
 */
export const eventQueueMessageSchema = z.object({
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  eventId: z.string().min(1).max(300)
});
export type EventQueueMessage = z.infer<typeof eventQueueMessageSchema>;

/** Stable JSON (sorted keys), so equal arguments always give equal keys. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
}

/**
 * A subscription is identified by what it listens for, how it is delivered and
 * where a webhook goes. The user is not in the key because each user has their
 * own Durable Object; the company is not either, for the same reason.
 */
export function eventSubscriptionKey(
  name: EventName,
  args: Record<string, unknown>,
  mode: "poll" | "webhook",
  url?: string
): string {
  return [name, canonicalJson(args), mode, url ?? ""].join("|");
}

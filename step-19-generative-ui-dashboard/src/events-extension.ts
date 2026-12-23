import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  EVENT_NAMES,
  EVENTS,
  EVENTS_EXTENSION_ID,
  canonicalJson,
  eventDescriptors,
  eventSubscriptionKey,
  type EventName
} from "./events";
import { checkWebhookSecret, checkWebhookUrl } from "./event-webhook";
import type { ToolTenantContext } from "./tenant";
import { userStateFor } from "./user-state";

/**
 * The MCP Events extension (Beta) for this server: advertise it, list the two
 * event types, and serve poll and webhook subscriptions.
 *
 * Push (`events/stream`) is deliberately not offered: it needs the server to
 * hold an SSE response open for the life of each subscription, and `/mcp` here
 * is a stateless POST handler. Poll and webhook fit that model.
 *
 * Subscriptions are client-owned: the client can rebuild them at any time by
 * polling or by calling events/subscribe again, so the server stores only a
 * per-user convenience copy in the user's Durable Object.
 */

/** JSON-RPC codes from the Events extension's error table. */
const UNSUPPORTED = -32026;
const NOT_FOUND = -32023;
const INVALID_PARAMS = -32602;

/** Clients poll on this cadence unless they have their own reason to wait longer. */
const POLL_INTERVAL_MS = 15_000;

const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

const eventNameSchema = z.enum(EVENT_NAMES);
const eventArgsSchema = z.record(z.string(), z.unknown()).optional();

/** Clamp a suggested webhook lifetime; a null suggestion asks for no expiry, which we cap. */
function grantedTtlMs(requested: number | null | undefined): number {
  if (requested === undefined) return DEFAULT_TTL_MS;
  if (requested === null) return MAX_TTL_MS;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, requested));
}

/** Deterministic subscription handle, so a refresh keeps the same ID. */
async function subscriptionId(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hex = [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sub_${hex}`;
}

function invalidParams(message: string): ProtocolError {
  return new ProtocolError(INVALID_PARAMS, message);
}

/** Validate subscription arguments against the event's published input schema. */
function checkedArgs(name: EventName, args: Record<string, unknown>): Record<string, unknown> {
  const parsed = EVENTS[name].inputSchema.safeParse(args);
  if (!parsed.success) throw invalidParams(`Invalid subscription arguments for ${name}.`);
  return parsed.data;
}

export function registerEvents(
  server: McpServer,
  tenant: ToolTenantContext,
  userState: DurableObjectNamespace
): void {
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} } });
  const stateFor = () => userStateFor(tenant, userState);

  server.server.setRequestHandler(
    "events/list",
    {
      params: z.looseObject({ cursor: z.string().optional() }),
      result: z.looseObject({
        resultType: z.literal("complete"),
        events: z.array(z.record(z.string(), z.unknown()))
      })
    },
    async () => ({ resultType: "complete" as const, events: eventDescriptors() })
  );

  server.server.setRequestHandler(
    "events/poll",
    {
      params: z.looseObject({
        name: eventNameSchema,
        arguments: eventArgsSchema,
        cursor: z.string().max(300).nullable().optional(),
        maxAgeMs: z.number().int().positive().max(24 * 60 * 60 * 1000).optional(),
        maxEvents: z.number().int().min(1).max(100).optional()
      }),
      result: z.looseObject({
        resultType: z.literal("complete"),
        events: z.array(z.record(z.string(), z.unknown())),
        cursor: z.string(),
        truncated: z.boolean(),
        hasMore: z.boolean(),
        nextPollMs: z.number().int().positive()
      })
    },
    async (params) => {
      const args = checkedArgs(params.name, params.arguments ?? {});
      const key = eventSubscriptionKey(params.name, args, "poll");
      const stub = stateFor();
      // Poll has no subscribe call, so the first poll records the subscription
      // the fan-out needs; later polls refresh its lastSeenAt.
      await stub.upsertEventSubscription({
        key,
        id: await subscriptionId(key),
        name: params.name,
        argsJson: canonicalJson(args),
        mode: "poll",
        refreshBefore: null
      });
      const polled = await stub.pollEvents(key, params.cursor ?? null, params.maxEvents ?? 20, params.maxAgeMs);
      return { resultType: "complete" as const, ...polled, nextPollMs: POLL_INTERVAL_MS };
    }
  );

  server.server.setRequestHandler(
    "events/subscribe",
    {
      params: z.looseObject({
        name: eventNameSchema,
        arguments: eventArgsSchema,
        delivery: z.looseObject({
          mode: z.literal("webhook"),
          url: z.string().min(1).max(2048),
          secret: z.string().min(1).max(200)
        }),
        cursor: z.string().max(300).nullable().optional(),
        maxAgeMs: z.number().int().positive().max(24 * 60 * 60 * 1000).optional(),
        ttlMs: z.number().int().positive().nullable().optional()
      }),
      result: z.looseObject({
        resultType: z.literal("complete"),
        id: z.string(),
        refreshBefore: z.string().nullable(),
        cursor: z.string().nullable(),
        truncated: z.boolean()
      })
    },
    async (params) => {
      const checkedUrl = checkWebhookUrl(params.delivery.url);
      if (!checkedUrl.ok) throw invalidParams(`The webhook URL is not allowed: ${checkedUrl.reason}`);
      const checkedSecret = checkWebhookSecret(params.delivery.secret);
      if (!checkedSecret.ok) throw invalidParams(`The webhook secret is invalid: ${checkedSecret.reason}`);

      const args = checkedArgs(params.name, params.arguments ?? {});
      const url = checkedUrl.url.toString();
      const key = eventSubscriptionKey(params.name, args, "webhook", url);
      const id = await subscriptionId(key);
      const refreshBefore = Date.now() + grantedTtlMs(params.ttlMs);

      await stateFor().upsertEventSubscription({
        key,
        id,
        name: params.name,
        argsJson: canonicalJson(args),
        mode: "webhook",
        url,
        secret: params.delivery.secret,
        refreshBefore
      });

      // No replay ring for webhooks, so the cursor is null (emit-only).
      return {
        resultType: "complete" as const,
        id,
        refreshBefore: new Date(refreshBefore).toISOString(),
        cursor: null,
        truncated: false
      };
    }
  );

  server.server.setRequestHandler(
    "events/unsubscribe",
    {
      params: z.looseObject({
        name: eventNameSchema,
        arguments: eventArgsSchema,
        delivery: z.looseObject({ url: z.string().min(1).max(2048) })
      }),
      result: z.looseObject({ resultType: z.literal("complete") })
    },
    async (params) => {
      const checkedUrl = checkWebhookUrl(params.delivery.url);
      if (!checkedUrl.ok) {
        throw new ProtocolError(NOT_FOUND, "No matching webhook subscription.", { kind: "subscription" });
      }
      const key = eventSubscriptionKey(params.name, checkedArgs(params.name, params.arguments ?? {}), "webhook", checkedUrl.url.toString());
      const removed = await stateFor().removeEventSubscription(key);
      if (!removed) {
        throw new ProtocolError(NOT_FOUND, "No matching webhook subscription.", { kind: "subscription" });
      }
      return { resultType: "complete" as const };
    }
  );

  server.server.setRequestHandler(
    "events/stream",
    {
      params: z.looseObject({ name: z.string().min(1) }),
      result: z.looseObject({ resultType: z.literal("complete") })
    },
    async () => {
      throw new ProtocolError(
        UNSUPPORTED,
        "Push delivery (events/stream) is not supported by this server. Use poll or webhook.",
        { feature: "deliveryMode", value: "push" }
      );
    }
  );
}

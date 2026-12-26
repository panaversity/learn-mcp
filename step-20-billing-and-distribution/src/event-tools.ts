import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dispatchOutboxEvents, insertOutboxEvent } from "./event-outbox";
import {
  EVENT_NAMES,
  orderCreatedOccurrence,
  salesThresholdReachedOccurrence,
  toEventPayload,
  type EventQueueMessage
} from "./events";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { readScope, writeScope } from "./scopes";
import { untrusted } from "./untrusted";
import { checkWriteLimit } from "./user-state";
import { makeTenantEnvelope, type ToolTenantContext } from "./tenant";
import { WIDGET_URIS } from "./widgets.generated";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const thresholdSchema = z.object({
  scope: z.literal("verified signed-in company"),
  configured: z.boolean(),
  threshold: z.number(),
  currency: z.string()
});

type ThresholdRow = { threshold: number; currency: string };

async function readThreshold(
  tenant: ToolTenantContext,
  databaseUrl: string
): Promise<{ configured: boolean; threshold: number; currency: string }> {
  const row = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query<ThresholdRow>(
      `SELECT event_sales_threshold::float8 AS threshold, trim(currency) AS currency
       FROM public.company_settings WHERE org_id = $1`,
      [tenant.orgId]
    );
    return result.rows[0];
  });
  return row
    ? { configured: true, threshold: Number(row.threshold), currency: row.currency }
    : { configured: false, threshold: 10000, currency: "USD" };
}

/**
 * Tools around the Events pipeline that don't fit the extension itself:
 * reading and setting the monthly threshold, and re-publishing outbox rows
 * whose queue send failed.
 */
export function registerEventTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  eventQueue: Queue<EventQueueMessage>,
  userState: DurableObjectNamespace,
  deployEnv: string
): void {
  server.registerTool("get_event_threshold", {
    title: "Get the sales event threshold",
    description: "Show the monthly sales amount that triggers the sales.threshold_reached event, and the currency it is measured in. Company identity comes from the verified token; no company or user IDs are accepted as input.",
    inputSchema: z.object({}).strict(),
    outputSchema: thresholdSchema,
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const settings = await readThreshold(tenant, databaseUrl);
      const structured = { scope: "verified signed-in company" as const, ...settings };
      const text = `Monthly sales event threshold: ${structured.threshold} ${structured.currency}` +
        (structured.configured ? "." : " (default; the company has not set one).");
      return { content: [{ type: "text" as const, text }], structuredContent: structured };
    } catch (error) {
      console.error("get_event_threshold failed:", safePostgresErrorSummary(error));
      return toolError("Could not read the event threshold right now. Try again shortly.");
    }
  });

  server.registerTool("set_event_threshold", {
    title: "Set the sales event threshold",
    description: "Admin only: change the monthly sales amount that triggers sales.threshold_reached. Use when a manager wants alerts at a different level. Company identity comes from the verified token.",
    inputSchema: z.object({
      threshold: z.number().finite().nonnegative().max(1_000_000_000_000)
        .describe("Monthly sales total that counts as reaching the target, for example 10000.")
    }).strict(),
    outputSchema: thresholdSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    scopeChallenge: writeScope
  }, async ({ threshold }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (tenant.role !== "admin") return toolError("403 Forbidden: the set_event_threshold tool requires the admin role.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const row = await forTenant(tenant, databaseUrl, async (client) => {
        const result = await client.query<ThresholdRow>(
          `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start, sales_threshold, event_sales_threshold, updated_at)
           VALUES ($1, 'USD', '01-01', 10000, $2, now())
           ON CONFLICT (org_id) DO UPDATE SET
             event_sales_threshold = EXCLUDED.event_sales_threshold,
             updated_at = now()
           RETURNING event_sales_threshold::float8 AS threshold, trim(currency) AS currency`,
          [tenant.orgId, threshold]
        );
        return result.rows[0]!;
      });
      const structured = {
        scope: "verified signed-in company" as const,
        configured: true,
        threshold: Number(row.threshold),
        currency: row.currency
      };
      return {
        content: [{ type: "text" as const, text: `Monthly sales event threshold set to ${structured.threshold} ${structured.currency}.` }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("set_event_threshold failed:", safePostgresErrorSummary(error));
      return toolError("Could not update the event threshold right now. Try again shortly.");
    }
  });

  server.registerTool("dispatch_pending_events", {
    title: "Dispatch pending events",
    description: "Admin only: publish event outbox rows that a failed queue send left unsent, so a committed order's event is not lost. Safe to repeat: event IDs make redelivery harmless. Use when events seem missing.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ queued: z.number().int(), failed: z.number().int() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    scopeChallenge: writeScope
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (tenant.role !== "admin") return toolError("403 Forbidden: the dispatch_pending_events tool requires the admin role.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const result = await dispatchOutboxEvents({ tenant, databaseUrl, queue: eventQueue, deployEnv });
      return {
        content: [{
          type: "text" as const,
          text: `Published ${result.queued} pending event(s); ${result.failed} failed and will be retried by the next sweep.`
        }],
        structuredContent: result
      };
    } catch (error) {
      console.error("dispatch_pending_events failed:", safePostgresErrorSummary(error));
      return toolError("Could not dispatch pending events right now. Try again shortly.");
    }
  });

  const recentEventSchema = z.object({
    eventId: z.string(),
    name: z.enum(EVENT_NAMES),
    timestamp: z.string(),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  });

  server.registerTool("list_recent_events", {
    title: "List recent events",
    description: "Use to show what happened recently in the signed-in company's sales, and as the fallback when the client cannot receive Events. Returns the newest first, with small payloads. Renders as an event feed in MCP Apps clients and as text elsewhere. After a sales.threshold_reached event, call generate_sales_report with that month to start a report task, or get_sales_summary to show the sales chart.",
    inputSchema: z.object({
      name: z.enum(EVENT_NAMES).optional().describe("Only return this event type."),
      limit: z.number().int().min(1).max(50).default(20).describe("Maximum events to return (1 to 50).")
    }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      events: z.array(recentEventSchema),
      count: z.number().int()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["event-feed"] } }
  }, async ({ name, limit }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const rows = await forTenant(tenant, databaseUrl, async (client) => {
        const result = await client.query<{
          event_id: string;
          name: string;
          payload: Record<string, unknown>;
          created_at: Date | string;
        }>(
          `SELECT event_id, name, payload, created_at
           FROM public.event_outbox
           WHERE org_id = $1 AND ($2::text IS NULL OR name = $2)
           ORDER BY created_at DESC
           LIMIT $3`,
          [tenant.orgId, name ?? null, limit]
        );
        return result.rows;
      });

      // Validate each row against the catalog: an unknown name or a nested
      // payload must never reach a client as if it were a known event.
      const events = rows.map((row) => recentEventSchema.parse({
        eventId: row.event_id,
        name: row.name,
        timestamp: new Date(row.created_at).toISOString(),
        data: toEventPayload(row.payload)
      }));
      const structured = { scope: "verified signed-in company" as const, events, count: events.length };
      const lines = events.map((event, index) =>
        `${index + 1}. [${event.timestamp}] ${event.name}: ${JSON.stringify(event.data)}`
      );
      return {
        content: [{
          type: "text" as const,
          text: events.length === 0
            ? "No events recorded for this company yet."
            : `${events.length} recent event(s), newest first:\n${untrusted("event payloads", lines.join("\n"))}`
        }],
        structuredContent: structured
      };
    } catch (error) {
      console.error("list_recent_events failed:", safePostgresErrorSummary(error));
      return toolError("Could not read recent events right now. Try again shortly.");
    }
  });

  server.registerTool("emit_demo_event", {
    title: "Emit a demo event",
    description: "Admin only: write one sample event to the outbox and publish it, so you can see the Events pipeline without creating a real order. Choose order.created, or sales.threshold_reached for the current month. Confirm it arrived with list_recent_events.",
    inputSchema: z.object({
      event: z.enum(EVENT_NAMES).describe("Which sample event to emit.")
    }).strict(),
    outputSchema: z.object({ eventId: z.string(), queued: z.number().int(), failed: z.number().int() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ event }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    if (tenant.role !== "admin") return toolError("403 Forbidden: the emit_demo_event tool requires the admin role.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    try {
      const envelope = makeTenantEnvelope(tenant, crypto.randomUUID());
      const eventId = await forTenant(tenant, databaseUrl, async (client) => {
        const settings = await client.query<{ currency: string; threshold: number }>(
          `SELECT trim(currency) AS currency, event_sales_threshold::float8 AS threshold
           FROM public.company_settings WHERE org_id = $1`,
          [tenant.orgId]
        );
        const currency = settings.rows[0]?.currency ?? "USD";
        const threshold = Number(settings.rows[0]?.threshold ?? 10000);

        const occurrence = event === "order.created"
          ? orderCreatedOccurrence({
              orderId: `DEMO-${Date.now()}`,
              customerId: "demo-customer",
              customerName: "Demo Customer",
              totalAmount: 123.45,
              lineCount: 1,
              orderedAt: new Date().toISOString().slice(0, 10)
            }, { currency })
          : salesThresholdReachedOccurrence({
              orgId: tenant.orgId,
              month: new Date().toISOString().slice(0, 7),
              total: threshold + 1,
              threshold,
              currency
            });

        await insertOutboxEvent(client, envelope, {
          eventId: occurrence.eventId,
          name: occurrence.name,
          payload: occurrence.data
        });
        return occurrence.eventId;
      });

      const dispatched = await dispatchOutboxEvents({ tenant, databaseUrl, queue: eventQueue, deployEnv });
      const text = `Demo event ${eventId} written; ${dispatched.queued} published to the events queue (${dispatched.failed} failed). Confirm it with list_recent_events.`;
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { eventId, queued: dispatched.queued, failed: dispatched.failed }
      };
    } catch (error) {
      console.error("emit_demo_event failed:", safePostgresErrorSummary(error));
      return toolError("Could not emit the demo event right now. Try again shortly.");
    }
  });
}

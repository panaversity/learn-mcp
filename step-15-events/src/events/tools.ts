// Step 15: `list_recent_events` fallback tool. Clients without MCP Events extension support still see events.
// Tenant comes ONLY from the verified token (orgId passed by the caller); no org/user id in tool input.
// Events are company-scoped; only `order.created` + `sales.threshold_reached`. Never cross-company.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { forTenant, type ConnectionFactory } from "../sales/db.js";
import { EVENT_NAMES, type EventName, type EventOccurrence } from "./events.js";
import { listRecentEvents } from "./store.js";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const ListRecentEventsInput = z.object({
  /** Optional filter to one event type. */
  name: z.enum(EVENT_NAMES).optional(),
  /** Max events to return (newest first). */
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

const ListRecentEventsOutput = z.object({ events: z.array(z.unknown()) }).strict();

export interface EventToolsContext {
  /** Tenant-scoped connection factory (from verified token's orgId). */
  connect: ConnectionFactory;
  /** Verified company id from token; never tool input. */
  orgId: string;
}

/**
 * Text fallback for clients that display only `content` and not `structuredContent`:
 * one short line per event with name, eventId, timestamp and payload. Bounded by the tool's limit.
 */
export function formatEventsText(events: readonly EventOccurrence[]): string {
  if (events.length === 0) return "0 event(s).";
  const lines = events.map((e) => {
    const payload = e.data && Object.keys(e.data as Record<string, unknown>).length > 0 ? ` | ${JSON.stringify(e.data)}` : "";
    return `- ${e.name} | ${e.eventId} | ${e.timestamp}${payload}`;
  });
  return `${events.length} event(s), newest first:\n${lines.join("\n")}`;
}

export function registerEventTools(server: McpServer, ctx: EventToolsContext): void {
  server.registerTool("list_recent_events", {
    title: "List recent events",
    description:
      "Return this company's recent events (order.created, sales.threshold_reached), newest first. " +
      "Fallback for clients without the MCP Events extension. Optional `name` filter + `limit`. No tenant id accepted; scoped to the signed-in company.",
    inputSchema: ListRecentEventsInput,
    outputSchema: ListRecentEventsOutput,
    annotations: READ_ONLY,
  }, async (args) => {
    const name = args.name as EventName | undefined;
    const events = await forTenant({ orgId: ctx.orgId, connect: ctx.connect }, (db) =>
      listRecentEvents(db, ctx.orgId, { name, limit: args.limit }),
    );
    return { content: [{ type: "text" as const, text: formatEventsText(events) }], structuredContent: { events } };
  });
}

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./postgres";
import type { ToolTenantContext } from "./tenant";
import { readScope } from "./scopes";
import { WIDGET_URIS } from "./widgets.generated";

const names = ["stock.low", "po.approved", "delivery.received"] as const;
export function registerEventTools(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined): void {
  const eventNameSchema = z.enum(names);
  server.server.registerCapabilities({ extensions: { "io.modelcontextprotocol/events": {} } } as never);
  server.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().optional() }).optional() as never }, async () => ({
    resultType: "complete",
    events: names.map((name) => ({
      name,
      description: name === "stock.low" ? "A product's on-hand stock fell to or below its reorder point." : name === "po.approved" ? "A purchase order was approved." : "A purchase order delivery was received.",
      delivery: ["poll"],
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      payloadSchema: { type: "object", properties: { orgId: { type: "string" }, userId: { type: "string" }, requestId: { type: "string" }, payload: { type: "object" } }, required: ["orgId", "userId", "requestId", "payload"] }
    }))
  }));
  const cursorEncode = (createdAt: string, eventId: string) => btoa(JSON.stringify({ createdAt, eventId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const cursorDecode = (cursor: string): { createdAt: string; eventId: string } | null => {
    try { const raw = JSON.parse(atob(cursor.replace(/-/g, "+").replace(/_/g, "/"))) as { createdAt?: unknown; eventId?: unknown }; return typeof raw.createdAt === "string" && typeof raw.eventId === "string" ? { createdAt: raw.createdAt, eventId: raw.eventId } : null; } catch { return null; }
  };
  server.server.setRequestHandler("events/poll", { params: z.object({ name: eventNameSchema, arguments: z.object({}).strict().default({}), cursor: z.string().nullable().default(null), maxAgeMs: z.number().int().positive().optional(), maxEvents: z.number().int().min(1).max(100).default(25) }).strict() }, async ({ name, cursor, maxEvents, maxAgeMs }) => {
    if (!databaseUrl) throw new Error("Inventory database is not configured.");
    if (cursor === null) {
      const latest = await forTenant(tenant, databaseUrl, async (db) => db.query("SELECT created_at::text,event_id FROM public.event_outbox WHERE org_id=$1 AND name=$2 ORDER BY created_at DESC,event_id DESC LIMIT 1", [tenant.orgId,name]));
      const row = latest.rows[0];
      return { resultType: "complete", events: [], cursor: row ? cursorEncode(String(row.created_at), String(row.event_id)) : cursorEncode(new Date().toISOString(), ""), truncated: false, hasMore: false, nextPollMs: 15000 };
    }
    const decoded = cursorDecode(cursor);
    if (!decoded) throw new Error("Invalid event cursor. Call events/poll again with cursor null to start a new subscription.");
    const cutoff = maxAgeMs === undefined ? null : new Date(Date.now() - maxAgeMs).toISOString();
    const truncated = cutoff !== null && new Date(decoded.createdAt).getTime() < new Date(cutoff).getTime();
    const rows = await forTenant(tenant, databaseUrl, async (db) => {
      const q = await db.query("SELECT event_id,name,payload,user_id,request_id,created_at::text FROM public.event_outbox WHERE org_id=$1 AND name=$2 AND (created_at,event_id)>($3::timestamptz,$4) AND ($6::timestamptz IS NULL OR created_at >= $6::timestamptz) ORDER BY created_at,event_id LIMIT $5", [tenant.orgId,name,decoded.createdAt,decoded.eventId,maxEvents + 1,cutoff]);
      return q.rows;
    });
    const hasMore = rows.length > maxEvents;
    const page = rows.slice(0,maxEvents);
    const events = page.map((row) => ({ eventId: String(row.event_id), name: String(row.name), timestamp: new Date(String(row.created_at)).toISOString(), data: { orgId: tenant.orgId, userId: String(row.user_id), requestId: String(row.request_id), payload: (row.payload ?? {}) as Record<string, unknown> } }));
    const last = page.at(-1);
    const nextCursor = last ? cursorEncode(String(last.created_at), String(last.event_id)) : cursor;
    return { resultType: "complete", events, cursor: nextCursor, truncated, hasMore, nextPollMs: hasMore ? 1000 : 15000 };
  });

  const input = z.object({ after: z.string().datetime().optional(), names: z.array(z.enum(names)).max(3).optional(), limit: z.number().int().min(1).max(100).default(25) }).strict();
  const output = z.object({ events: z.array(z.object({ eventId: z.string(), name: z.enum(names), payload: z.record(z.string(), z.unknown()), createdAt: z.string() })), cursor: z.string().nullable() });
  const handler = async ({ after, names: selected, limit }: z.infer<typeof input>) => {
    if (!databaseUrl) return { content: [{ type: "text" as const, text: "Inventory database is not configured." }], isError: true };
    const result = await forTenant(tenant, databaseUrl, async (db) => {
      const q = await db.query("SELECT event_id,name,payload,created_at::text FROM public.event_outbox WHERE org_id=$1 AND ($2::timestamptz IS NULL OR created_at>$2::timestamptz) AND ($3::text[] IS NULL OR name=ANY($3::text[])) ORDER BY created_at DESC LIMIT $4", [tenant.orgId,after ?? null,selected ?? null,limit]);
      return q.rows.map((r) => ({ eventId: String(r.event_id), name: String(r.name) as typeof names[number], payload: (r.payload ?? {}) as Record<string, unknown>, createdAt: String(r.created_at) }));
    });
    const cursor = result.length ? result[0]!.createdAt : after ?? null;
    return { content: [{ type: "text" as const, text: `Found ${result.length} event(s) for this company.` }], structuredContent: { events: result, cursor } };
  };
  server.registerTool("poll_stock_events", { title: "Poll stock events", description: "Read recent stock.low, po.approved and delivery.received events for the signed-in company. Use the returned cursor as after on the next poll.", inputSchema: input, outputSchema: output, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope, _meta: { ui: { resourceUri: WIDGET_URIS["event-feed"] } } }, handler);
  server.registerTool("subscribe_stock_events", { title: "Subscribe to stock events", description: "Register interest in company stock and purchase-order events. Returns the current event cursor; poll_stock_events can retrieve events after it when push Events are unavailable.", inputSchema: z.object({}).strict(), outputSchema: z.object({ subscribed: z.boolean(), cursor: z.string().nullable(), supportedEvents: z.array(z.enum(names)) }), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope }, async () => {
    if (!databaseUrl) return { content: [{ type: "text" as const, text: "Inventory database is not configured." }], isError: true };
    const q = await forTenant(tenant, databaseUrl, async (db) => db.query("SELECT created_at::text FROM public.event_outbox WHERE org_id=$1 ORDER BY created_at DESC LIMIT 1", [tenant.orgId]));
    const cursor = q.rows[0]?.created_at ? String(q.rows[0].created_at) : null;
    return { content: [{ type: "text" as const, text: "Subscription recorded for this session; poll_stock_events returns the same event stream for clients without push support." }], structuredContent: { subscribed: true, cursor, supportedEvents: [...names] } };
  });
}

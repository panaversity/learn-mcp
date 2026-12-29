import { ProtocolError, ProtocolErrorCode, type CallToolResult, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { makeTenantEnvelope, type ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";
import { readScope, writeScope } from "./scopes";
import { WIDGET_URIS } from "./widgets.generated";

type WorkflowLike = {
  create(input: { id: string; params: unknown }): Promise<unknown>;
  get(id: string): Promise<{ status(): Promise<{ status: string }>; terminate(): Promise<unknown> }>;
};
const periodDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

function supportsTasks(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as { "io.modelcontextprotocol/clientCapabilities"?: { extensions?: Record<string, unknown> } } | undefined;
  return Boolean(envelope?.["io.modelcontextprotocol/clientCapabilities"]?.extensions?.[TASKS_EXTENSION_ID]);
}

function taskResult(value: unknown): CallToolResult {
  return value as CallToolResult;
}

export function registerValuationTools(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined, workflow: WorkflowLike, userState: DurableObjectNamespace): void {
  const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  server.server.registerCapabilities({ extensions: { "io.modelcontextprotocol/tasks": {} } } as never);
  server.registerTool("start_valuation_report", {
    title: "Start stock valuation report",
    description: "Start a durable month-end stock valuation report. Requires manager or owner; use status tools to track the background run. The run carries the verified tenant envelope.",
    inputSchema: z.object({ periodStart: periodDate, periodEnd: periodDate }).strict(),
    outputSchema: z.object({ runId: z.string(), status: z.literal("running"), reportUri: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, scopeChallenge: writeScope,
    _meta: { ui: { resourceUri: WIDGET_URIS.report } }
  }, async ({ periodStart, periodEnd }, ctx) => {
    if (!databaseUrl) return fail("Inventory database is not configured.");
    if (tenant.role !== "manager" && tenant.role !== "owner") return fail("A manager or owner role is required.");
    if (periodStart > periodEnd) return fail("periodStart must be before or equal to periodEnd.");
    const limited = await checkWriteLimit(tenant, userState); if (!limited.allowed) return fail(limited.message);
    const runId = `val_${crypto.randomUUID()}`; const reportUri = `urn:stockroom:valuation:${runId}`;
    try {
      await forTenant(tenant, databaseUrl, async (db) => { await db.query("INSERT INTO public.valuation_reports (org_id,run_id,user_id,request_id,period_start,period_end,report_uri,status) VALUES ($1,$2,$3,$4,$5,$6,$7,'running')", [tenant.orgId,runId,tenant.userId,crypto.randomUUID(),periodStart,periodEnd,reportUri]); });
      await workflow.create({ id: runId, params: { tenant: makeTenantEnvelope(tenant, crypto.randomUUID()), runId, periodStart, periodEnd } });
      if (supportsTasks(ctx)) {
        return taskResult({ resultType: "task", taskId: runId, status: "working", createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString(), ttlMs: null, pollIntervalMs: 3000 });
      }
      return { content: [{ type: "text" as const, text: `Started valuation report ${runId}. Check it with get_valuation_report_status.` }], structuredContent: { runId, status: "running" as const, reportUri } };
    } catch (error) {
      console.error("valuation start failed", safePostgresErrorSummary(error));
      await forTenant(tenant, databaseUrl, async (db) => {
        await db.query("UPDATE public.valuation_reports SET status='failed',refusal_reason='Could not start the workflow.',updated_at=now() WHERE org_id=$1 AND run_id=$2 AND status='running'", [tenant.orgId, runId]);
      }).catch(() => undefined);
      return fail("Could not start the valuation report. Try again shortly.");
    }
  });

  server.registerTool("get_valuation_report_status", {
    title: "Check valuation report",
    description: "Check the state and published summary of a valuation report started by this company.",
    inputSchema: z.object({ runId: z.string().min(1).max(120) }).strict(),
    outputSchema: z.object({ runId: z.string(), status: z.string(), reportUri: z.string(), summary: z.unknown().nullable(), reason: z.string().nullable() }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS.report } }
  }, async ({ runId }) => {
    if (!databaseUrl) return fail("Inventory database is not configured.");
    const row = await forTenant(tenant, databaseUrl, async (db) => { const q = await db.query("SELECT run_id,status,report_uri,summary,refusal_reason FROM public.valuation_reports WHERE org_id=$1 AND run_id=$2", [tenant.orgId,runId]); return q.rows[0] ?? null; });
    if (!row) return fail("Valuation report not found for this company.");
    const result = { runId: String(row.run_id), status: String(row.status), reportUri: String(row.report_uri), summary: row.summary ?? null, reason: row.refusal_reason == null ? null : String(row.refusal_reason) };
    return { content: [{ type: "text" as const, text: `Valuation report ${runId}: ${result.status}.` }], structuredContent: result };
  });

  server.registerTool("list_my_reports", {
    title: "List my valuation reports",
    description: "List valuation reports started by the signed-in user, newest first.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(20) }).strict(),
    outputSchema: z.object({ reports: z.array(z.object({ runId: z.string(), status: z.string(), reportUri: z.string(), periodStart: z.string(), periodEnd: z.string(), createdAt: z.string() })) }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS.report } }
  }, async ({ limit }) => {
    if (!databaseUrl) return fail("Inventory database is not configured.");
    const reports = await forTenant(tenant, databaseUrl, async (db) => { const q = await db.query("SELECT run_id,status,report_uri,period_start,period_end,created_at::text FROM public.valuation_reports WHERE org_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT $3", [tenant.orgId,tenant.userId,limit]); return q.rows.map((r) => ({ runId: String(r.run_id), status: String(r.status), reportUri: String(r.report_uri), periodStart: String(r.period_start), periodEnd: String(r.period_end), createdAt: String(r.created_at) })); });
    return { content: [{ type: "text" as const, text: `${reports.length} valuation report(s).` }], structuredContent: { reports } };
  });

  const taskIdParams = z.object({ taskId: z.string().min(1).max(120) }).strict();
  async function readTask(taskId: string) {
    if (!databaseUrl) throw new ProtocolError(ProtocolErrorCode.InternalError, "Inventory database is not configured.");
    const row = await forTenant(tenant, databaseUrl, async (db) => {
      const q = await db.query("SELECT run_id,user_id,status,summary,refusal_reason,report_uri,created_at::text,updated_at::text FROM public.valuation_reports WHERE org_id=$1 AND run_id=$2", [tenant.orgId, taskId]);
      return q.rows[0] ?? null;
    });
    if (!row) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Valuation task was not found for this company.");
    if (row.user_id !== tenant.userId && tenant.role !== "manager" && tenant.role !== "owner") throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the task owner or a manager can access this task.");
    return row;
  }

  server.server.setRequestHandler("tasks/get", { params: taskIdParams }, async ({ taskId }) => {
    const row = await readTask(taskId);
    let workflowStatus = "unknown";
    try { workflowStatus = (await (await workflow.get(taskId)).status()).status; } catch { /* The report row remains authoritative after Workflow retention. */ }
    const status = row.status === "published" ? "completed" : row.status === "failed" || row.status === "refused" ? "failed" : row.status === "cancelled" ? "cancelled" : workflowStatus === "errored" ? "failed" : "working";
    const response: Record<string, unknown> = { resultType: "complete", taskId, status, statusMessage: status === "completed" ? "Valuation report is ready." : String(row.refusal_reason ?? `Valuation report is ${status}.`), createdAt: new Date(String(row.created_at)).toISOString(), lastUpdatedAt: new Date(String(row.updated_at)).toISOString(), ttlMs: null, pollIntervalMs: 3000 };
    if (status === "completed") response.result = { content: [{ type: "text", text: `Valuation report ${taskId} is ready.` }], structuredContent: { runId: taskId, reportUri: row.report_uri, summary: row.summary } };
    if (status === "failed") response.error = { code: -32603, message: String(row.refusal_reason ?? "Valuation report failed.") };
    return response;
  });

  server.server.setRequestHandler("tasks/result", { params: taskIdParams }, async ({ taskId }) => {
    const row = await readTask(taskId);
    if (row.status !== "published") throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Valuation task has no published result yet.");
    return { content: [{ type: "text", text: `Valuation report ${taskId} is ready.` }], structuredContent: { runId: taskId, reportUri: row.report_uri, summary: row.summary } };
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskIdParams }, async ({ taskId }) => {
    const row = await readTask(taskId);
    if (row.user_id !== tenant.userId && tenant.role !== "manager" && tenant.role !== "owner") throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the task owner or a manager can cancel this task.");
    try { await (await workflow.get(taskId)).terminate(); } catch { /* It may have already finished. */ }
    if (databaseUrl) await forTenant(tenant, databaseUrl, async (db) => { await db.query("UPDATE public.valuation_reports SET status='cancelled',refusal_reason='Cancelled by the user.',updated_at=now() WHERE org_id=$1 AND run_id=$2 AND status='running'", [tenant.orgId, taskId]); });
    return { resultType: "complete" };
  });
}

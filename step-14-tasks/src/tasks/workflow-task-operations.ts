// Step 14: MCP Tasks lifecycle on top of the existing `reports` table + generate_sales_report Workflow.
//
// Operations (all require protocol revision 2026-07-28 + advertised io.modelcontextprotocol/tasks capability,
// all re-check verified company + owner + current D1 membership on EVERY request; identity never from params;
// unknown id / other company / other owner / removed member -> "Task not found." (or cancelled for update);
// terminal states completed/failed/cancelled never change; invalid ids rejected; errors are JSON-RPC):
//   tasks/get      -> DetailedTask (working | input_required | completed+result | failed+error | cancelled)
//   tasks/update   -> answer input_required; same company+user; membership re-checked; removal -> cancelled
//   tasks/cancel   -> cooperative cancellation; terminate Workflow; idempotent on terminal; owned only
//   tasks/result   -> result payload for a completed task (or error); owned only
//   tasks/list     -> caller's own tasks in this company; paginated lightly
//
// Task creation is a separate task-augmented tool (`generate_sales_report` -> CreateTaskResult); see task-creation.ts.
import { PROTOCOL_VERSION_META_KEY, ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createTenantRouter, type RouterEnv, type TenantRouter } from "../tenant/router.js";
import { getCurrentMember, type TenantContext } from "../tenant/tenant.js";
import type { SalesReportParams } from "../workflows/generate-sales-report.js";
import { clientSupportsTasks, TASKS_EXTENSION, CONFIRM_INPUT_KEY, CONFIRM_EVENT_TYPE, cancelledReportUpdate, confirmLargeReportRequest } from "./tasks.js";
import { TaskUpdateParams, taskUpdateDecision } from "./task-update.js";

export const TASK_ID = z.string().min(1).max(200).regex(/^sr_[A-Za-z0-9]+$/);
const TaskParams = z.object({ taskId: TASK_ID }).strict();
const EmptyResult = z.object({}).strict();

const TaskEnvelope = z.object({
  taskId: z.string(),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  statusMessage: z.string().optional(),
  createdAt: z.string(), lastUpdatedAt: z.string(),
  // Step-14 scaffold names ...
  ttlMs: z.number().int().nonnegative().nullable(),
  pollIntervalMs: z.number().int().positive().optional(),
  // ... and official MCP TaskSchema aliases.
  ttl: z.number().int().nonnegative().nullable().optional(),
  pollInterval: z.number().int().positive().optional(),
}).passthrough();

const DetailedTask = z.union([
  TaskEnvelope.extend({ status: z.literal("working") }),
  TaskEnvelope.extend({ status: z.literal("input_required"), inputRequests: z.record(z.string(), z.unknown()) }),
  TaskEnvelope.extend({ status: z.literal("completed"), result: z.record(z.string(), z.unknown()) }),
  TaskEnvelope.extend({ status: z.literal("failed"), error: z.record(z.string(), z.unknown()) }),
  TaskEnvelope.extend({ status: z.literal("cancelled") }),
]);

export type DetailedTaskT = z.infer<typeof DetailedTask>;

interface ReportTaskRow {
  org_id: string; report_id: string; user_id: string; status: string; current_step: string | null;
  summary: Record<string, unknown> | null; refused_reason: string | null;
  created_at: string | Date; updated_at: string | Date;
}
interface TaskEnv extends RouterEnv {
  AUTH_DB: D1Database;
  SALES_REPORT_WORKFLOW: Workflow<SalesReportParams>;
}

interface WorkflowTaskState { status: string; error?: { message?: string } | null; }

const POLL_INTERVAL_MS = 2_000;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const INPUT_REQUIRED_STEP = "input_required";

/** Common task fields shared by all states. Emits both step-14 names and official TaskSchema aliases. */
function common(row: ReportTaskRow) {
  return {
    taskId: row.report_id,
    createdAt: iso(row.created_at),
    lastUpdatedAt: iso(row.updated_at),
    // no automatic expiry for durable report tasks; ttlMs (step-14) == ttl (MCP TaskSchema)
    ttlMs: null as number | null,
    ttl: null as number | null,
    pollIntervalMs: POLL_INTERVAL_MS,
    pollInterval: POLL_INTERVAL_MS,
    ...(row.current_step ? { statusMessage: row.current_step } : {}),
  };
}

/** Map persisted report metadata plus a Workflow snapshot to the 2026 detailed-task shape. */
export function taskDetailsFromWorkflow(row: ReportTaskRow, state: WorkflowTaskState) {
  const c = common(row);

  // Cancellation wins: terminated Workflow OR persisted cancelled row. Terminal.
  if (state.status === "terminated" || row.status === "cancelled") {
    return { ...c, status: "cancelled" as const, statusMessage: row.current_step ?? "cancelled" };
  }
  // Failed: errored Workflow or persisted failed row.
  if (state.status === "errored" || row.status === "failed") {
    return { ...c, status: "failed" as const, error: { code: -32603, message: state.error?.message ?? "Report workflow failed." } };
  }
  // Completed Workflow: result retrieval. Refused is still a completed task with an error result.
  if (state.status === "complete") {
    const result = {
      content: [{ type: "text", text: row.refused_reason ? `Report finished without publishing: ${row.refused_reason}` : `Report ${row.report_id} completed.` }],
      ...(row.summary ? { structuredContent: row.summary } : {}),
      ...(row.refused_reason ? { isError: true } : {}),
    };
    return { ...c, status: "completed" as const, result };
  }
  // input_required: Workflow is waiting on the `confirm-large-report` event (current_step marker).
  if (row.current_step === INPUT_REQUIRED_STEP && !TERMINAL.has(row.status)) {
    const message = row.refused_reason ?? `This report covers more than one year of orders (${c.statusMessage ?? ""}). Confirm to generate it.`;
    return {
      ...c, status: "input_required" as const, statusMessage: INPUT_REQUIRED_STEP,
      inputRequests: { [CONFIRM_INPUT_KEY]: confirmLargeReportRequest(message) },
    };
  }
  // Otherwise working (queued/running/waiting-approval/paused).
  return { ...c, status: "working" as const };
}

/** Build a task envelope from a row WITHOUT a live Workflow snapshot (used by tasks/list). */
export function taskFromRow(row: ReportTaskRow) {
  const c = common(row);
  if (row.status === "cancelled") return { ...c, status: "cancelled" as const };
  if (row.status === "failed") return { ...c, status: "failed" as const, error: { code: -32603, message: "Report workflow failed." } };
  if (row.status === "published" || row.status === "refused") {
    return { ...c, status: "completed" as const, result: { content: [{ type: "text", text: `Report ${row.report_id}.` }], ...(row.summary ? { structuredContent: row.summary } : {}) } };
  }
  if (row.current_step === INPUT_REQUIRED_STEP) {
    return { ...c, status: "input_required" as const, statusMessage: INPUT_REQUIRED_STEP, inputRequests: { [CONFIRM_INPUT_KEY]: confirmLargeReportRequest("Confirm this large report.") } };
  }
  return { ...c, status: "working" as const };
}

export async function requestWorkflowCancellation(instance: { status(): Promise<{ status: string }>; terminate(): Promise<void>; }): Promise<boolean> {
  const state = await instance.status();
  if (["complete", "errored", "terminated"].includes(state.status)) return false;
  await instance.terminate();
  return true;
}

function taskNotFound(): ProtocolError { return new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found."); }
function requireModernTasksRequest(ctx: ServerContext): void {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  if (envelope?.[PROTOCOL_VERSION_META_KEY] !== "2026-07-28") {
    throw new ProtocolError(ProtocolErrorCode.MethodNotFound, "MCP Tasks is available only with protocol revision 2026-07-28.");
  }
  if (!clientSupportsTasks({ clientCapabilities: envelope?.["io.modelcontextprotocol/clientCapabilities"] })) {
    throw new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability, "Missing required client capability.", { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
  }
}
function iso(value: string | Date): string { return value instanceof Date ? value.toISOString() : new Date(value).toISOString(); }

const REPORT_COLS = "org_id, report_id, user_id, status, current_step, summary, refused_reason, created_at, updated_at";

/** RLS-scoped read of ONE task row; does NOT check membership (caller decides). */
async function readOwnedRow(taskId: string, tenant: TenantContext, router: Pick<TenantRouter, "forTenant">): Promise<ReportTaskRow | null> {
  if (!TASK_ID.safeParse(taskId).success) return null;
  const row = await router.forTenant(tenant, async (db) => {
    const result = await db.query(
      `SELECT ${REPORT_COLS} FROM reports
       WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1 AND report_id = $2 AND user_id = $3 LIMIT 1`,
      [tenant.orgId, taskId, tenant.userId],
    );
    return result.rows[0] as ReportTaskRow | undefined;
  });
  if (!row || row.org_id !== tenant.orgId || row.user_id !== tenant.userId) return null;
  return row;
}

/** Re-read current membership from D1; false if not an active member. */
async function isActiveMember(db: D1Database, ctx: Pick<TenantContext, "userId" | "orgId">): Promise<boolean> {
  try { const m = await getCurrentMember(db, ctx); return m.organizationId === ctx.orgId && m.userId === ctx.userId; } catch { return false; }
}

/** Owned task + active member. Unknown / other company / other owner / removed member -> Task not found. */
export async function findOwnedReportTask(
  taskId: string, tenant: TenantContext, env: Pick<TaskEnv, "AUTH_DB">, router: Pick<TenantRouter, "forTenant">,
): Promise<ReportTaskRow> {
  if (!TASK_ID.safeParse(taskId).success) throw taskNotFound();
  const member = await getCurrentMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId }); // throws if removed
  if (member.organizationId !== tenant.orgId || member.userId !== tenant.userId) throw taskNotFound();
  const row = await readOwnedRow(taskId, tenant, router);
  if (!row) throw taskNotFound();
  return row;
}

/**
 * Cancel a task: terminate the Workflow (if still running) + atomically mark the row cancelled.
 * Owned + tenant-scoped. Returns whether the row actually changed. A terminal row (completed/published,
 * failed, refused, already cancelled) is NEVER overwritten by a cancel, even when the Workflow terminates
 * between the read and the write, because the terminal-state predicate is part of the UPDATE.
 */
export type CancelTaskOutcome = "cancelled" | "already_terminal";

export async function cancelTask(
  taskId: string, tenant: TenantContext, env: TaskEnv, router: Pick<TenantRouter, "forTenant">, reason: string,
): Promise<CancelTaskOutcome> {
  try { const instance = await env.SALES_REPORT_WORKFLOW.get(taskId); await requestWorkflowCancellation(instance); } catch { /* nothing to terminate */ }
  const write = cancelledReportUpdate(tenant.orgId, taskId, tenant.userId, reason);
  const applied = await router.forTenant(tenant, async (db) => {
    const res = await db.query(write.sql, write.args);
    return (res.rowCount ?? res.rows.length) > 0;
  });
  return applied ? "cancelled" : "already_terminal";
}

async function workflowStatus(env: TaskEnv, taskId: string): Promise<WorkflowTaskState> {
  try { return await (await env.SALES_REPORT_WORKFLOW.get(taskId)).status(); } catch { return { status: "unknown" }; }
}

/** Re-read the authoritative task state after a cancellation attempt; never forces a status onto a terminal row. */
async function currentTaskState(
  env: TaskEnv, tenant: TenantContext, router: Pick<TenantRouter, "forTenant">, taskId: string, fallback: ReportTaskRow,
): Promise<DetailedTaskT> {
  const after = await readOwnedRow(taskId, tenant, router).catch(() => null);
  return taskDetailsFromWorkflow(after ?? fallback, await workflowStatus(env, taskId)) as DetailedTaskT;
}

/** Registers the modern 2026 Tasks methods with explicit zod schemas on top of reports + Workflow. */
export function registerWorkflowTaskReadCancel(server: import("@modelcontextprotocol/server").McpServer, env: TaskEnv, tenant: TenantContext): void {
  registerWorkflowTasks(server, env, tenant);
}

export function registerWorkflowTasks(server: import("@modelcontextprotocol/server").McpServer, env: TaskEnv, tenant: TenantContext): void {
  const router = createTenantRouter(env);
  const owned = (taskId: string) => findOwnedReportTask(taskId, tenant, env, router);

  // ---------------- tasks/get ----------------
  server.server.setRequestHandler("tasks/get", { params: TaskParams, result: DetailedTask }, async ({ taskId }, ctx) => {
    requireModernTasksRequest(ctx);
    const row = await owned(taskId);
    return taskDetailsFromWorkflow(row, await workflowStatus(env, taskId));
  });

  // ---------------- tasks/update ----------------
  server.server.setRequestHandler("tasks/update", { params: TaskUpdateParams, result: DetailedTask }, async (params, ctx) => {
    requireModernTasksRequest(ctx);
    const { taskId } = params;
    if (!TASK_ID.safeParse(taskId).success) throw taskNotFound();

    // Locate owned row WITHOUT requiring current membership first, so a removed user's task can be CANCELLED.
    const row = await readOwnedRow(taskId, tenant, router);
    if (!row) throw taskNotFound(); // unknown / other company / other owner -> not found

    const current = taskDetailsFromWorkflow(row, await workflowStatus(env, taskId));
    const decision = taskUpdateDecision(current.status, params.inputResponses as Record<string, { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }> | undefined);

    if (decision.kind === "noop") {
      // nothing to apply; return current task unchanged (terminal states never change)
      return current as DetailedTaskT;
    }

    // Authority at run time: membership re-checked in D1 NOW. Removed user -> cancel, don't continue.
    if (!(await isActiveMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId }))) {
      await cancelTask(taskId, tenant, env, router, "Authority lost: user is no longer an active member of the company.");
      // Re-read: if the Workflow finished in the meantime, its terminal result wins over the cancel.
      return await currentTaskState(env, tenant, router, taskId, row);
    }

    if (decision.kind === "cancel") {
      await cancelTask(taskId, tenant, env, router, decision.reason);
      return await currentTaskState(env, tenant, router, taskId, row);
    }

    // confirm: send the CONFIRM event; the Workflow re-checks membership again before doing consequential work.
    const instance = await env.SALES_REPORT_WORKFLOW.get(taskId).catch(() => { throw taskNotFound(); });
    await instance.sendEvent({ type: CONFIRM_EVENT_TYPE, payload: { confirm: true, userId: tenant.userId, orgId: tenant.orgId } });
    await router.forTenant(tenant, async (db) => {
      await db.query(
        `UPDATE reports SET current_step = 'working', updated_at = now()
         WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1 AND report_id = $2 AND user_id = $3`,
        [tenant.orgId, taskId, tenant.userId],
      );
    });
    const after = await readOwnedRow(taskId, tenant, router).catch(() => null);
    return { ...(after ? common(after) : common(row)), status: "working" as const, statusMessage: "working" };
  });

  // ---------------- tasks/cancel ----------------
  server.server.setRequestHandler("tasks/cancel", { params: TaskParams, result: EmptyResult }, async ({ taskId }, ctx) => {
    requireModernTasksRequest(ctx);
    if (!TASK_ID.safeParse(taskId).success) throw taskNotFound();
    const row = await readOwnedRow(taskId, tenant, router);
    if (!row) throw taskNotFound();
    // still must be an active member to cancel (authority at run time); removed member can't act
    if (!(await isActiveMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId }))) throw taskNotFound();
    // cooperative cancellation; idempotent on terminal states (requestWorkflowCancellation no-ops)
    await cancelTask(taskId, tenant, env, router, "Cancelled by caller.");
    return {}; // acknowledgement; completion may race cancellation
  });

  // ---------------- tasks/result ----------------
  server.server.setRequestHandler("tasks/result", { params: TaskParams, result: z.object({}).passthrough() }, async ({ taskId }, ctx) => {
    requireModernTasksRequest(ctx);
    const row = await owned(taskId);
    const t = taskDetailsFromWorkflow(row, await workflowStatus(env, taskId));
    if (t.status === "completed") return t.result as Record<string, unknown>;
    if (t.status === "failed") throw new ProtocolError(ProtocolErrorCode.InternalError, t.error.message ?? "Task failed.");
    if (t.status === "cancelled") throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task was cancelled; no result.");
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Task not complete (status: ${t.status}); no result yet.`);
  });

  // ---------------- tasks/list ----------------
  server.server.setRequestHandler("tasks/list", { params: z.object({}).passthrough(), result: z.object({ tasks: z.array(z.record(z.string(), z.unknown())) }).passthrough() }, async (_params, ctx) => {
    requireModernTasksRequest(ctx);
    if (!(await isActiveMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId }))) throw taskNotFound();
    const rows = await router.forTenant(tenant, async (db) => {
      const res = await db.query(
        `SELECT ${REPORT_COLS} FROM reports WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT 100`, [tenant.orgId, tenant.userId]);
      return res.rows as ReportTaskRow[];
    });
    return { tasks: rows.map(taskFromRow) };
  });
}

export const workflowTaskSchemas = { params: TaskParams, result: DetailedTask, updateParams: TaskUpdateParams };

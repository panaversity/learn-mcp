// Step 14: standard task creation from `tools/call`.
//
// `generate_sales_report` is a task-augmented tool: instead of blocking until the report is built it creates
// the existing generate_sales_report Workflow instance + durable `reports` row and returns a **CreateTaskResult**
// (resultType "task") immediately. The task id == Workflow instance id; check progress with tasks/get, answer
// input_required with tasks/update, cancel with tasks/cancel, fetch output with tasks/result.
//
// Security (same as every other task op): company + user come ONLY from the verified token; current D1 membership
// is re-checked right before creating the run; no org/user id is accepted in input; worker name + id are server-minted.
// The non-task `start_sales_report` tool remains as the FALLBACK for clients without the Tasks extension.
//
// NOTE on SDK 2.4.0: `@modelcontextprotocol/server` ships `CreateTaskResultSchema`/`TaskSchema` wire types but no
// Tasks runtime, so task creation is implemented at the explicit-schema tool level here; emitted shape validates
// against the SDK `CreateTaskResultSchema` (and keeps step-14 flat aliases for the `@deprecated` no-runtime types).
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/tenant.js";
import { getCurrentMember, tenantEnvelope } from "../tenant/tenant.js";
import { createTenantRouter, type RouterEnv } from "../tenant/router.js";
import type { HyperdriveLike, TxQueryable } from "../sales/db.js";
import type { AuthEnv } from "../auth/auth.js";
import type { SalesReportParams } from "../workflows/generate-sales-report.js";
const DEFAULT_PAGE_SIZE = 200; const MAX_PAGE_SIZE = 1000;
import { POLL_INTERVAL_MS, TASK_TTL_MS, clientSupportsTasks } from "./tasks.js";

export interface TaskCreationEnv extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
  SALES_REPORT_WORKFLOW: Workflow<SalesReportParams>;
  [key: string]: unknown;
}

const GenerateSalesReportTaskInput = z.object({
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional()
    .describe("Inclusive start date (UTC). Defaults to one year before periodEnd."),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional()
    .describe("Exclusive end date (UTC). Defaults to today."),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)
    .describe(`Orders per durable read page (1-${MAX_PAGE_SIZE}).`),
}).strict();

export type GenerateSalesReportTaskInput = z.infer<typeof GenerateSalesReportTaskInput>;

export interface McpTask {
  taskId: string; status: "working"; createdAt: string; lastUpdatedAt: string;
  ttlMs: number; ttl: number; pollIntervalMs: number; pollInterval: number; statusMessage?: string;
}

export interface CreateTaskResult {
  resultType: "task";
  taskId: string; status: "working"; createdAt: string; lastUpdatedAt: string;
  ttlMs: number; ttl: number; pollIntervalMs: number; pollInterval: number; statusMessage?: string;
  /** Official MCP TaskSchema wrapper. */
  task: McpTask;
  content: Array<{ type: "text"; text: string }>;
}

function makeTaskId(): string { return `sr_${crypto.randomUUID().replace(/-/g, "")}`; }
export function buildCreateTaskResult(taskId: string, periodStart: string, periodEnd: string, now: string): CreateTaskResult {
  const task: McpTask = { taskId, status: "working", createdAt: now, lastUpdatedAt: now, ttlMs: TASK_TTL_MS, ttl: TASK_TTL_MS, pollIntervalMs: POLL_INTERVAL_MS, pollInterval: POLL_INTERVAL_MS, statusMessage: `queued ${periodStart}..${periodEnd}` };
  return { resultType: "task", ...task, task, content: [{ type: "text", text: `Task ${taskId} created; check progress with tasks/get.` }] };
}
function dayStr(d: Date): string { return d.toISOString().slice(0, 10); }

/** Server-owned id + period resolution; membership re-checked; durable row + Workflow; CreateTaskResult. */
export async function createReportTask(
  env: TaskCreationEnv, tenant: TenantContext, input: GenerateSalesReportTaskInput,
): Promise<CreateTaskResult> {
  // authority at run time: still an active member right now
  const member = await getCurrentMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId });
  if (member.organizationId !== tenant.orgId || member.userId !== tenant.userId) throw new Error("FORBIDDEN: tenant identity mismatch.");

  const periodEnd = input.periodEnd ?? dayStr(new Date());
  let periodStart = input.periodStart;
  if (!periodStart) {
    const d = new Date(`${periodEnd}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() - 1); periodStart = dayStr(d);
  }
  const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
  const taskId = makeTaskId();
  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();

  const params: SalesReportParams = {
    tenant: tenantEnvelope(tenant, requestId),
    reportId: taskId,
    periodStart, periodEnd, pageSize,
    confirmLargeReport: true, // task-based runs pause for `tasks/update` on >1yr reports
  };

  const router = createTenantRouter(env);
  await router.forTenant(tenant, async (db: TxQueryable) => {
    await db.query(
      `INSERT INTO reports (org_id, report_id, user_id, workflow_instance_id, status, period_start, period_end, current_step, updated_at)
       VALUES ($1, $2, $3, $4, 'queued', $5::date, $6::date, 'queued', now())
       ON CONFLICT (org_id, report_id) DO NOTHING`,
      [tenant.orgId, taskId, tenant.userId, taskId, periodStart, periodEnd],
    );
  });
  await env.SALES_REPORT_WORKFLOW.create({ id: taskId, params });

  return buildCreateTaskResult(taskId, periodStart, periodEnd, now);
}

/** What a client without MCP Tasks gets instead of a task: no task row and no Workflow are created. */
export const TASKS_FALLBACK_TEXT =
  "This client did not advertise the MCP Tasks extension (io.modelcontextprotocol/tasks), so no task was created. " +
  "Use start_sales_report instead, then poll get_report_status (and approve_report) for progress.";

/**
 * Per-request Tasks capability check. Uses the request's own `_meta` envelope (the SDK lifts
 * `io.modelcontextprotocol/clientCapabilities` there for protocol revision 2026-07-28), never a global flag or
 * the server's own advertised capabilities: two clients (or two calls) cannot see each other's capabilities.
 * No envelope = legacy/no Tasks.
 */
export function requestSupportsTasks(ctx: Pick<ServerContext, "mcpReq"> | undefined): boolean {
  const envelope = ctx?.mcpReq?.envelope as Record<string, unknown> | undefined;
  return clientSupportsTasks(envelope);
}

export type GenerateSalesReportResponse =
  | CreateTaskResult
  | { content: Array<{ type: "text"; text: string }>; isError?: boolean };

/**
 * Handler body for `generate_sales_report`. A Tasks-capable request gets a CreateTaskResult; every other client
 * gets a plain CallToolResult pointing at the non-task fallback, with NO durable row and NO Workflow started.
 * `createTask` is injectable so the gate is testable without a database.
 */
export async function runGenerateSalesReport(
  env: TaskCreationEnv, tenant: TenantContext, input: GenerateSalesReportTaskInput,
  ctx: Pick<ServerContext, "mcpReq"> | undefined,
  createTask: (env: TaskCreationEnv, tenant: TenantContext, input: GenerateSalesReportTaskInput) => Promise<CreateTaskResult> = createReportTask,
): Promise<GenerateSalesReportResponse> {
  if (!requestSupportsTasks(ctx)) return { content: [{ type: "text", text: TASKS_FALLBACK_TEXT }] };
  return createTask(env, tenant, input);
}

export function registerTaskCreation(server: McpServer, env: TaskCreationEnv, tenant: TenantContext): void {
  server.registerTool("generate_sales_report", {
    title: "Generate sales report (task)",
    description:
      "Task-augmented: create a durable sales-report task for a period and return a task handle immediately " +
      "(CreateTaskResult). Any period: pass periodStart/periodEnd (e.g. the last 30 days), or omit them for the last year. " +
      "Track with tasks/get, answer input_required with tasks/update, cancel with tasks/cancel, " +
      "fetch output with tasks/result. Requires MCP Tasks (io.modelcontextprotocol/tasks). " +
      "If reports cover more than one year, the task pauses at input_required to confirm. " +
      "No organization/user ids accepted. Non-task clients should use start_sales_report.",
    inputSchema: GenerateSalesReportTaskInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input, ctx) => {
    const result = await runGenerateSalesReport(env, tenant, input, ctx);
    return result as unknown as { content: Array<{ type: "text"; text: string }> };
  });
}

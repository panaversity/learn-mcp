import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { getStoredReport, reportRunBelongsToOrg, type ReportSummary } from "./reports";
import type { TenantContext } from "./tenant";

// Hand-rolled against the real io.modelcontextprotocol/tasks v2 wire
// format (confirmed from @modelcontextprotocol/ext-tasks@0.2.3's
// shipped schemas - the installed @modelcontextprotocol/server@2.4.0
// has no server-side runtime for this extension: its own task wire
// types are the OLDER 2025-11-25 vocabulary, explicitly marked
// "@deprecated ... with no SDK runtime; kept importable for
// interoperability only". ext-tasks itself only ships client-side
// code (dist/client, dist/receiver - both bind to an SDK Client, for
// building MCP *clients* that handle tasks, not servers that expose
// them). So there is currently no official server-side package for
// this extension at all; `tasks/get` and `tasks/cancel` below are
// registered as plain custom protocol methods
// (server.server.setRequestHandler), which is the SDK's documented,
// intended extension point for exactly this situation (RequestMethod
// deliberately excludes task methods, see mcp-*.d.mts's
// "type RequestMethod = Exclude<..., TaskRequestMethod>").
//
// Scope: start_sales_report's existing runId IS the taskId - no
// change needed there, since it already returns a handle immediately
// and never blocks on the Workflow finishing. tasks/get and
// tasks/cancel give any Tasks-aware client (Claude, since the
// November 2026 GA) a second, standard way to reach the exact same
// run that get_report_status/approve_report (step 13, kept verbatim)
// already serve as the fallback for clients without Tasks support.
//
// Deliberately NOT implemented: tasks/update and an input_required
// status for the approval step. Per the real schema, input_required
// and its inputRequests/inputResponses exist specifically to relay a
// sampling/elicitation request the TASK ITSELF makes to the client
// mid-run - not an arbitrary external business approval. Our
// approval is a human business decision made through approve_report,
// which every client (Tasks-aware or not) can already call; modeling
// it as input_required would be forcing the wrong protocol semantics
// onto it.

export const TaskStatusV2 = z.enum(["working", "input_required", "completed", "failed", "cancelled"]);

const TaskCommonFields = {
  taskId: z.string(),
  statusMessage: z.string().optional(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().nullable(),
};

export const DetailedTaskSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("working"), ...TaskCommonFields }),
  z.object({
    status: z.literal("completed"),
    result: z.record(z.string(), z.unknown()),
    ...TaskCommonFields,
  }),
  z.object({
    status: z.literal("failed"),
    error: z.object({ code: z.number(), message: z.string() }),
    ...TaskCommonFields,
  }),
  z.object({ status: z.literal("cancelled"), ...TaskCommonFields }),
]);

export type DetailedTask = z.infer<typeof DetailedTaskSchema>;

export const GetTaskRequestParams = z.object({ taskId: z.string().min(1) });
export const CancelTaskRequestParams = z.object({ taskId: z.string().min(1) });

export class TaskNotFoundError extends Error {}

interface ReportResult {
  runId: string;
  year: number;
  orderCount: number;
  monthly: ReportSummary["monthly"];
  topProducts: ReportSummary["topProducts"];
  topCustomers: ReportSummary["topCustomers"];
  approved: boolean;
  published: boolean;
}

// Every mapping branch keeps the real Cloudflare status visible in
// statusMessage, rather than collapsing queued/running/waiting/paused/
// etc. into a bare "working" with no detail - the v2 status enum has
// no "waiting for approval" state of its own (only the five listed
// above), so statusMessage is the one honest place left to say what's
// actually happening.
export async function loadDetailedTask(ctx: TenantContext, taskId: string): Promise<DetailedTask> {
  const belongs = await forTenant(ctx, (client) => reportRunBelongsToOrg(client, ctx.orgId, taskId));
  if (!belongs) {
    throw new TaskNotFoundError(`No task with ID "${taskId}" for your company.`);
  }

  const instance = await env.GENERATE_SALES_REPORT.get(taskId);
  const { status: workflowStatus, error } = await instance.status();
  const stored = await forTenant(ctx, (client) => getStoredReport(client, ctx.orgId, taskId));
  const createdAt = stored?.createdAt ?? new Date().toISOString();
  const common = { taskId, createdAt, lastUpdatedAt: createdAt, ttlMs: null };

  if (workflowStatus === "complete" && stored?.summary) {
    const result: ReportResult = {
      runId: taskId,
      year: stored.year,
      orderCount: stored.summary.orderCount,
      monthly: stored.summary.monthly,
      topProducts: stored.summary.topProducts,
      topCustomers: stored.summary.topCustomers,
      approved: stored.approved,
      published: stored.published,
    };
    return { status: "completed", result: result as unknown as Record<string, unknown>, ...common };
  }

  if (workflowStatus === "errored") {
    return {
      status: "failed",
      error: { code: -32000, message: error?.message ?? "Report generation failed." },
      ...common,
    };
  }

  if (workflowStatus === "terminated") {
    return { status: "cancelled", ...common };
  }

  const statusMessage =
    workflowStatus === "waiting"
      ? "Report computed, waiting for approve_report."
      : `Workflow status: ${workflowStatus}.`;
  return { status: "working", statusMessage, ...common };
}

// Cancelling a task that's already finished is a no-op, not an error -
// the same "approving twice has no effect" idempotency approve_report
// already follows. Only a cancellable instance (not already errored,
// terminated or complete - WorkflowInstance.terminate()'s own
// documented restriction) is actually terminated.
export async function cancelTask(ctx: TenantContext, taskId: string): Promise<DetailedTask> {
  const belongs = await forTenant(ctx, (client) => reportRunBelongsToOrg(client, ctx.orgId, taskId));
  if (!belongs) {
    throw new TaskNotFoundError(`No task with ID "${taskId}" for your company.`);
  }

  const instance = await env.GENERATE_SALES_REPORT.get(taskId);
  const { status: workflowStatus } = await instance.status();
  if (workflowStatus !== "errored" && workflowStatus !== "terminated" && workflowStatus !== "complete") {
    await instance.terminate();
  }
  return loadDetailedTask(ctx, taskId);
}

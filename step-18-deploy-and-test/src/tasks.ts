import {
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type McpServer,
  type ServerContext
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { buildReportView, cleanReason, currentStepLabel, type ReportRow } from "./report-view";
import { SALES_REPORT_CONFIRM_EVENT_TYPE, monthsInPeriod } from "./sales-report";
import type { ToolTenantContext } from "./tenant";
import { untrusted } from "./untrusted";

/** The MCP Tasks extension (beta): a tool call may return a handle the client tracks. */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

/** The key of the size-confirmation request inside inputRequests/inputResponses. */
export const SIZE_CONFIRMATION_KEY = "confirm-report-size";

/** The Workflow moves at human pace; a few seconds between polls is plenty. */
const TASK_POLL_INTERVAL_MS = 3000;

/** The per-request envelope, narrowed to the client capabilities we read. */
type EnvelopeWithCapabilities = {
  "io.modelcontextprotocol/clientCapabilities"?: {
    extensions?: Record<string, unknown>;
  };
};

/**
 * True when this request's client declared the Tasks extension. The server
 * must never return a task to a client that did not declare support.
 */
export function clientSupportsTasks(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as EnvelopeWithCapabilities | undefined;
  return Boolean(envelope?.["io.modelcontextprotocol/clientCapabilities"]?.extensions?.[TASKS_EXTENSION_ID]);
}

/** The task handle a task-based tool returns instead of a normal result. */
export type TaskHandle = {
  resultType: "task";
  taskId: string;
  status: "working";
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs: number;
};

export function taskHandle(taskId: string, createdAt: Date): TaskHandle {
  const at = createdAt.toISOString();
  return {
    resultType: "task",
    taskId,
    status: "working",
    createdAt: at,
    lastUpdatedAt: at,
    ttlMs: null,
    pollIntervalMs: TASK_POLL_INTERVAL_MS
  };
}

/**
 * The SDK's tool callback type only knows CallToolResult and InputRequiredResult,
 * while the Tasks extension adds `resultType: "task"` to the same tools/call
 * result vocabulary. The SDK forwards an unknown resultType verbatim (it is the
 * handler author's responsibility), so this one cast is that seam.
 */
export function asToolResult(handle: TaskHandle): CallToolResult {
  return handle as unknown as CallToolResult;
}

/**
 * The elicitation form a waiting task shows: the period it covers and a
 * single confirm toggle. The answer comes back through tasks/update.
 */
export function sizeConfirmationRequest(report: ReportRow) {
  const from = report.period_start?.slice(0, 7) ?? null;
  const to = report.period_end?.slice(0, 7) ?? null;
  const months = from && to ? monthsInPeriod(from, to) : null;
  const span = months ? `${months} months (${from} to ${to})` : "more than a year";
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `This report covers ${span} of orders. Run it anyway?`,
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Run the report",
            description: "Confirm that the report should be built over this whole period."
          }
        },
        required: ["confirm"]
      }
    }
  };
}

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

export type TaskState = {
  status: TaskStatus;
  statusMessage: string;
  error?: { code: number; message: string };
  inputRequests?: Record<string, unknown>;
};

/**
 * Map the durable report row and the Workflow instance's status to the
 * task's status. The instance's terminal states win, because the row is
 * updated at the end of a run and can lag it.
 */
export function mapReportToTask(
  report: ReportRow,
  instanceStatus: string,
  instanceError: { name: string; message: string } | null
): TaskState {
  if (instanceStatus === "errored") {
    const reason = instanceError?.message ?? "The report job failed.";
    return { status: "failed", statusMessage: reason, error: { code: -32603, message: reason } };
  }
  if (report.status === "cancelled") {
    return { status: "cancelled", statusMessage: report.refusal_reason ?? "The task was cancelled." };
  }
  if (instanceStatus === "terminated") {
    return { status: "cancelled", statusMessage: "The report job was stopped before it finished." };
  }
  switch (report.status) {
    case "published":
      return { status: "completed", statusMessage: "The report was published." };
    case "refused": {
      const reason = report.refusal_reason ?? "The report was refused.";
      return { status: "failed", statusMessage: reason, error: { code: -32603, message: reason } };
    }
    case "expired":
      return { status: "failed", statusMessage: "The approval window expired.", error: { code: -32603, message: "The approval window expired." } };
    case "awaiting_confirmation":
      // The row is the source of truth: the instance may still say "running"
      // while it waits on the event, so the saved status decides.
      return {
        status: "input_required",
        statusMessage: "Waiting for the user to confirm the report's size.",
        inputRequests: { [SIZE_CONFIRMATION_KEY]: sizeConfirmationRequest(report) }
      };
    default:
      return { status: "working", statusMessage: currentStepLabel(report.status, instanceStatus) };
  }
}

/** The row plus the fields the task state reports. */
type TaskReportRow = ReportRow & {
  user_id: string;
  created_at: Date | string;
  updated_at: Date | string;
};

function toIso(value: Date | string): string {
  return new Date(value).toISOString();
}

const taskIdParamsSchema = z.looseObject({
  taskId: z.string().trim().min(1).max(100)
});

// An elicitation answer as the wire allows it: an action and flat content
// values. Bounded so a client cannot smuggle a huge or nested object through.
const elicitResponseSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)])).optional()
}).strict();

const taskUpdateParamsSchema = z.looseObject({
  taskId: z.string().trim().min(1).max(100),
  inputResponses: z.record(z.string(), elicitResponseSchema)
    .refine((responses) => Object.keys(responses).length <= 10, "At most 10 input responses are allowed.")
    .optional()
});

const taskGetResultSchema = z.looseObject({
  resultType: z.literal("complete"),
  taskId: z.string(),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  statusMessage: z.string().optional(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().nullable(),
  pollIntervalMs: z.number().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
  inputRequests: z.record(z.string(), z.unknown()).optional()
});

const taskAckResultSchema = z.looseObject({
  resultType: z.literal("complete")
});

/** The client's answer to one embedded elicitation request. */
const elicitResultSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.unknown()).optional()
});

function taskNotFound(taskId: string): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, `Task ${taskId} was not found.`);
}

/**
 * Register the Tasks extension: advertise it, and serve tasks/get,
 * tasks/update and tasks/cancel from the durable state behind each task
 * (the report row plus the Workflow instance).
 */
export function registerTasks(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  salesReportWorkflow: Workflow,
  authDb: D1Database
): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });

  /** The caller's company is the only scope a task is ever read in. */
  async function readTaskRow(taskId: string): Promise<TaskReportRow | null> {
    if (!databaseUrl) {
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The sales database is not configured for this Worker.");
    }
    try {
      return await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<TaskReportRow>(
          `SELECT run_id, user_id, year, status, summary, refusal_reason, approved_by,
                  period_start, period_end, pages_read, orders_read, created_at, updated_at
           FROM public.sales_reports
           WHERE org_id = $1 AND run_id = $2`,
          [tenant.orgId, taskId]
        );
        return rows[0] ?? null;
      });
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      console.error("task lookup failed:", safePostgresErrorSummary(error));
      throw new ProtocolError(ProtocolErrorCode.InternalError, "Could not read the task right now. Try again shortly.");
    }
  }

  /** The starter's current membership, re-read from the database, never a cached role. */
  async function starterIsMember(userId: string): Promise<boolean> {
    const membership = await authDb
      .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
      .bind(tenant.orgId, userId)
      .first<{ role: string }>();
    return Boolean(membership);
  }

  server.server.setRequestHandler(
    "tasks/get",
    { params: taskIdParamsSchema, result: taskGetResultSchema },
    async (params) => {
      const report = await readTaskRow(params.taskId);
      if (!report) throw taskNotFound(params.taskId);

      let instanceStatus = "unknown";
      let instanceError: { name: string; message: string } | null = null;
      try {
        const instance = await salesReportWorkflow.get(report.run_id);
        const status = await instance.status();
        instanceStatus = status.status;
        if (status.error) instanceError = { name: status.error.name, message: cleanReason(status.error.message) };
      } catch {
        // Finished instances are removed after their retention; the row still answers.
      }

      // Authority at run time: a task paused for its starter's answer is
      // useless once that user is gone, so it is cancelled instead of hanging.
      let effective = report;
      const instanceFinished = ["terminated", "complete", "errored"].includes(instanceStatus);
      if (report.status === "awaiting_confirmation" && !instanceFinished && !(await starterIsMember(report.user_id))) {
        const reason = "The user who started the task is no longer a member of this company.";
        try {
          const instance = await salesReportWorkflow.get(report.run_id);
          await instance.terminate();
        } catch {
          // Already gone.
        }
        if (databaseUrl) {
          await forTenant(tenant, databaseUrl, async (client) => {
            await client.query(
              `UPDATE public.sales_reports
               SET status = 'cancelled', refusal_reason = $3, updated_at = now()
               WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_confirmation'`,
              [tenant.orgId, report.run_id, reason]
            );
          }).catch((error: unknown) => console.error("task cancellation failed:", safePostgresErrorSummary(error)));
        }
        effective = { ...report, status: "cancelled", refusal_reason: reason };
        instanceStatus = "terminated";
      }

      const state = mapReportToTask(effective, instanceStatus, instanceError);
      const base = {
        resultType: "complete" as const,
        taskId: report.run_id,
        status: state.status,
        statusMessage: state.statusMessage,
        createdAt: toIso(report.created_at),
        lastUpdatedAt: toIso(report.updated_at),
        ttlMs: null,
        pollIntervalMs: TASK_POLL_INTERVAL_MS
      };

      if (state.status === "completed") {
        const view = buildReportView(effective, instanceStatus, instanceError);
        return {
          ...base,
          result: {
            content: [{ type: "text", text: untrusted("sales report", view.lines.join("\n")) }],
            structuredContent: view.structured
          }
        };
      }
      if (state.status === "failed") return { ...base, error: state.error };
      if (state.status === "input_required") return { ...base, inputRequests: state.inputRequests };
      return base;
    }
  );

  server.server.setRequestHandler(
    "tasks/update",
    { params: taskUpdateParamsSchema, result: taskAckResultSchema },
    async (params, ctx) => {
      const report = await readTaskRow(params.taskId);
      if (!report) throw taskNotFound(params.taskId);

      // The answer must come from the same company (the row lookup) and the
      // same user who started the task, and that user must still be a member.
      if (report.user_id !== tenant.userId) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the user who started this task can answer it.");
      }
      if (!(await starterIsMember(tenant.userId))) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "You are no longer a member of this company.");
      }

      // The SDK lifts inputResponses out of the params into the request
      // context, so read it there and keep the params as a fallback.
      const responses = ctx.mcpReq.inputResponses ?? params.inputResponses;
      const raw = responses?.[SIZE_CONFIRMATION_KEY];
      // Unknown keys, or a task that is no longer waiting, are ignored.
      if (raw === undefined || report.status !== "awaiting_confirmation") {
        return { resultType: "complete" as const };
      }

      const parsed = elicitResultSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid input response for the size confirmation.");
      }
      const confirmed = parsed.data.action === "accept" && parsed.data.content?.["confirm"] === true;
      const reason = confirmed
        ? undefined
        : parsed.data.action === "accept"
          ? "The user did not confirm the report."
          : parsed.data.action === "decline"
            ? "The user declined the report."
            : "The user cancelled the report confirmation.";

      try {
        const instance = await salesReportWorkflow.get(report.run_id);
        await instance.sendEvent({
          type: SALES_REPORT_CONFIRM_EVENT_TYPE,
          payload: { responderId: tenant.userId, confirmed, ...(reason ? { reason } : {}) }
        });
      } catch (error) {
        console.error("tasks/update failed:", safePostgresErrorSummary(error));
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The task is no longer running, so the answer could not be delivered.");
      }
      return { resultType: "complete" as const };
    }
  );

  server.server.setRequestHandler(
    "tasks/cancel",
    { params: taskIdParamsSchema, result: taskAckResultSchema },
    async (params) => {
      const report = await readTaskRow(params.taskId);
      if (!report) throw taskNotFound(params.taskId);

      // Within the company, only the starter or an admin may stop the work.
      if (report.user_id !== tenant.userId && tenant.role !== "admin") {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the user who started this task or a company admin can cancel it.");
      }

      // Cancellation is cooperative: stop the Workflow run when it is still going.
      let instanceStatus = "unknown";
      try {
        const instance = await salesReportWorkflow.get(report.run_id);
        instanceStatus = (await instance.status()).status;
        if (!["terminated", "complete", "errored"].includes(instanceStatus)) {
          await instance.terminate();
          instanceStatus = "terminated";
        }
      } catch {
        // The instance is already gone; the row still records the outcome.
      }

      if (instanceStatus === "terminated" && databaseUrl) {
        await forTenant(tenant, databaseUrl, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'cancelled', refusal_reason = 'Cancelled by the user.', updated_at = now()
             WHERE org_id = $1 AND run_id = $2 AND status NOT IN ('published', 'refused', 'expired')`,
            [tenant.orgId, report.run_id]
          );
        }).catch((error: unknown) => console.error("task cancellation record failed:", safePostgresErrorSummary(error)));
      }

      return { resultType: "complete" as const };
    }
  );
}

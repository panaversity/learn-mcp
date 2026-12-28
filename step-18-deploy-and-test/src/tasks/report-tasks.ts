import { withSpan } from "../observability/spans";
import { ProtocolError, ProtocolErrorCode, type CallToolResult, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { assertScope, SCOPE } from "../auth/scopes";
import { forTenant } from "../db/tenant";
import type { SalesReport } from "../reports/aggregate";
import { CONFIRM_EVENT, REPORT_PARAMS_VERSION, type ConfirmEvent } from "../reports/params";
import { cancelReport, closeConfirmation, isoUtc, ORDERS_PER_PAGE, type InputRequest, type ReportStage, type ReportStatus } from "../reports/store";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { summarize } from "../tools/get-report-status";
import {
  cancelTaskParams,
  getTaskParams,
  POLL_INTERVAL_MS,
  TASK_TTL_MS,
  TASKS_EXTENSION,
  taskNotFound,
  updateTaskParams,
  type CreateTaskResult,
  type DetailedTask,
  type InputRequests,
  type Task,
} from "./protocol";

/**
 * Step 14: sales reports as MCP tasks.
 *
 * ONE TASK = ONE REPORT = ONE WORKFLOW RUN. The taskId is the report_id, which
 * is also the Workflow instance id (src/reports/start.ts). So any copy of this
 * stateless Worker can answer for any task: it reads the report's row in Neon,
 * the source of truth, which outlives the Workflow run (Cloudflare forgets a
 * finished run after a few days; the report stays).
 *
 * OWNERSHIP. A task belongs to the company AND the user who started it. Every
 * tasks/get, tasks/update and tasks/cancel looks it up as "this company's
 * report (org_id plus row-level security) that THIS user started", so another
 * company's taskId, a colleague's or a guessed one all find nothing and get
 * the same "Task not found". (Admins can still see colleagues' reports with
 * get_report_status; a task is its starter's.)
 *
 * WHEN THE TASK ENDS. The task is "build the report". It completes when the
 * report is built and saved, with the report's summary as its result.
 * Approving and publishing it is a separate step by an admin (approve_report),
 * which can come days later, so it isn't part of the task: once completed, a
 * task never changes again, as the spec requires.
 *
 *   report status (stage)              task status
 *   running                            working, with progress in statusMessage
 *   running (awaiting_confirmation)    input_required, with the size form
 *   awaiting_approval, published       completed, the report as the result
 *   expired (after being built)        completed, the report as the result
 *   refused, failed (not built)        completed, isError: true with the reason
 *   cancelled                          cancelled, with the reason
 *
 * Why not "failed" for a refused or failed report? In the Tasks spec "failed"
 * means a protocol (JSON-RPC) error. A report that couldn't be built is a tool
 * error the model should read and act on, so it is completed with isError.
 */

type Row = {
  report_id: string;
  period_from: string;
  period_to: string;
  status: ReportStatus;
  stage: ReportStage;
  pages_read: number;
  pages_total: number | null;
  orders_total: number | null;
  input_request: InputRequest | null;
  status_reason: string | null;
  result: SalesReport | null;
  created_at: string;
  last_updated_at: string;
};

/** Advertises the extension in server/discover and answers tasks/get, tasks/update and tasks/cancel for this request's caller. */
export function registerReportTasks(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  // An empty object means "supported, no settings". It is merged with the
  // other capabilities (the skills extension adds its own entry).
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  // The SDK has no built-in tasks/* handlers, so we register our own, each
  // with a Zod schema for its params (the "custom method" form of setRequestHandler).
  server.server.setRequestHandler("tasks/get", { params: getTaskParams }, async ({ taskId }) => {
    const row = await loadRow(databaseUrl, tenant, taskId);
    if (!row) throw taskNotFound();
    return taskFromRow(row);
  });

  /**
   * tasks/update: the answer to the size question. Checked here (the task is
   * this company's and this user's) AND again in the Workflow, right before it
   * reads anything (the same user, still a member). The answer reaches the
   * waiting run as an event carrying the responder's envelope from THIS
   * request's verified token. An answer to a question that isn't open is
   * ignored, as the spec asks.
   */
  server.server.setRequestHandler("tasks/update", { params: updateTaskParams }, async ({ taskId }, ctx) => {
    // Step 16: answering a task's question changes what it does, so it needs write.
    assertScope(ctx, SCOPE.write, "tasks/update");
    const row = await loadRow(databaseUrl, tenant, taskId);
    if (!row) throw taskNotFound();
    const open = row.status === "running" && row.stage === "awaiting_confirmation" ? row.input_request : null;
    if (!open) return {};
    // The SDK lifts inputResponses out of the params (it uses the same field
    // for its own multi-round-trip calls) and hands them over here. Answers
    // that don't look like a response at all are listed as dropped instead.
    const response = ctx.mcpReq.inputResponses?.[open.key];
    const dropped = ctx.mcpReq.droppedInputResponseKeys?.includes(open.key) ?? false;
    if (response === undefined && !dropped) return {};

    const answer = elicitResultSchema.safeParse(response);
    if (!answer.success) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses["${open.key}"] must be the form's answer: {"action": "accept" | "decline" | "cancel", "content": {"confirm": true | false}}.`);
    }
    const payload: ConfirmEvent = {
      v: REPORT_PARAMS_VERSION,
      key: open.key as ConfirmEvent["key"],
      // Yes only if the user accepted the form AND ticked the box.
      confirmed: answer.data.action === "accept" && answer.data.content?.confirm === true,
      responder: tenantEnvelope(tenant),
    };
    // Event first, then close the question: if sending fails, the question
    // stays open and the client can answer again.
    await withSpan("workflow.sendEvent confirm", { "workflow.instance_id": taskId, "stockroom.org_id": tenant.orgId }, async () =>
      (await workflow.get(taskId)).sendEvent({ type: CONFIRM_EVENT, payload }),
    );
    await forTenant({ tenant, databaseUrl }, (db) => closeConfirmation(db, tenant.orgId, taskId));
    console.log(JSON.stringify({ event: "report_answered", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: taskId, confirmed: payload.confirmed }));
    return {};
  });

  /**
   * tasks/cancel: marks the report cancelled, then terminates its Workflow
   * run. In that order: the report row is the truth, and once it says
   * cancelled, any step of the run that still gets to write finds nothing to
   * change (every write is "where status = 'running'"). A report that finished
   * meanwhile is a completed task and stays one; cancelling it does nothing.
   */
  server.server.setRequestHandler("tasks/cancel", { params: cancelTaskParams }, async ({ taskId }, ctx) => {
    assertScope(ctx, SCOPE.write, "tasks/cancel"); // Step 16: cancelling is a change.
    const row = await loadRow(databaseUrl, tenant, taskId);
    if (!row) throw taskNotFound();
    if (row.status !== "running") return {};
    const cancelled = await forTenant({ tenant, databaseUrl }, (db) => cancelReport(db, tenant.orgId, taskId, "Cancelled at your request before it was finished."));
    if (!cancelled) return {};
    try {
      await withSpan("workflow.terminate", { "workflow.instance_id": taskId, "stockroom.org_id": tenant.orgId }, async () => (await workflow.get(taskId)).terminate());
    } catch (error) {
      // The run had already ended (or Cloudflare forgot it): nothing left to stop.
      console.warn(JSON.stringify({ event: "report_terminate_failed", org_id: tenant.orgId, report_id: taskId, code: error instanceof Error ? error.name : "unknown" }));
    }
    console.log(JSON.stringify({ event: "report_cancelled", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: taskId, by: "tasks/cancel" }));
    return {};
  });
}

/** An elicitation answer, as the client sends it in inputResponses. */
const elicitResultSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ confirm: z.boolean().optional() }).optional(),
});

/** This caller's task, or null if there is no such task for them (never a hint about whose it is). */
export async function loadReportTask(databaseUrl: string, tenant: TenantContext, taskId: string): Promise<DetailedTask | null> {
  const row = await loadRow(databaseUrl, tenant, taskId);
  return row ? taskFromRow(row) : null;
}

async function loadRow(databaseUrl: string, tenant: TenantContext, taskId: string): Promise<Row | undefined> {
  // Not a UUID: it can't be one of ours. Checked here so Postgres never sees it.
  if (!z.uuid().safeParse(taskId).success) return undefined;
  return forTenant(
    { tenant, databaseUrl },
    async (db) =>
      (
        await db.query<Row>(
          `select report_id::text, period_from::text, period_to::text, status, stage, pages_read, pages_total, orders_total,
                  input_request, status_reason, result,
                  ${isoUtc("created_at")} as created_at, ${isoUtc("updated_at")} as last_updated_at
           from reports
           where org_id = $1 and report_id = $2::uuid and started_by = $3`,
          [tenant.orgId, taskId, tenant.userId],
        )
      ).rows[0],
    { readOnly: true },
  );
}

/** The task handle a tools/call answers with, right after the report was recorded and its run started. */
export function createdTask(reportId: string, createdAt: string): CreateTaskResult {
  return {
    resultType: "task",
    taskId: reportId,
    status: "working",
    statusMessage: "Report started; it is usually built within a minute.",
    createdAt,
    lastUpdatedAt: createdAt,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
}

/** Maps a report row to its task (see the table at the top). Pure, so it is tested without a database. */
export function taskFromRow(r: Row): DetailedTask {
  const base: Omit<Task, "status"> = { taskId: r.report_id, createdAt: r.created_at, lastUpdatedAt: r.last_updated_at, ttlMs: TASK_TTL_MS };
  if (r.status === "running" && r.stage === "awaiting_confirmation" && r.input_request) {
    return {
      ...base,
      status: "input_required",
      statusMessage: "Waiting for you to confirm the size of this report.",
      pollIntervalMs: POLL_INTERVAL_MS,
      inputRequests: confirmationRequest(r, r.input_request),
    };
  }
  if (r.status === "running") {
    return { ...base, status: "working", statusMessage: progressMessage(r), pollIntervalMs: POLL_INTERVAL_MS };
  }
  if (r.status === "cancelled") {
    return { ...base, status: "cancelled", statusMessage: r.status_reason ?? "Cancelled." };
  }
  if (r.result) return { ...base, status: "completed", statusMessage: "The report is built.", result: reportResult(r, r.result) };
  const reason = r.status_reason ?? "The report couldn't be built.";
  return {
    ...base,
    status: "completed",
    statusMessage: reason,
    result: { isError: true, content: [{ type: "text", text: `Sales report ${r.report_id} (${r.period_from} to ${r.period_to}) was not built. ${reason}` }] },
  };
}

/**
 * The size question, as a standard elicitation form (the same request a
 * server would send with elicitation/create). It states the size in the
 * message, and asks for one yes/no field, off by default.
 */
function confirmationRequest(r: Row, q: InputRequest): InputRequests {
  return {
    [q.key]: {
      method: "elicitation/create",
      params: {
        mode: "form",
        message:
          `This sales report covers ${q.months} months (${r.period_from} to ${r.period_to}), more than a year: ` +
          `${q.orders.toLocaleString("en-US")} orders in ${q.pages} page${q.pages === 1 ? "" : "s"} of ${ORDERS_PER_PAGE}. Build it?`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: { type: "boolean", title: "Build this report", description: `Read all ${q.orders.toLocaleString("en-US")} orders and build the ${q.months}-month report.`, default: false },
          },
          required: ["confirm"],
        },
      },
    },
  };
}

/** Where a running report is, in words: the task's progress. */
function progressMessage(r: Row): string {
  switch (r.stage) {
    case "queued":
      return "Waiting to start.";
    case "checking":
      return "Checking that you may run this report, and how big it is.";
    case "reading": {
      const of = r.pages_total ? ` of ${r.pages_total}` : "";
      const orders = r.orders_total !== null ? ` (${r.orders_total.toLocaleString("en-US")} orders)` : "";
      return `Reading orders: page ${r.pages_read}${of} done${orders}.`;
    }
    default:
      return "Adding up the totals.";
  }
}

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The task's result: the same short summary get_report_status gives, as text
 * for the model and structuredContent for widgets. It says nothing about the
 * report's approval, which changes later, so the result stays the same once
 * the task has completed.
 */
function reportResult(r: Row, report: SalesReport): CallToolResult {
  const s = summarize(report);
  const text =
    `Sales report ${r.report_id} for ${r.period_from} to ${r.period_to} is built. ` +
    `Revenue ${money(s.totals.revenue)} from ${s.totals.orders} orders (${s.totals.units} units)` +
    (s.best_month ? `; best month ${s.best_month.month} (${money(s.best_month.revenue)})` : "") +
    (s.top_products.length ? `; top products ${s.top_products.map((p) => `${p.label} (${money(p.revenue)})`).join(", ")}` : "") +
    (s.top_customers.length ? `; top customers ${s.top_customers.map((c) => `${c.label} (${money(c.revenue)})`).join(", ")}` : "") +
    ". A company admin approves it with approve_report before it is published; get_report_status shows whether that has happened.";
  return {
    content: [{ type: "text", text }],
    structuredContent: { report_id: r.report_id, period: { from: r.period_from, to: r.period_to }, summary: s },
  };
}

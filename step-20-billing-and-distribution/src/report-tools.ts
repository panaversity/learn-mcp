import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCompanyBilling } from "./billing";
import { confirmDestructiveAction, type ConfirmationCodec, type ConfirmationOutcome } from "./confirmations";
import { billingPeriod, toolUnitCost } from "./org-billing";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { readScope, writeScope } from "./scopes";
import { untrusted } from "./untrusted";
import { makeTenantEnvelope, type ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";
import { YEAR_SCHEMA } from "./sales-queries";
import {
  REPORT_STATUSES,
  SALES_REPORT_EVENT_TYPE,
  periodEndDate,
  periodStartDate,
  reportApprovalEventSchema,
  reportPeriodInputSchema,
  salesReportParamsSchema
} from "./sales-report";
import { buildReportView, cleanReason, type ReportRow } from "./report-view";
import { asToolResult, clientSupportsTasks, taskHandle } from "./tasks";
import { withSpan } from "./telemetry";
import { WIDGET_URIS } from "./widgets.generated";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function registerReportTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  salesReportWorkflow: Workflow,
  userState: DurableObjectNamespace,
  confirmations: ConfirmationCodec,
  usageLimitEnabled: boolean
): void {
  /**
   * Confirm before an action that consumes a large share of the company's
   * monthly allowance, such as a year-long sales report. Reuses the step 16
   * sealed requestState helper and keeps the plain token fallback.
   */
  async function confirmLargeCost(
    tool: "start_sales_report" | "generate_sales_report",
    args: Record<string, unknown>,
    ctx: ServerContext,
    token?: string
  ): Promise<ConfirmationOutcome | null> {
    if (!usageLimitEnabled || !databaseUrl) return null;
    const cost = toolUnitCost(tool, args);
    const billing = await getCompanyBilling(tenant, databaseUrl);
    const share = billing.monthlyUnits > 0 ? cost / billing.monthlyUnits : 1;
    if (share < 0.2) return null;
    const percent = Math.round(share * 100);
    const outcome = await confirmDestructiveAction({
      ctx,
      codec: confirmations,
      supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation),
      tool,
      action: `This report uses ${cost} of the ${billing.monthlyUnits} monthly usage units on your ${billing.name} plan (${percent}% of the ${billingPeriod()} allowance).`,
      expected: "RUN REPORT",
      args,
      token,
      closing: "Confirm with a form-mode elicitation before the report starts."
    });
    return outcome;
  }

  /**
   * Create the report row and the Workflow run behind it. Shared by the plain
   * start_sales_report tool and the task-based generate_sales_report tool.
   */
  async function startReportRun(
    from: string,
    to: string
  ): Promise<{ started: { runId: string; createdAt: Date } } | { error: string }> {
    if (!databaseUrl) return { error: "Sales database is not configured. Bind HYPERDRIVE for this Worker." };
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return { error: limited.message };

    const runId = `rep_${crypto.randomUUID()}`;
    const billing = await getCompanyBilling(tenant, databaseUrl);
    const params = salesReportParamsSchema.parse({
      v: 1,
      tenant: makeTenantEnvelope(tenant, crypto.randomUUID()),
      from,
      to,
      minimumPlan: billing.planId
    });

    try {
      const createdAt = await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<{ created_at: Date }>(
          `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status, period_start, period_end)
           VALUES ($1, $2, $3, $4, 'running', $5, $6)
           RETURNING created_at`,
          [tenant.orgId, runId, tenant.userId, Number(from.slice(0, 4)), periodStartDate(from), periodEndDate(to)]
        );
        return rows[0]?.created_at ?? new Date();
      });
      await withSpan(
        "workflow.create",
        { "workflow.name": "sales-report", "workflow.run_id": runId },
        () => salesReportWorkflow.create({ id: runId, params })
      );
      return { started: { runId, createdAt } };
    } catch (error) {
      console.error("start sales report failed:", safePostgresErrorSummary(error));
      // Best effort: don't leave a report "running" that will never run.
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query(
          `UPDATE public.sales_reports
           SET status = 'refused', refusal_reason = 'Could not start the report; try again.', updated_at = now()
           WHERE org_id = $1 AND run_id = $2`,
          [tenant.orgId, runId]
        );
      }).catch(() => undefined);
      return { error: "Could not start the sales report right now. No report was started; try again in a moment." };
    }
  }

  server.registerTool("start_sales_report", {
    title: "Start a year-end sales report",
    description: "Use when the user wants a full year-end sales report for the signed-in company: totals by month, best products and best customers. Starts a durable background job and returns a run ID at once; the report waits for a manager's approval before it is published, so tell the user to check it with get_report_status. Company and user identity come from the verified token; no company or user IDs are accepted as input.",
    inputSchema: z.object({
      ...YEAR_SCHEMA.shape,
      confirmationToken: z.string().max(4096).optional()
    }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      runId: z.string(),
      year: z.number(),
      status: z.literal("running"),
      message: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ year, confirmationToken }, ctx) => {
    const { confirmationToken: _token, ...reportArgs } = { year, confirmationToken };
    const check = await confirmLargeCost("start_sales_report", reportArgs, ctx, confirmationToken);
    if (check && !check.proceed) return check.result;
    const outcome = await startReportRun(`${year}-01`, `${year}-12`);
    if ("error" in outcome) return toolError(outcome.error);

    const { runId } = outcome.started;
    const message = `Started sales report ${runId} for ${year}. It runs in the background and waits for a manager's approval; check it with get_report_status.`;
    return {
      content: [{ type: "text", text: message }],
      structuredContent: {
        scope: "verified signed-in company" as const,
        runId,
        year,
        status: "running" as const,
        message
      }
    };
  });

  server.registerTool("generate_sales_report", {
    title: "Generate a sales report for a period",
    description: "Use when the user wants a full sales report for the signed-in company over a period: totals by month, best products and best customers. Starts a durable background job. When the client supports MCP Tasks, the call returns a task handle at once that the client tracks with tasks/get; otherwise it returns a run ID to check with get_report_status. Reports longer than a year pause to ask the user to confirm, and the report waits for a manager's approval before it is published. Company and user identity come from the verified token; no company or user IDs are accepted as input.",
    inputSchema: reportPeriodInputSchema,
    _meta: { ui: { resourceUri: WIDGET_URIS["report"] } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ from, to, confirmationToken }, ctx) => {
    const { confirmationToken: _token, ...reportArgs } = { from, to, confirmationToken };
    const check = await confirmLargeCost("generate_sales_report", reportArgs, ctx, confirmationToken);
    if (check && !check.proceed) return check.result;
    const outcome = await startReportRun(from, to);
    if ("error" in outcome) return toolError(outcome.error);

    const { runId, createdAt } = outcome.started;
    if (clientSupportsTasks(ctx)) {
      return asToolResult(taskHandle(runId, createdAt));
    }

    const message = `Started sales report ${runId} for ${from} to ${to}. It runs in the background and waits for a manager's approval; check it with get_report_status.`;
    return {
      content: [{ type: "text", text: message }],
      structuredContent: {
        scope: "verified signed-in company" as const,
        runId,
        period: { from, to },
        status: "running" as const,
        message
      }
    };
  });

  server.registerTool("get_report_status", {
    title: "Check a sales report",
    description: "Use after start_sales_report to see how a report is going: the current step, any error, and when it is published a short summary of the totals, top products and top customers. Only returns reports of the signed-in user's company; it cannot read another company's report. Renders as an interactive report widget in MCP Apps clients and as text elsewhere.",
    inputSchema: z.object({
      runId: z.string().trim().min(1).max(100).describe("The run ID returned by start_sales_report, for example rep_1a2b....")
    }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      runId: z.string(),
      year: z.number(),
      period: z.object({ from: z.string(), to: z.string() }).nullable(),
      reportStatus: z.enum(REPORT_STATUSES),
      instanceStatus: z.string(),
      currentStep: z.string(),
      progress: z.object({ pagesRead: z.number(), ordersRead: z.number() }),
      error: z.object({ name: z.string(), message: z.string() }).nullable(),
      refusalReason: z.string().nullable(),
      approvedBy: z.string().nullable(),
      summary: z.object({
        totals: z.object({ orderCount: z.number(), unitsSold: z.number(), revenue: z.number() }),
        monthCount: z.number(),
        topProducts: z.array(z.object({ product: z.string(), unitsSold: z.number(), revenue: z.number() })),
        topCustomers: z.array(z.object({ customer: z.string(), orders: z.number(), unitsSold: z.number(), revenue: z.number() })),
        truncated: z.boolean()
      }).nullable()
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS["report"] } }
  }, async ({ runId }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      // The company comes from the verified token, so another company's run
      // is simply not found - never a different answer that would confirm it exists.
      const report = await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<ReportRow>(
          `SELECT run_id, year, status, summary, refusal_reason, approved_by, period_start, period_end, pages_read, orders_read
           FROM public.sales_reports
           WHERE org_id = $1 AND run_id = $2`,
          [tenant.orgId, runId]
        );
        return rows[0] ?? null;
      });
      if (!report) {
        return toolError(`Report ${runId} was not found. It must belong to your company.`);
      }

      let instanceStatus = "unknown";
      let error: { name: string; message: string } | null = null;
      try {
        const instance = await salesReportWorkflow.get(runId);
        const status = await instance.status();
        instanceStatus = status.status;
        if (status.error) error = { name: status.error.name, message: cleanReason(status.error.message) };
      } catch {
        // Finished instances are removed after their retention; the row still answers.
      }

      const view = buildReportView(report, instanceStatus, error);
      return { content: [{ type: "text", text: untrusted("sales report", view.lines.join("\n")) }], structuredContent: view.structured };
    } catch (err) {
      console.error("get_report_status failed:", safePostgresErrorSummary(err));
      return toolError("Could not read the report status right now. Try again shortly.");
    }
  });

  server.registerTool("approve_report", {
    title: "Approve or decline a sales report",
    description: "Admin only: approve (or decline) a finished year-end report for the signed-in company. Sends the approval event to that Workflow run, which re-checks the approver's role and the starter's membership right before it publishes. Check the report with get_report_status first; it must be waiting for approval.",
    inputSchema: z.object({
      runId: z.string().trim().min(1).max(100).describe("The run ID returned by start_sales_report, for example rep_1a2b...."),
      approved: z.boolean().default(true).describe("True to approve and publish the report, false to decline it."),
      reason: z.string().trim().max(300).optional().describe("Optional note stored with the decision.")
    }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      runId: z.string(),
      approved: z.boolean(),
      eventSent: z.boolean(),
      reportStatus: z.enum(REPORT_STATUSES),
      message: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ runId, approved, reason }) => {
    // The role comes from the verified token and is re-checked against the
    // database on every request; the Workflow checks it again before publishing.
    if (tenant.role !== "admin") {
      return toolError("403 Forbidden: the approve_report tool requires the admin role.");
    }
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    try {
      const report = await forTenant(tenant, databaseUrl, async (client) => {
        const { rows } = await client.query<ReportRow>(
          `SELECT run_id, year, status, summary, refusal_reason, approved_by
           FROM public.sales_reports
           WHERE org_id = $1 AND run_id = $2`,
          [tenant.orgId, runId]
        );
        return rows[0] ?? null;
      });
      if (!report) {
        return toolError(`Report ${runId} was not found. It must belong to your company.`);
      }
      if (report.status === "published") {
        return toolError(`Report ${runId} is already published.`);
      }
      if (report.status !== "awaiting_approval") {
        return toolError(`Report ${runId} is not waiting for approval yet (status: ${report.status}). Check it with get_report_status first.`);
      }

      const payload = reportApprovalEventSchema.parse({
        approverId: tenant.userId,
        approved,
        ...(reason ? { reason } : {})
      });
      const instance = await salesReportWorkflow.get(runId);
      await withSpan(
        "workflow.send_event",
        { "workflow.name": "sales-report", "workflow.run_id": runId, "workflow.event": SALES_REPORT_EVENT_TYPE },
        () => instance.sendEvent({ type: SALES_REPORT_EVENT_TYPE, payload })
      );

      const message = approved
        ? `Approval sent for report ${runId}. The Workflow re-checks your role and the starter's membership before publishing; check it with get_report_status.`
        : `Decline sent for report ${runId}. The Workflow records the refusal; check it with get_report_status.`;
      return {
        content: [{ type: "text", text: message }],
        structuredContent: {
          scope: "verified signed-in company" as const,
          runId,
          approved,
          eventSent: true,
          reportStatus: report.status,
          message
        }
      };
    } catch (err) {
      console.error("approve_report failed:", safePostgresErrorSummary(err));
      return toolError("Could not send the approval right now. Check the report with get_report_status and try again.");
    }
  });
}

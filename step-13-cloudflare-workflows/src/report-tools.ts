import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { makeTenantEnvelope, type ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";
import { YEAR_SCHEMA } from "./sales-queries";
import {
  REPORT_STATUSES,
  SALES_REPORT_EVENT_TYPE,
  reportApprovalEventSchema,
  salesReportParamsSchema,
  type ReportStatus,
  type SalesReportSummary
} from "./sales-report";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/** One-line, length-limited text for the user: never raw SQL or secrets. */
function cleanReason(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").trim().slice(0, 300);
}

/** The report row, read back for get_report_status. */
type ReportRow = {
  run_id: string;
  year: number;
  status: ReportStatus;
  summary: unknown;
  refusal_reason: string | null;
  approved_by: string | null;
};

function readSummary(raw: unknown): SalesReportSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<SalesReportSummary>;
  if (candidate.v !== 1 || !candidate.totals || !Array.isArray(candidate.months)) return null;
  return raw as SalesReportSummary;
}

/** A few of the report's numbers, not the whole payload. */
function shortSummary(summary: SalesReportSummary | null) {
  if (!summary) return null;
  return {
    totals: summary.totals,
    monthCount: summary.months.length,
    topProducts: (Array.isArray(summary.topProducts) ? summary.topProducts : []).slice(0, 3).map((product) => ({
      product: product.product,
      unitsSold: product.unitsSold,
      revenue: product.revenue
    })),
    topCustomers: (Array.isArray(summary.topCustomers) ? summary.topCustomers : []).slice(0, 3).map((customer) => ({
      customer: customer.customer,
      orders: customer.orders,
      unitsSold: customer.unitsSold,
      revenue: customer.revenue
    })),
    truncated: summary.truncated === true
  };
}

/**
 * The stage a run is at, from the report row plus the instance's own status.
 * The row outlives the instance, so it is the source of truth.
 */
function currentStepLabel(status: ReportStatus, instanceStatus: string): string {
  if (status === "published") return "finished: the report was published";
  if (status === "refused") return "stopped: the report was refused";
  if (status === "expired") return "stopped: the approval window expired";
  if (status === "awaiting_approval") {
    return instanceStatus === "waiting" ? "waiting for manager approval" : "report ready; waiting for approval";
  }
  switch (instanceStatus) {
    case "queued":
      return "queued to start";
    case "running":
      return "building the report (reading orders in pages)";
    case "waiting":
      return "pausing between durable steps";
    case "errored":
      return "failed";
    case "terminated":
      return "stopped";
    case "complete":
      return "finished";
    default:
      return "unknown";
  }
}

export function registerReportTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  salesReportWorkflow: Workflow,
  userState: DurableObjectNamespace
): void {
  server.registerTool("start_sales_report", {
    title: "Start a year-end sales report",
    description: "Use when the user wants a full year-end sales report for the signed-in company: totals by month, best products and best customers. Starts a durable background job and returns a run ID at once; the report waits for a manager's approval before it is published, so tell the user to check it with get_report_status. Company and user identity come from the verified token; no company or user IDs are accepted as input.",
    inputSchema: z.object({ ...YEAR_SCHEMA.shape }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      runId: z.string(),
      year: z.number(),
      status: z.literal("running"),
      message: z.string()
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }, async ({ year }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    const runId = `rep_${crypto.randomUUID()}`;
    const params = salesReportParamsSchema.parse({
      v: 1,
      tenant: makeTenantEnvelope(tenant, crypto.randomUUID()),
      year
    });

    try {
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query(
          `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status)
           VALUES ($1, $2, $3, $4, 'running')`,
          [tenant.orgId, runId, tenant.userId, year]
        );
      });
      await salesReportWorkflow.create({ id: runId, params });
    } catch (error) {
      console.error("start_sales_report failed:", safePostgresErrorSummary(error));
      // Best effort: don't leave a report "running" that will never run.
      await forTenant(tenant, databaseUrl, async (client) => {
        await client.query(
          `UPDATE public.sales_reports
           SET status = 'refused', refusal_reason = 'Could not start the report; try again.', updated_at = now()
           WHERE org_id = $1 AND run_id = $2`,
          [tenant.orgId, runId]
        );
      }).catch(() => undefined);
      return toolError("Could not start the sales report right now. No report was started; try again in a moment.");
    }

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

  server.registerTool("get_report_status", {
    title: "Check a sales report",
    description: "Use after start_sales_report to see how a report is going: the current step, any error, and when it is published a short summary of the totals, top products and top customers. Only returns reports of the signed-in user's company; it cannot read another company's report.",
    inputSchema: z.object({
      runId: z.string().trim().min(1).max(100).describe("The run ID returned by start_sales_report, for example rep_1a2b....")
    }).strict(),
    outputSchema: z.object({
      scope: z.literal("verified signed-in company"),
      runId: z.string(),
      year: z.number(),
      reportStatus: z.enum(REPORT_STATUSES),
      instanceStatus: z.string(),
      currentStep: z.string(),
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
    annotations: { readOnlyHint: true, destructiveHint: false }
  }, async ({ runId }) => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      // The company comes from the verified token, so another company's run
      // is simply not found - never a different answer that would confirm it exists.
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

      const summary = readSummary(report.summary);
      const structured = {
        scope: "verified signed-in company" as const,
        runId: report.run_id,
        year: report.year,
        reportStatus: report.status,
        instanceStatus,
        currentStep: currentStepLabel(report.status, instanceStatus),
        error,
        refusalReason: report.refusal_reason,
        approvedBy: report.approved_by,
        summary: shortSummary(summary)
      };

      const lines = [`Report ${structured.runId} (${structured.year}): ${structured.reportStatus}.`, `Current step: ${structured.currentStep}.`];
      if (error) lines.push(`Error: ${error.name}: ${error.message}`);
      if (structured.refusalReason) lines.push(`Reason: ${structured.refusalReason}`);
      if (structured.summary) {
        lines.push(`Totals: ${structured.summary.totals.orderCount} order(s), ${structured.summary.totals.unitsSold} unit(s), revenue ${structured.summary.totals.revenue}.`);
        if (structured.summary.topProducts.length > 0) {
          lines.push(`Top products: ${structured.summary.topProducts.map((product) => `${product.product} (${product.unitsSold} unit(s), ${product.revenue})`).join("; ")}.`);
        }
      }
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: structured };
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
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }, async ({ runId, approved, reason }) => {
    // The role comes from the verified token and is re-checked against the
    // database on every request; the Workflow checks it again before publishing.
    if (tenant.role !== "admin") {
      return toolError("403 Forbidden: the approve_report tool requires the admin role.");
    }
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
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
      await instance.sendEvent({ type: SALES_REPORT_EVENT_TYPE, payload });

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

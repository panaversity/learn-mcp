import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { REPORT_PARAMS_VERSION, reportParamsSchema, type ReportParams } from "../reports/params";
import { createReport, stopReport } from "../reports/store";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { toolError, withErrorHandling } from "./errors";

/**
 * Step 13: start_sales_report, which starts a SalesReportWorkflow run.
 *
 * Reading and adding up a year of orders shouldn't happen inside one tool
 * call, so this tool only records the report in Neon and starts a Workflow
 * run, then answers at once with the report_id (which is also the run's
 * instance id). The Workflow does the work in the background
 * (src/reports/workflow.ts); get_report_status reports how it's going.
 *
 * The run's params carry the tenant envelope (company, user, request) built
 * from THIS request's verified token, never from tool input, so the run works
 * for exactly the company and user who asked for it.
 */

const inputSchema = z.object({
  year: z
    .number()
    .int("year must be a whole year, like 2025.")
    .min(2000, "year must be 2000 or later.")
    .max(2100, "year must be 2100 or earlier.")
    .optional()
    .describe(
      "The calendar year to report on, like 2025 (January to December; for the current year, January to today). " +
        "Leave it out for the last 12 full months, which is what 'a sales report' usually means.",
    ),
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  report_id: z.string(),
  status: z.literal("running"),
  period: z.object({ from: z.string(), to: z.string() }),
});

/** Postgres's code for a unique key violation: the one-running-report-per-user index (migration 0014). */
const UNIQUE_VIOLATION = "23505";

export function registerStartSalesReport(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a sales report",
      description:
        "Start building a sales report in the background for the user's company: revenue, orders and units by month, plus the top products and customers, for one year. " +
        "Use it when the user asks for a yearly, annual or 12-month sales report. For a quick look at sales, use get_sales_summary instead, which answers at once. " +
        "It answers within seconds with a report_id while the report is built, usually within a minute. Then call get_report_status with that report_id to follow it and, when it is ready, to read its summary. " +
        "A finished report waits for a company admin to approve it before it is published. " +
        "Each user can build one report at a time: if one is still being built, this says so and gives its report_id. Never call this again just because a report seems slow; check get_report_status instead.",
      inputSchema,
      outputSchema,
      // It writes a new report and starts a background run, and never changes
      // or removes existing data (not destructive). Each call starts another
      // report, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    withErrorHandling(
      "start_sales_report",
      async ({ year }: Input) => {
        const period = periodFor(year, new Date());
        if (!period) return toolError(`There's nothing to report for ${year} yet: it hasn't started. Choose this year or an earlier one.`);

        const reportId = crypto.randomUUID();
        // The tenant envelope, from the verified token of this request.
        const params: ReportParams = reportParamsSchema.parse({ v: REPORT_PARAMS_VERSION, tenant: tenantEnvelope(tenant), reportId, ...period });

        // Record the report BEFORE starting the run, so the run always finds it.
        // The database refuses a second running report for the same user
        // (a unique index), which also covers two calls at the same moment.
        let running: string | null;
        try {
          running = await forTenant({ tenant, databaseUrl }, async (db) => {
            const { rows } = await db.query<{ report_id: string }>(
              "select report_id::text from reports where org_id = $1 and started_by = $2 and status = 'running'",
              [tenant.orgId, tenant.userId],
            );
            if (rows[0]) return rows[0].report_id;
            await createReport(db, { orgId: tenant.orgId, reportId, startedBy: tenant.userId, requestId: tenant.requestId, ...period });
            return null;
          });
        } catch (error) {
          // Another call started one between our check and our insert; the
          // transaction rolled back, so nothing was saved.
          if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
          running = "another";
        }
        if (running) {
          return toolError(
            running === "another"
              ? "You already have a sales report being built (started just now). Call get_report_status with no report_id to find it, and wait for it to finish before starting another."
              : `You already have a sales report being built: report ${running}. Call get_report_status with that report_id to follow it, and start another only once it has finished.`,
          );
        }

        try {
          // The run's instance id is the report id, so get_report_status can find it.
          await workflow.create({ id: reportId, params });
        } catch (error) {
          // The run never started: say so in the report, so it doesn't sit at "running".
          await forTenant({ tenant, databaseUrl }, (db) =>
            stopReport(db, tenant.orgId, reportId, "failed", "The report couldn't be started: the background job service didn't accept it. Start it again in a minute."),
          );
          console.error(JSON.stringify({ event: "report_start_failed", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: reportId, code: error instanceof Error ? error.name : "unknown" }));
          return toolError("The sales report couldn't be started, because the background job service didn't accept it. Nothing was built. Try again in a minute; if it keeps failing, tell the user reports are unavailable right now.");
        }

        console.log(JSON.stringify({ event: "report_started", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: reportId, from: period.from, to: period.to }));
        const result = { report_id: reportId, status: "running" as const, period };
        return {
          content: [{ type: "text", text: `Sales report ${reportId} started for ${period.from} to ${period.to}. It is being built in the background, usually within a minute. Call get_report_status with report_id "${reportId}" to follow it.` }],
          structuredContent: result,
        };
      },
      { writes: true, tenant, checkWith: "get_report_status (with no report_id, to list your recent reports)" },
    ),
  );
}

/**
 * The period for a year (January to December, or to today for this year), or
 * the last 12 full months when no year is given. Null for a year that hasn't
 * started. Dates are UTC.
 */
export function periodFor(year: number | undefined, now: Date): { from: string; to: string } | null {
  const today = now.toISOString().slice(0, 10);
  if (year === undefined) {
    // The first day of this month, a year back, to the last day of last month.
    const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const from = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1));
    const to = new Date(firstOfThisMonth.getTime() - 86_400_000);
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  }
  const from = `${year}-01-01`;
  if (from > today) return null;
  const endOfYear = `${year}-12-31`;
  return { from, to: endOfYear < today ? endOfYear : today };
}

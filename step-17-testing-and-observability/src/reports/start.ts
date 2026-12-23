import { withSpan } from "../observability/spans";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { forTenant } from "../db/tenant";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { toolError } from "../tools/errors";
import { REPORT_PARAMS_VERSION, reportParamsSchema, type ReportParams } from "./params";
import { createReport, stopReport } from "./store";

/**
 * Starting a sales report: record it in Neon, then start its Workflow run.
 *
 * Step 13 had this inside start_sales_report. Step 14 adds a second way to
 * start the same report, generate_sales_report as an MCP task, so the steps
 * live here and both tools call them. Either way it is the same report row and
 * the same Workflow run, so a report started as a task shows up in
 * get_report_status, and the other way round.
 *
 * The run's params carry the tenant envelope (company, user, request) built
 * from THIS request's verified token, never from tool input, so the run works
 * for exactly the company and user who asked for it.
 */

export type Period = { from: string; to: string };

export type StartOutcome =
  | { ok: true; reportId: string; period: Period; createdAt: string }
  /** Nothing was started; `error` is the tool error to send back. */
  | { ok: false; error: CallToolResult };

/** Postgres's code for a unique key violation: the one-running-report-per-user index (migration 0014). */
const UNIQUE_VIOLATION = "23505";

export async function startReport(
  workflow: Env["SALES_REPORTS"],
  databaseUrl: string,
  tenant: TenantContext,
  /** A calendar year, or (step 14) the last N full months, or neither: the last 12 months. */
  span: { year?: number; months?: number },
  /** How the model should check on a report that is already running. */
  checkWith: (reportId: string | null) => string,
): Promise<StartOutcome> {
  const period = periodFor(span.year, new Date(), span.months);
  if (!period) return { ok: false, error: toolError(`There's nothing to report for ${span.year} yet: it hasn't started. Choose this year or an earlier one.`) };

  // A random UUID: 122 random bits, so a report (and task) id can't be guessed.
  const reportId = crypto.randomUUID();
  // The tenant envelope, from the verified token of this request.
  const params: ReportParams = reportParamsSchema.parse({ v: REPORT_PARAMS_VERSION, tenant: tenantEnvelope(tenant), reportId, ...period });

  // Record the report BEFORE starting the run, so the run always finds it.
  // The database refuses a second running report for the same user
  // (a unique index), which also covers two calls at the same moment.
  let running: string | null;
  let createdAt = "";
  try {
    running = await forTenant({ tenant, databaseUrl }, async (db) => {
      const { rows } = await db.query<{ report_id: string }>(
        "select report_id::text from reports where org_id = $1 and started_by = $2 and status = 'running'",
        [tenant.orgId, tenant.userId],
      );
      if (rows[0]) return rows[0].report_id;
      createdAt = await createReport(db, { orgId: tenant.orgId, reportId, startedBy: tenant.userId, requestId: tenant.requestId, ...period });
      return null;
    });
  } catch (error) {
    // Another call started one between our check and our insert; the
    // transaction rolled back, so nothing was saved.
    if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
    running = "another";
  }
  if (running) {
    return {
      ok: false,
      error: toolError(
        running === "another"
          ? `You already have a sales report being built (started just now). ${checkWith(null)}, and wait for it to finish before starting another.`
          : `You already have a sales report being built: report ${running}. ${checkWith(running)}, and start another only once it has finished.`,
      ),
    };
  }

  try {
    // The run's instance id is the report id, so the status tools (and tasks/get) can find it.
    await withSpan("workflow.create sales-report", { "workflow.instance_id": reportId, "stockroom.org_id": tenant.orgId }, () => workflow.create({ id: reportId, params }));
  } catch (error) {
    // The run never started: say so in the report, so it doesn't sit at "running".
    await forTenant({ tenant, databaseUrl }, (db) =>
      stopReport(db, tenant.orgId, reportId, "failed", "The report couldn't be started: the background job service didn't accept it. Start it again in a minute."),
    );
    console.error(JSON.stringify({ event: "report_start_failed", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: reportId, code: error instanceof Error ? error.name : "unknown" }));
    return {
      ok: false,
      error: toolError("The sales report couldn't be started, because the background job service didn't accept it. Nothing was built. Try again in a minute; if it keeps failing, tell the user reports are unavailable right now."),
    };
  }

  console.log(JSON.stringify({ event: "report_started", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id: reportId, from: period.from, to: period.to }));
  return { ok: true, reportId, period, createdAt };
}

/**
 * The period for a year (January to December, or to today for this year), or
 * the last `months` full months (12 when neither is given). Null for a year
 * that hasn't started. Dates are UTC.
 */
export function periodFor(year: number | undefined, now: Date, months = 12): Period | null {
  const today = now.toISOString().slice(0, 10);
  if (year === undefined) {
    // The first day of this month, `months` back, to the last day of last month.
    const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
    const to = new Date(firstOfThisMonth.getTime() - 86_400_000);
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  }
  const from = `${year}-01-01`;
  if (from > today) return null;
  const endOfYear = `${year}-12-31`;
  return { from, to: endOfYear < today ? endOfYear : today };
}

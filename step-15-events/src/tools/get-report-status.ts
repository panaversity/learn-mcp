import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { SalesReport } from "../reports/aggregate";
import type { ReportStage, ReportStatus } from "../reports/store";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

/**
 * Step 13: get_report_status. start_sales_report answers at once and the
 * Workflow builds the report in the background, so this is how the model
 * (and the user) follow a report and read its summary.
 *
 * Who sees what:
 *   * Only the current company's reports: row-level security on the reports
 *     table, plus org_id in every WHERE. Another company's report_id is
 *     simply "not found".
 *   * A member sees only the reports they started. An admin sees every
 *     report in the company, because admins approve them (prompt 5).
 *
 * The reports table is the source of truth (Cloudflare forgets a finished
 * run after a few days). For a report still being built, the tool also asks
 * the Workflow run itself how it is (queued, running, waiting, errored).
 */

const RECENT_REPORTS = 5;
const TOP_IN_SUMMARY = 3;

const inputSchema = z.object({
  report_id: z
    .uuid("report_id must be the id start_sales_report returned, like 3f2b8c1e-....")
    .optional()
    .describe("The report_id that start_sales_report returned. Leave it out to list the 5 most recent reports you can see."),
});
type Input = z.infer<typeof inputSchema>;

// Step 14 adds the cancelled status and the awaiting_confirmation stage (migration 0015).
const STATUSES = ["running", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"] as const satisfies readonly ReportStatus[];
const STAGES = ["queued", "checking", "awaiting_confirmation", "reading", "computing", "saving", "awaiting_approval", "publishing", "done"] as const satisfies readonly ReportStage[];
const RUN_STATUSES = ["queued", "running", "paused", "errored", "terminated", "complete", "waiting", "waitingForPause", "unknown"] as const;

const lineSchema = z.object({ label: z.string(), revenue: z.number() });
const summarySchema = z.object({
  totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
  best_month: z.object({ month: z.string(), revenue: z.number() }).nullable(),
  top_products: z.array(lineSchema),
  top_customers: z.array(lineSchema),
});
const reportSchema = z.object({
  report_id: z.string(),
  period: z.object({ from: z.string(), to: z.string() }),
  started_by_me: z.boolean(),
  started_at: z.string(),
  status: z.enum(STATUSES),
  finished: z.boolean(),
  stage: z.enum(STAGES),
  pages_read: z.number(),
  /** Step 14: how many pages (of 500 orders) and orders the report covers, once counted (null before). */
  pages_total: z.number().nullable(),
  orders_total: z.number().nullable(),
  /** What the Workflow run itself says, while the report is being built (null once it isn't, or if the run can't be found). */
  run_status: z.enum(RUN_STATUSES).nullable(),
  /** Why it stopped: refused, expired or failed. */
  error: z.string().nullable(),
  /** The report's short summary, once it is built (awaiting approval or published). */
  summary: summarySchema.nullable(),
});
const outputSchema = z.object({ reports: z.array(reportSchema) });
type ReportSummary = z.infer<typeof reportSchema>;

type Row = {
  report_id: string;
  period_from: string;
  period_to: string;
  started_by: string;
  started_at: string;
  status: ReportStatus;
  stage: ReportStage;
  pages_read: number;
  pages_total: number | null;
  orders_total: number | null;
  status_reason: string | null;
  result: SalesReport | null;
};

export function registerGetReportStatus(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  const isAdmin = tenant.role === "admin";
  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Report how a sales report (started with start_sales_report) is going: its stage (reading orders, saving, waiting for approval), how many pages of orders it has read, and any error. " +
        `Once the report is built it also gives a short summary: total revenue, orders and units, the best month, and the top ${TOP_IN_SUMMARY} products and customers. ` +
        `Without a report_id it lists the ${RECENT_REPORTS} most recent reports you can see: your own, or, for a company admin, everyone's in the company. Shows only your current company's reports. ` +
        "A report is usually built within a minute; if it is still running, wait a little before checking again rather than checking repeatedly. " +
        "Status awaiting_approval means it is built and waits for a company admin to approve it; refused, expired, failed and cancelled come with the reason.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("get_report_status", async ({ report_id }: Input) => {
      const rows = await forTenant(
        { tenant, databaseUrl },
        async (db) =>
          (
            await db.query<Row>(
              `select report_id::text, period_from::text, period_to::text, started_by,
                      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
                      status, stage, pages_read, pages_total, orders_total, status_reason, result
               from reports
               where org_id = $1
                 and ($3::boolean or started_by = $2)
                 and ($4::uuid is null or report_id = $4::uuid)
               order by created_at desc
               limit $5`,
              [tenant.orgId, tenant.userId, isAdmin, report_id ?? null, RECENT_REPORTS],
            )
          ).rows,
        { readOnly: true },
      );

      if (rows.length === 0) {
        return {
          content: [{ type: "text", text: report_id
            ? `No report ${report_id} that you can see in ${tenant.orgName}. Check the id, or call get_report_status with no report_id to list your recent reports.`
            : `There are no sales reports ${isAdmin ? "" : "of yours "}in ${tenant.orgName} yet. Start one with start_sales_report.` }],
          structuredContent: { reports: [] },
        };
      }

      const reports = await Promise.all(rows.map(async (r) => toSummary(r, r.status === "running" ? await runStatusOf(workflow, r.report_id) : null)));
      return { content: [{ type: "text", text: reports.map(describe).join("\n") }], structuredContent: { reports } };
    }),
  );

  function toSummary(r: Row, runStatus: ReportSummary["run_status"]): ReportSummary {
    return {
      report_id: r.report_id,
      period: { from: r.period_from, to: r.period_to },
      started_by_me: r.started_by === tenant.userId,
      started_at: r.started_at,
      status: r.status,
      finished: r.status !== "running" && r.status !== "awaiting_approval",
      stage: r.stage,
      pages_read: r.pages_read,
      pages_total: r.pages_total,
      orders_total: r.orders_total,
      run_status: runStatus,
      // Only the reason the server wrote itself, never a raw error from the run,
      // which could quote internal details.
      error: r.status_reason,
      summary: r.result ? summarize(r.result) : null,
    };
  }
}

/**
 * What the Workflow run says about itself. A report row exists before its run
 * does, and Cloudflare forgets a run some days after it ends, so a missing run
 * is normal: null, not an error.
 */
async function runStatusOf(workflow: Env["SALES_REPORTS"], reportId: string): Promise<ReportSummary["run_status"]> {
  try {
    const { status } = await (await workflow.get(reportId)).status();
    return (RUN_STATUSES as readonly string[]).includes(status) ? (status as ReportSummary["run_status"]) : "unknown";
  } catch {
    return null;
  }
}

/** The short summary: small enough for the model's context, whatever the report's size. */
export function summarize(report: SalesReport): z.infer<typeof summarySchema> {
  const best = report.by_month.reduce<SalesReport["by_month"][number] | null>((top, m) => (m.revenue > 0 && (!top || m.revenue > top.revenue) ? m : top), null);
  const line = (l: { label: string; revenue: number }) => ({ label: l.label, revenue: l.revenue });
  return {
    totals: report.totals,
    best_month: best ? { month: best.month, revenue: best.revenue } : null,
    top_products: report.top_products.slice(0, TOP_IN_SUMMARY).map(line),
    top_customers: report.top_customers.slice(0, TOP_IN_SUMMARY).map(line),
  };
}

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A short text line per report for the model; the details are in structuredContent. */
function describe(r: ReportSummary): string {
  const head = `Report ${r.report_id} (${r.period.from} to ${r.period.to}${r.started_by_me ? "" : ", started by a colleague"}): `;
  if (r.status === "running") {
    const where =
      r.stage === "reading"
        ? `reading orders, ${r.pages_read} page${r.pages_read === 1 ? "" : "s"} done`
        : r.stage === "awaiting_confirmation"
          ? "waiting for the user who started it to confirm its size, in their MCP client"
          : r.stage;
    return `${head}still being built (${where}${r.run_status ? `; run ${r.run_status}` : ""}).`;
  }
  if (!r.summary) return `${head}${r.status}: ${r.error ?? "no reason recorded"}.`;
  const s = r.summary;
  const state = r.status === "awaiting_approval" ? "built, waiting for a company admin to approve it" : r.status;
  return (
    `${head}${state}. Revenue ${money(s.totals.revenue)} from ${s.totals.orders} orders (${s.totals.units} units)` +
    (s.best_month ? `; best month ${s.best_month.month} (${money(s.best_month.revenue)})` : "") +
    (s.top_products.length ? `; top products ${s.top_products.map((p) => `${p.label} (${money(p.revenue)})`).join(", ")}` : "") +
    (s.top_customers.length ? `; top customers ${s.top_customers.map((c) => `${c.label} (${money(c.revenue)})`).join(", ")}` : "") +
    "."
  );
}

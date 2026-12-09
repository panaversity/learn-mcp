import type { McpServer } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { WIDGETS } from "../widgets";
import { startReport } from "../reports/start";
import type { TenantContext } from "../tenant";
import { withErrorHandling } from "./errors";

// The tests (and step 13's) import periodFor from here.
export { periodFor } from "../reports/start";

/**
 * Step 13: start_sales_report, which starts a SalesReportWorkflow run.
 *
 * Reading and adding up a year of orders shouldn't happen inside one tool
 * call, so this tool only records the report in Neon and starts a Workflow
 * run (src/reports/start.ts), then answers at once with the report_id (which
 * is also the run's instance id). The Workflow does the work in the background
 * (src/reports/workflow.ts); get_report_status reports how it's going.
 *
 * Step 14: generate_sales_report starts the same report as an MCP task, for
 * clients that support the Tasks extension. This tool stays, unchanged, as the
 * fallback for clients that don't (and for the model to use on purpose).
 */

export const yearInput = z
  .number()
  .int("year must be a whole year, like 2025.")
  .min(2000, "year must be 2000 or later.")
  .max(2100, "year must be 2100 or earlier.")
  .optional()
  .describe(
    "The calendar year to report on, like 2025 (January to December; for the current year, January to today). " +
      "Leave it out for the last 12 full months, which is what 'a sales report' usually means.",
  );

const inputSchema = z.object({ year: yearInput });
type Input = z.infer<typeof inputSchema>;

export const startedSchema = z.object({
  report_id: z.string(),
  status: z.literal("running"),
  period: z.object({ from: z.string(), to: z.string() }),
});

/** How the model checks on a report that is already running, with the status tool. */
export const checkWithStatusTool = (reportId: string | null) =>
  reportId ? `Call get_report_status with report_id "${reportId}" to follow it` : "Call get_report_status with no report_id to find it";

export function registerStartSalesReport(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  // Step 14, prompt 5: the fallback shows the same TaskStatus widget, so a
  // client without Tasks support (ChatGPT) still gets live progress.
  // Step 16: the token must carry stockroom:write (src/auth/scopes.ts); HTTP 403 otherwise.
  // registerAppTool's config has no scopeChallenge, so it is set on the registered tool.
  const tool = registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a sales report",
      description:
        "Start building a sales report in the background for the user's company: revenue, orders and units by month, plus the top products and customers, for one year. " +
        "Prefer generate_sales_report, which runs the same report as a task the client follows for you; use this one only if the client can't run tasks, or the user wants a report_id to check later. For a quick look at sales, use get_sales_summary instead, which answers at once. " +
        "It answers within seconds with a report_id while the report is built, usually within a minute. Then call get_report_status with that report_id to follow it and, when it is ready, to read its summary. " +
        "A finished report waits for a company admin to approve it before it is published. " +
        "Each user can build one report at a time: if one is still being built, this says so and gives its report_id. Never call this again just because a report seems slow; check get_report_status instead.",
      inputSchema,
      outputSchema: startedSchema,
      // It writes a new report and starts a background run, and never changes
      // or removes existing data (not destructive). Each call starts another
      // report, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.taskStatus.uri } },
    },
    withErrorHandling(
      "start_sales_report",
      async ({ year }: Input) => {
        const started = await startReport(workflow, databaseUrl, tenant, { year }, checkWithStatusTool);
        if (!started.ok) return started.error;
        return startedResult(started.reportId, started.period);
      },
      { writes: true, scope: SCOPE.write, tenant, checkWith: "get_report_status (with no report_id, to list your recent reports)" },
    ),
  );
  tool.update({ scopeChallenge: needs(SCOPE.write) });
}

/** The plain (not task) answer to a started report: its id, and how to follow it. */
export function startedResult(reportId: string, period: { from: string; to: string }) {
  return {
    content: [{ type: "text" as const, text: `Sales report ${reportId} started for ${period.from} to ${period.to}. It is being built in the background, usually within a minute. Call get_report_status with report_id "${reportId}" to follow it.` }],
    structuredContent: { report_id: reportId, status: "running" as const, period },
  };
}

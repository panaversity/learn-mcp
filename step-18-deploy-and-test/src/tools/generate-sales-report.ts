import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "../widgets";
import { z } from "zod";
import { startReport } from "../reports/start";
import { clientSupportsTasks } from "../tasks/protocol";
import { createdTask } from "../tasks/report-tasks";
import type { TenantContext } from "../tenant";
import { toolError, withErrorHandling } from "./errors";
import { checkWithStatusTool, startedResult, yearInput } from "./start-sales-report";

/**
 * Step 14: generate_sales_report, the step 13 sales report as an MCP task.
 *
 * It starts exactly what start_sales_report starts (src/reports/start.ts): a
 * report row in Neon and a SalesReportWorkflow run whose instance id is the
 * report id. What differs is the answer:
 *
 *   * The client supports the Tasks extension (it says so in this request's
 *     _meta): the answer is a task handle, at once. The taskId is the report
 *     id; the client follows it with tasks/get (src/tasks/report-tasks.ts),
 *     and the finished report comes back as the task's result.
 *   * It doesn't (ChatGPT today, older clients, the MCP Inspector by default):
 *     the answer is the same as start_sales_report's, a report_id to follow
 *     with get_report_status. Never a task: the spec forbids sending one to a
 *     client that didn't ask for it.
 *
 * NO outputSchema. A task handle has no structuredContent, and the SDK checks
 * every result of a tool that declares an outputSchema for one, so it would
 * reject the handle. The plain answer still carries the same structuredContent
 * as start_sales_report's.
 */

const inputSchema = z.object({
  year: yearInput,
  months: z
    .number()
    .int("months must be a whole number of months.")
    .min(1, "months must be at least 1.")
    .max(24, "A report covers at most 24 months.")
    .optional()
    .describe(
      "Instead of a year: the last N full months, 1 to 24 (for example 18 for the last 18 months). " +
        "Over 12 months, the user is asked to confirm the report's size before it is built. Leave out both year and months for the last 12 months.",
    ),
});
type Input = z.infer<typeof inputSchema>;

export function registerGenerateSalesReport(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  // Step 14, prompt 5: shows the TaskStatus widget (progress, then the report).
  // Step 16: the token must carry stockroom:write (src/auth/scopes.ts); HTTP 403 otherwise.
  // registerAppTool's config has no scopeChallenge, so it is set on the registered tool.
  const tool = registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description:
        "Build a sales report for the user's company: revenue, orders and units by month, plus the top products and customers, for a calendar year or the last 1 to 24 months. " +
        "Use it when the user asks for a yearly, annual or multi-month sales report. For a quick look at sales, use get_sales_summary instead, which answers at once. " +
        "It runs in the background, usually for under a minute. If your client supports MCP tasks, this returns a task you can follow (and cancel), and the finished report is the task's result. " +
        "A report over 12 months first asks the user to confirm its size (it needs MCP tasks). " +
        "Otherwise it returns a report_id: call get_report_status with it to follow the report and read its summary. " +
        "A finished report waits for a company admin to approve it (approve_report) before it is published. " +
        "Each user can build one report at a time. Never call this again just because a report seems slow.",
      inputSchema,
      // Same effect as start_sales_report: writes a new report, changes nothing else, not idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.taskStatus.uri } },
    },
    withErrorHandling(
      "generate_sales_report",
      async ({ year, months }: Input, ctx?: ServerContext): Promise<CallToolResult> => {
        if (year !== undefined && months !== undefined) return toolError("Give either year or months, not both.");
        const asTask = clientSupportsTasks(ctx);
        // Over a year needs the user's confirmation, which reaches the run through
        // tasks/update. A client without Tasks has no way to send it.
        if (!asTask && months !== undefined && months > 12) {
          return toolError(
            `A report over 12 months needs the user to confirm its size, and this client can't do that (it doesn't support MCP tasks). Nothing was started. Offer a report of 12 months or less, or a calendar year, instead.`,
          );
        }
        const started = await startReport(workflow, databaseUrl, tenant, { year, months }, (running) =>
          asTask && running ? `Follow it with tasks/get for task "${running}" (or get_report_status)` : checkWithStatusTool(running),
        );
        if (!started.ok) return started.error;
        if (!asTask) return startedResult(started.reportId, started.period);
        // The SDK's types only know plain tool results, but its 2026-07-28
        // encoder passes a tools/call result with resultType "task" through
        // (the spec allows it for tools/call). Hence the cast. The SDK does
        // add an empty `content: []` to it on the way out; results may carry
        // extra fields, and clients tell a task by its resultType, so that's harmless.
        return createdTask(started.reportId, started.createdAt) as unknown as CallToolResult;
      },
      { writes: true, scope: SCOPE.write, tenant, checkWith: "get_report_status (with no report_id, to list your recent reports)" },
    ),
  );
  tool.update({ scopeChallenge: needs(SCOPE.write) });
}

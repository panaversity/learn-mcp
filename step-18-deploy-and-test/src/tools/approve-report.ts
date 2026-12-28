import { withSpan } from "../observability/spans";
import type { McpServer } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { APPROVAL_EVENT, REPORT_PARAMS_VERSION, type ApprovalEvent } from "../reports/params";
import { loadReport } from "../reports/store";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

/**
 * Step 13: approve_report. A built report waits in its Workflow run
 * (step.waitForEvent) until a company admin approves it. This tool checks
 * the caller is an admin and the report is this company's and waiting, then
 * sends the approval event to the run, which publishes it.
 *
 * The approval carries the approver's tenant envelope, from THIS request's
 * verified token, never from input. Sending it doesn't publish anything by
 * itself: the run re-checks, right before publishing, that the approver is
 * still an admin and the report's starter still a member.
 */

const inputSchema = z.object({
  report_id: z.uuid("report_id must be the id of a report, like 3f2b8c1e-....").describe("The report_id of a built report waiting for approval (from start_sales_report or get_report_status)."),
});
type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  report_id: z.string(),
  /** approval_sent: the run got the approval and is publishing; already_published: nothing to do. */
  outcome: z.enum(["approval_sent", "already_published"]),
});

export function registerApproveReport(server: McpServer, workflow: Env["SALES_REPORTS"], databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve a built sales report so it is published to the company (company admins only). Use it only when an admin explicitly says to approve or publish a specific report; never approve on your own initiative. " +
        "The report must be waiting for approval (get_report_status shows status awaiting_approval). Publishing takes a few seconds after this answers; call get_report_status to confirm it says published. " +
        "Approving the same report again does nothing more. A report waits up to 7 days for approval, then expires.",
      inputSchema,
      outputSchema,
      // It changes a report's status (published), so it isn't read-only, but
      // it adds rather than removes (not destructive), and approving twice has
      // the same effect as once (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling(
      "approve_report",
      async ({ report_id }: Input) => {
        // Only admins approve. The role was read from the database for THIS request.
        const forbidden = adminOnly(tenant, "approve sales reports");
        if (forbidden) return forbidden;

        // Row-level security: another company's report simply isn't found.
        const report = await forTenant({ tenant, databaseUrl }, (db) => loadReport(db, tenant.orgId, report_id), { readOnly: true });
        if (!report) return toolError(`No report ${report_id} in ${tenant.orgName}. Check the id with get_report_status.`);
        if (report.status === "published") {
          return { content: [{ type: "text", text: `Report ${report_id} is already published. Nothing more to do.` }], structuredContent: { report_id, outcome: "already_published" as const } };
        }
        if (report.status === "running") return toolError(`Report ${report_id} is still being built, so it can't be approved yet. Check get_report_status and approve it once it says awaiting_approval.`);
        if (report.status !== "awaiting_approval") return toolError(`Report ${report_id} can't be approved: it is ${report.status}. See get_report_status for why. Start a new report if one is still needed.`);

        const event: ApprovalEvent = { v: REPORT_PARAMS_VERSION, approver: tenantEnvelope(tenant) };
        try {
          await withSpan("workflow.sendEvent approval", { "workflow.instance_id": report_id, "stockroom.org_id": tenant.orgId }, async () =>
            (await workflow.get(report_id)).sendEvent({ type: APPROVAL_EVENT, payload: event }),
          );
        } catch (error) {
          console.error(JSON.stringify({ event: "report_approval_failed", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id, code: error instanceof Error ? error.name : "unknown" }));
          return toolError(`The approval for report ${report_id} couldn't be delivered to its background run, so nothing was published. Try again in a minute; if it keeps failing, start a new report.`);
        }

        console.log(JSON.stringify({ event: "report_approved", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, report_id }));
        return {
          content: [{ type: "text", text: `Approval sent for report ${report_id}. It is published within a few seconds, after a last check that you are still an admin. Call get_report_status with this report_id to confirm it says published.` }],
          structuredContent: { report_id, outcome: "approval_sent" as const },
        };
      },
      { writes: true, scope: SCOPE.admin, tenant, checkWith: "get_report_status" },
    ),
  );
}

import { env } from "cloudflare:workers";
import { introspectWorkflowInstance, type WorkflowInstanceModifier } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { forTenant } from "../../src/db/tenant";
import { APPROVAL_EVENT, REPORT_PARAMS_VERSION, type ApprovalEvent, type ReportParams, type RunOutcome } from "../../src/reports";
import type { SalesReport } from "../../src/reports/aggregate";
import { saveResult } from "../../src/reports/store";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 13: the SalesReportWorkflow, run for real in the Workers runtime against
// your Neon dev branch, with the Vitest plugin's Workflow introspection to
// send the approval event, force its timeout, fail steps on purpose and skip
// retry delays. Without .env these are skipped.
const url = env.TEST_OWNER_DATABASE_URL;

type Row = { status: string; stage: string; pages_read: number; result: SalesReport | null; status_reason: string | null; approved_by: string | null };
const reportRow = (orgId: string, reportId: string) =>
  withDb(url, async (db) =>
    (await db.query<Row>("select status, stage, pages_read, result, status_reason, approved_by from reports where org_id = $1 and report_id = $2", [orgId, reportId])).rows[0]!,
  );

/** The year of the company's sales that ends on its latest order. */
async function latestYear(orgId: string): Promise<{ from: string; to: string }> {
  return withDb(url, async (db) => {
    const { rows: [r] } = await db.query<{ from: string; to: string }>(
      "select (max(order_date) - 364)::text as from, max(order_date)::text as to from orders where org_id = $1",
      [orgId],
    );
    return r!;
  });
}

/** What the report must say, straight from SQL as the owner: the ground truth. */
async function truth(orgId: string, period: { from: string; to: string }) {
  return withDb(url, async (db) => {
    const { rows: [r] } = await db.query<{ orders: number; units: number; revenue: number }>(
      `select count(distinct o.order_number)::int as orders,
              coalesce(sum(oi.quantity), 0)::int as units,
              coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 as revenue
       from orders o left join order_items oi on oi.org_id = o.org_id and oi.order_number = o.order_number
       where o.org_id = $1 and o.order_date between $2::date and $3::date`,
      [orgId, period.from, period.to],
    );
    return r!;
  });
}

/** The approval event approve_report would send for `approver`. */
const approvalBy = (approver: SignedIn): { type: string; payload: ApprovalEvent } => ({
  type: APPROVAL_EVENT,
  payload: { v: REPORT_PARAMS_VERSION, approver: { orgId: approver.orgId, userId: approver.userId, requestId: "approve-request" } },
});

async function setRole(user: SignedIn, orgId: string, role: "admin" | "member"): Promise<void> {
  await env.DB.prepare(`update "member" set "role" = ? where "userId" = ? and "organizationId" = ?`).bind(role, user.userId, orgId).run();
}

/**
 * Records a report as start_sales_report does, starts its Workflow run with
 * the given test changes, and waits for the run to end. `before` runs after
 * the report is recorded and before the run starts.
 */
async function runReport(starter: SignedIn, modify: (m: WorkflowInstanceModifier) => Promise<void>, end: "complete" | "errored" = "complete", before?: () => Promise<void>) {
  const reportId = crypto.randomUUID();
  const period = await latestYear(starter.orgId);
  await withDb(url, (db) =>
    db.query("insert into reports (org_id, report_id, started_by, request_id, period_from, period_to) values ($1, $2, $3, 'test-request', $4, $5)", [starter.orgId, reportId, starter.userId, period.from, period.to]),
  );
  const params: ReportParams = { v: REPORT_PARAMS_VERSION, tenant: { orgId: starter.orgId, userId: starter.userId, requestId: "test-request" }, reportId, ...period };

  const instance = await introspectWorkflowInstance(env.SALES_REPORTS, reportId);
  try {
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await modify(m);
    });
    await before?.();
    await env.SALES_REPORTS.create({ id: reportId, params });
    await instance.waitForStatus(end);
    const output = end === "complete" ? ((await instance.getOutput()) as RunOutcome) : null;
    return { reportId, period, output, row: await reportRow(starter.orgId, reportId) };
  } finally {
    await instance.dispose();
  }
}

describe.skipIf(!url)("SalesReportWorkflow", () => {
  let owner: SignedIn;
  let approver: SignedIn;
  let removed: SignedIn;
  let outsider: SignedIn;

  beforeAll(async () => {
    [owner, removed, outsider] = await Promise.all([signIn("Report Owner"), signIn("Report Leaver"), signIn("Report Outsider")]);
    // A second admin in the owner's company (joins as a member, then promoted).
    approver = await signIn("Report Approver", { joinOrgId: owner.orgId });
    await setRole(approver, owner.orgId, "admin");
    await Promise.all([seedCompany(url, owner.orgId), seedCompany(url, removed.orgId)]);
  });

  afterAll(async () => {
    if (owner) await removeCompany(url, owner.orgId);
    if (removed) await removeCompany(url, removed.orgId);
  });

  it("reads the year page by page, adds it up exactly, waits for approval and publishes", async () => {
    const run = await runReport(owner, (m) => m.mockEvent(approvalBy(approver)));
    expect(run.output).toEqual({ status: "published", reportId: run.reportId });
    expect(run.row).toMatchObject({ status: "published", stage: "done", status_reason: null, approved_by: approver.userId });
    expect(run.row.pages_read).toBeGreaterThanOrEqual(1);
    expect(run.row.result!.totals).toEqual(await truth(owner.orgId, run.period));
    expect(run.row.result!.by_month).toHaveLength(12 + (run.period.from.slice(8) === "01" ? 0 : 1));
  });

  it("retries a page that fails, and still gets the same totals", async () => {
    const run = await runReport(owner, async (m) => {
      await m.mockStepError({ name: "read-orders-page-1" }, new Error("Neon is waking up"), 2);
      await m.mockEvent(approvalBy(owner));
    });
    expect(run.row.status).toBe("published");
    expect(run.row.result!.totals).toEqual(await truth(owner.orgId, run.period));
  });

  it("marks the report failed, with a reason, when a step keeps failing after every retry", async () => {
    const run = await runReport(owner, (m) => m.mockStepError({ name: "read-orders-page-1" }, new Error("Neon is down"), 6), "errored");
    expect(run.row).toMatchObject({ status: "failed", stage: "done", result: null, status_reason: expect.stringMatching(/kept failing/) });
  });

  it("expires the report if nobody approves it in time", async () => {
    const run = await runReport(owner, (m) => m.forceEventTimeout({ name: "wait-for-approval" }));
    expect(run.output).toEqual({ status: "expired", reportId: run.reportId });
    expect(run.row).toMatchObject({ status: "expired", stage: "done", status_reason: expect.stringMatching(/no company admin approved/) });
    expect(run.row.result).not.toBeNull(); // the numbers are kept, just never published
  });

  it("refuses to publish if the approver was demoted between approving and publishing", async () => {
    try {
      const run = await runReport(owner, (m) => m.mockEvent(approvalBy(approver)), "complete", () => setRole(approver, owner.orgId, "member"));
      expect(run.output).toEqual({ status: "refused", reportId: run.reportId });
      expect(run.row).toMatchObject({ status: "refused", approved_by: null, status_reason: expect.stringMatching(/no longer an admin/) });
    } finally {
      await setRole(approver, owner.orgId, "admin");
    }
  });

  it("refuses to publish an approval from another company's admin", async () => {
    const run = await runReport(owner, (m) => m.mockEvent(approvalBy(outsider)));
    expect(run.output).toEqual({ status: "refused", reportId: run.reportId });
    expect(run.row.status_reason).toMatch(/didn't come from an admin of this company/);
  });

  it("refuses the report, reading nothing, if the starter was removed from the company before it ran", async () => {
    const run = await runReport(removed, async () => {}, "complete", async () => {
      await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(removed.userId, removed.orgId).run();
    });
    expect(run.output).toEqual({ status: "refused", reportId: run.reportId });
    expect(run.row).toMatchObject({ status: "refused", pages_read: 0, result: null, status_reason: expect.stringMatching(/no longer a member/) });
  });

  it("re-checks the starter at publish time too: a starter removed after the report was built gets nothing published", async () => {
    const leaver = await signIn("Late Leaver", { joinOrgId: owner.orgId });
    // The earlier steps are mocked as already done (as if they ran while the
    // starter was still a member); the starter is then removed before publish.
    const run = await runReport(
      leaver,
      async (m) => {
        await m.mockStepResult({ name: "check-starter" }, { ok: true, databaseBinding: "HYPERDRIVE" });
        await m.mockStepResult({ name: "save-report" }, true);
        await m.mockEvent(approvalBy(owner));
      },
      "complete",
      async () => {
        await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(leaver.userId, owner.orgId).run();
      },
    );
    expect(run.output).toEqual({ status: "refused", reportId: run.reportId });
    expect(run.row.status_reason).toMatch(/started this report is no longer a member/);
  });

  it("saving or publishing a report twice changes it once (both steps are safe to repeat)", async () => {
    const run = await runReport(owner, (m) => m.mockEvent(approvalBy(owner)));
    const changed = { ...run.row.result!, totals: { orders: -1, units: -1, revenue: -1 } };
    await forTenant({ tenant: owner, databaseUrl: env.HYPERDRIVE.connectionString }, (db) => saveResult(db, owner.orgId, run.reportId, changed));
    expect(await reportRow(owner.orgId, run.reportId)).toEqual(run.row);
  });
});

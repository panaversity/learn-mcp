import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { mergePages } from "../../src/reports/aggregate";
import { summarize } from "../../src/tools/get-report-status";
import { periodFor } from "../../src/tools/start-sales-report";
import { callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 13: start_sales_report and get_report_status. The pure parts run
// anywhere; the rest go through /mcp and a real Workflow run against your Neon
// dev branch, and are skipped without .env.

describe("periodFor", () => {
  const now = new Date("2026-12-03T06:00:00Z");

  it("defaults to the last 12 full months", () => {
    expect(periodFor(undefined, now)).toEqual({ from: "2025-12-01", to: "2026-11-30" });
    expect(periodFor(undefined, new Date("2026-01-15T00:00:00Z"))).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });

  it("covers a past year in full, this year up to today, and refuses a year that hasn't started", () => {
    expect(periodFor(2025, now)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(periodFor(2026, now)).toEqual({ from: "2026-01-01", to: "2026-12-03" });
    expect(periodFor(2027, now)).toBeNull();
  });
});

describe("summarize", () => {
  it("keeps the summary small: totals, the best month and the top 3", () => {
    const b = (key: string, revenue_cents: number) => ({ key, label: `Item ${key}`, detail: null, orders: 1, units: 1, revenue_cents });
    const report = mergePages(
      [{ orders: 5, units: 5, revenue_cents: 1_500, months: [b("2026-02", 1_000), b("2026-03", 500)], products: ["1", "2", "3", "4", "5"].map((k) => b(k, 300)), customers: [b("9", 1_500)] }],
      { from: "2026-01-01", to: "2026-03-31" },
    );
    const s = summarize(report);
    expect(s.best_month).toEqual({ month: "2026-02", revenue: 10 });
    expect(s.top_products).toHaveLength(3);
    expect(s.top_customers).toEqual([{ label: "Item 9", revenue: 15 }]);
    expect(summarize(mergePages([], report.period)).best_month).toBeNull();
  });
});

const url = env.TEST_OWNER_DATABASE_URL;

type Report = {
  report_id: string;
  started_by_me: boolean;
  status: string;
  stage: string;
  error: string | null;
  summary: { totals: { orders: number; units: number; revenue: number } } | null;
};

async function status(user: SignedIn, args: Record<string, unknown> = {}) {
  const res = await callTool(user.token, "get_report_status", args);
  return { text: res.result?.content?.[0]?.text ?? "", reports: (res.result?.structuredContent?.reports ?? []) as Report[], isError: res.result?.isError };
}

/** Checks get_report_status until the report has left "running", as the model would (but faster). */
async function waitUntilBuilt(user: SignedIn, reportId: string): Promise<Report> {
  for (let i = 0; i < 60; i++) {
    const [report] = (await status(user, { report_id: reportId })).reports;
    if (report && report.status !== "running") return report;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`report ${reportId} still running`);
}

describe.skipIf(!url)("start_sales_report and get_report_status", () => {
  let admin: SignedIn;
  let member: SignedIn;
  let outsider: SignedIn;
  let adminReport: string;

  beforeAll(async () => {
    admin = await signIn("Report Admin");
    [member, outsider] = await Promise.all([signIn("Report Member", { joinOrgId: admin.orgId }), signIn("Report Outsider")]);
    await Promise.all([seedCompany(url, admin.orgId), seedCompany(url, outsider.orgId)]);
  });

  afterAll(async () => {
    if (admin) await removeCompany(url, admin.orgId);
    if (outsider) await removeCompany(url, outsider.orgId);
  });

  it("starts a report at once, and get_report_status follows it to a summary that matches the database", async () => {
    const res = await callTool(admin.token, "start_sales_report", {});
    expect(res.result?.isError).toBeFalsy();
    const started = res.result!.structuredContent as { report_id: string; status: string; period: { from: string; to: string } };
    expect(started.status).toBe("running");
    adminReport = started.report_id;

    // The run was recorded for this company and user, from the token.
    const row = await withDb(url, async (db) =>
      (await db.query<{ started_by: string; request_id: string }>("select started_by, request_id from reports where org_id = $1 and report_id = $2", [admin.orgId, adminReport])).rows[0],
    );
    expect(row?.started_by).toBe(admin.userId);

    const built = await waitUntilBuilt(admin, adminReport);
    expect(built).toMatchObject({ status: "awaiting_approval", started_by_me: true, error: null });
    const truth = await withDb(url, async (db) =>
      (await db.query<{ orders: number }>("select count(*)::int as orders from orders where org_id = $1 and order_date between $2::date and $3::date", [admin.orgId, started.period.from, started.period.to])).rows[0]!,
    );
    expect(built.summary!.totals.orders).toBe(truth.orders);
  });

  it("refuses a second report while one is still being built, naming the first", async () => {
    const running = crypto.randomUUID();
    await withDb(url, (db) =>
      db.query("insert into reports (org_id, report_id, started_by, request_id, period_from, period_to) values ($1, $2, $3, 'test', '2025-01-01', '2025-12-31')", [member.orgId, running, member.userId]),
    );
    const res = await callTool(member.token, "start_sales_report", { year: 2025 });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain(running);
    await withDb(url, (db) => db.query("update reports set status = 'failed', stage = 'done' where org_id = $1 and report_id = $2", [member.orgId, running]));
  });

  it("a member sees only their own reports; an admin sees everyone's in the company", async () => {
    const mine = await status(member, { report_id: adminReport });
    expect(mine.reports).toEqual([]);
    expect(mine.text).toContain("No report");
    expect((await status(member)).reports.every((r) => r.started_by_me)).toBe(true);

    const all = await status(admin);
    expect(all.reports.some((r) => !r.started_by_me)).toBe(true);
  });

  it("another company can't see the report, even with its id", async () => {
    const theirs = await status(outsider, { report_id: adminReport });
    expect(theirs.reports).toEqual([]);
    expect(theirs.text).toContain("No report");
    expect((await status(outsider)).reports).toEqual([]);
  });

  it("approve_report: a member is refused, another company's admin can't find it", async () => {
    const asMember = await callTool(member.token, "approve_report", { report_id: adminReport });
    expect(asMember.result?.isError).toBe(true);
    expect(asMember.result?.content?.[0]?.text).toContain("Forbidden");
    const asOutsider = await callTool(outsider.token, "approve_report", { report_id: adminReport });
    expect(asOutsider.result?.isError).toBe(true);
    expect(asOutsider.result?.content?.[0]?.text).toContain("No report");
    expect((await status(admin, { report_id: adminReport })).reports[0]!.status).toBe("awaiting_approval");
  });

  it("approve_report: an admin's approval reaches the waiting run, which publishes the report; approving again does nothing more", async () => {
    const res = await callTool(admin.token, "approve_report", { report_id: adminReport });
    expect(res.result?.structuredContent).toEqual({ report_id: adminReport, outcome: "approval_sent" });

    let report: Report | undefined;
    for (let i = 0; i < 60 && report?.status !== "published"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      [report] = (await status(admin, { report_id: adminReport })).reports;
    }
    expect(report?.status).toBe("published");

    const again = await callTool(admin.token, "approve_report", { report_id: adminReport });
    expect(again.result?.structuredContent).toEqual({ report_id: adminReport, outcome: "already_published" });
  });

  it("refuses a year that hasn't started, and checks its input", async () => {
    const future = await callTool(admin.token, "start_sales_report", { year: 2100 });
    expect(future.result?.isError).toBe(true);
    const bad = await callTool(admin.token, "start_sales_report", { year: 1999 });
    expect(bad.result?.isError).toBe(true);
  });
});

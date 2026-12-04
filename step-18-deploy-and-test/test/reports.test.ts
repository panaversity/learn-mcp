import { describe, expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import type { Auth } from "../src/auth";
import type { Database, Row, TenantSession } from "../src/db";
import type { Identity } from "../src/identity";
import { createStockroomServer } from "../src/index";
import {
  approvalDecision,
  describeReport,
  INSERT_REPORT_SQL,
  LATEST_REPORT_SQL,
  MARK_REPORT_STEP_SQL,
  REPORT_BY_ID_SQL,
  type ReportRecord,
  type ReportRuns,
  summarizeSales,
  type ReportLine,
} from "../src/reports";
import { memoryQueue } from "./memory-queue";
import { memoryUserState } from "./memory-state";

/**
 * Step 13: the report job, on the two sides that matter.
 *
 * - **The summary and the publish decision** are pure functions. Tested
 *   directly: retry-safety starts with "same input, same output", and the
 *   demotion test is the checklist's run-time authority check.
 * - **The tools** run through the real `/mcp` handler with a stub database and
 *   a stub Workflow binding, so the envelope and the tenant scoping are the
 *   real code.
 */

const identity: Identity = {
  userId: "user_taha",
  userName: "Taha",
  orgId: "org_stockroom",
  orgName: "Stockroom",
  role: "owner",
};

const line = (overrides: Partial<ReportLine> = {}): ReportLine => ({
  order_id: "ord-1",
  order_date: "2026-01-31",
  customer: "Ayesha Traders",
  city: "Lahore",
  product: "Heater",
  category: "Heating",
  quantity: 2,
  unit_price: 70,
  line_no: 0,
  revenue: 140,
  ...overrides,
});

describe("summarizeSales", () => {
  it("adds the year's lines into totals, twelve months and rankings", () => {
    const report = summarizeSales(2026, [
      line(),
      line({ order_id: "ord-2", order_date: "2026-01-31", quantity: 1, revenue: 70, product: "Drill", category: "Tools" }),
      line({ order_id: "ord-3", order_date: "2026-03-02", customer: "Bilal Store", city: "Multan", quantity: 5, revenue: 350 }),
    ]);

    expect(report.totals).toEqual({ orders: 3, lines: 3, units: 8, revenue: 560 });
    expect(report.by_month).toHaveLength(12);
    expect(report.by_month[0]).toEqual({ month: "2026-01", orders: 2, units: 3, revenue: 210 });
    expect(report.by_month[1]).toEqual({ month: "2026-02", orders: 0, units: 0, revenue: 0 });
    expect(report.by_month[2]).toEqual({ month: "2026-03", orders: 1, units: 5, revenue: 350 });

    expect(report.top_products[0]).toMatchObject({ name: "Heater", units: 7, revenue: 490 });
    expect(report.top_customers[0]).toMatchObject({ name: "Bilal Store", orders: 1, revenue: 350 });
    expect(report.top_customers[1]).toMatchObject({ name: "Ayesha Traders", orders: 2, revenue: 210 });
  });

  it("gives the same report when run twice on the same lines", () => {
    const lines = [line(), line({ order_id: "ord-2", order_date: "2026-02-01", revenue: 70, quantity: 1 })];

    expect(summarizeSales(2026, lines)).toEqual(summarizeSales(2026, lines));
  });

  it("says so plainly when a year has no sales", () => {
    const report = summarizeSales(2026, []);
    expect(report.totals.revenue).toBe(0);
    expect(describeReport(report)).toContain("No sales were recorded in this year");
  });

  it("mentions that a truncated read covers only the first pages", () => {
    const report = summarizeSales(2026, [line()], true);
    expect(describeReport(report)).toContain("first 50,000 order lines");
  });
});

describe("approvalDecision", () => {
  const starter = { member: true, role: "member" };
  const admin = { member: true, role: "admin" };

  it("publishes when the starter is a member and the approver is still an admin", () => {
    expect(approvalDecision(starter, admin)).toEqual({ publish: true });
  });

  it("refuses when the approver was demoted after approving", () => {
    const decision = approvalDecision(starter, { member: true, role: "member" });
    expect(decision.publish).toBe(false);
    expect(decision.publish === false && decision.reason).toContain("role is now member");
  });

  it("refuses when the approver left the company", () => {
    const decision = approvalDecision(starter, { member: false, role: null });
    expect(decision.publish).toBe(false);
  });

  it("refuses when the person who started the report was removed", () => {
    const decision = approvalDecision({ member: false, role: null }, admin);
    expect(decision.publish).toBe(false);
    expect(decision.publish === false && decision.reason).toContain("no longer a member");
  });
});

/** ---------------------------------------------------------------------------
 * The tools, through the real MCP handler
 * ------------------------------------------------------------------------- */

type ToolBody = {
  result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> };
  error?: { message: string };
};

const reportRow = (overrides: Partial<ReportRecord> = {}): ReportRecord => ({
  report_id: "rep-1",
  created_by: identity.userId,
  report_year: 2026,
  status: "awaiting_approval",
  current_step: "wait-for-approval",
  summary: summarizeSales(2026, [line()]),
  approver_id: null,
  refusal_reason: null,
  error: null,
  created_at: "2026-12-02T10:00:00+00",
  updated_at: "2026-12-02T10:00:05+00",
  published_at: null,
  ...overrides,
});

function toolDb(options: { report?: Row | null } = {}) {
  const calls: { text: string; params: unknown[] }[] = [];

  const db: Database = {
    async forTenant(_orgId, work) {
      const session: TenantSession = {
        orgId: identity.orgId,
        async query<T extends Row = Row>(text: string, params: unknown[] = []) {
          calls.push({ text, params });
          if (text === INSERT_REPORT_SQL) {
            return [{ report_id: params[1], status: "queued" }] as unknown as T[];
          }
          if (text === REPORT_BY_ID_SQL || text === LATEST_REPORT_SQL) {
            return (options.report ? [options.report] : []) as unknown as T[];
          }
          if (text === MARK_REPORT_STEP_SQL) return [] as T[];
          return [] as T[];
        },
      };
      return work(session);
    },
  };

  return { db, calls };
}

function memoryReports() {
  const started: { id: string; params: { orgId: string; userId: string; requestId: string; year: number } }[] = [];
  const approvals: { id: string; approverId: string }[] = [];

  const runs: ReportRuns = {
    async start(id, params) {
      started.push({ id, params });
    },
    async status() {
      return { status: "waiting", error: null };
    },
    async approve(id, approval) {
      approvals.push({ id, approverId: approval.approverId });
    },
    async cancel() {
      // no-op in tests
    },
  };

  return { runs, started, approvals };
}

async function callTool(
  db: Database,
  reports: ReportRuns,
  name: string,
  args: Record<string, unknown> = {},
  who: Identity = identity,
): Promise<ToolBody> {
  const handler = createMcpHandler(() =>
    createStockroomServer({
      auth: { $context: Promise.resolve({ adapter: {} }) } as unknown as Auth,
      identity: who,
      db,
      state: memoryUserState(),
      queue: memoryQueue(),
      reports,
      env: { CONFIRMATION_SECRET: "test-confirmation-secret" },
    }),
  );

  const response = await handler(
    new Request("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    { BETTER_AUTH_URL: "http://localhost:8787", CONFIRMATION_SECRET: "test-confirmation-secret" } as unknown as Env,
    {} as ExecutionContext,
  );

  expect(response.status).toBe(200);
  return (await response.json()) as ToolBody;
}

describe("start_sales_report", () => {
  it("starts a Workflow for this company and returns its id at once", async () => {
    const { db, calls } = toolDb();
    const reports = memoryReports();
    void calls;

    const body = await callTool(db, reports.runs, "start_sales_report", { year: 2026 });

    expect(body.result?.isError).toBeUndefined();
    expect(reports.started).toHaveLength(1);

    const run = reports.started[0]!;
    expect(run.id).toMatch(/^rep-/);
    expect(run.params).toMatchObject({
      orgId: identity.orgId,
      orgName: identity.orgName,
      userId: identity.userId,
      requestId: run.id,
      year: 2026,
    });

    // The row is written through the tenant router, with the company as $1.
    const insert = calls.find((call) => call.text === INSERT_REPORT_SQL);
    expect(insert?.params[0]).toBe(identity.orgId);
    expect(calls.length).toBeGreaterThan(0);

    expect(body.result?.structuredContent).toMatchObject({ year: 2026, status: "queued" });
  });
});

describe("get_report_status", () => {
  it("shows the current step and the finished summary", async () => {
    const body = await callTool(toolDb({ report: reportRow() }).db, memoryReports().runs, "get_report_status", {
      report_id: "rep-1",
    });

    const text = body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("awaiting approval");
    expect(text).toContain("Current step: wait-for-approval");
    expect(text).toContain("$140 revenue from 1 orders");
    expect(text).toContain("Workflow instance: waiting");
    expect(body.result?.structuredContent).toMatchObject({ awaiting_approval: true });
  });

  it("refuses a report that is not in this company", async () => {
    const body = await callTool(toolDb({ report: null }).db, memoryReports().runs, "get_report_status", {
      report_id: "rep-other",
    });

    expect(body.result?.content?.[0]?.text).toContain("There is no report rep-other");
    expect(body.result?.structuredContent).toMatchObject({ report: null });
  });

  it("scopes every lookup with the company as $1", async () => {
    const { db, calls } = toolDb({ report: reportRow() });
    await callTool(db, memoryReports().runs, "get_report_status", { report_id: "rep-1" });

    const lookup = calls.find((call) => call.text === REPORT_BY_ID_SQL);
    expect(REPORT_BY_ID_SQL).toContain("org_id = $1");
    expect(lookup?.params).toEqual([identity.orgId, "rep-1"]);
  });
});

describe("approve_report", () => {
  it("sends the approval event for an admin", async () => {
    const reports = memoryReports();
    const first = await callTool(toolDb({ report: reportRow() }).db, reports.runs, "approve_report", {
      report_id: "rep-1",
    });
    const token = first.result?.structuredContent?.requestState as string;
    const body = await callTool(toolDb({ report: reportRow() }).db, reports.runs, "approve_report", {
      report_id: "rep-1",
      confirmation_token: token,
      confirmation_text: "PUBLISH REPORT",
    });

    expect(body.result?.isError).toBeUndefined();
    expect(reports.approvals).toEqual([{ id: "rep-1", approverId: identity.userId }]);
    expect(body.result?.structuredContent).toMatchObject({ approval_sent: true });
  });

  it("refuses a member who is not an admin, before sending anything", async () => {
    const reports = memoryReports();
    const body = await callTool(
      toolDb({ report: reportRow() }).db,
      reports.runs,
      "approve_report",
      { report_id: "rep-1" },
      { ...identity, role: "member", userName: "Ayesha" },
    );

    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("Only an admin or owner");
    expect(reports.approvals).toHaveLength(0);
  });

  it("says when the report is already published", async () => {
    const reports = memoryReports();
    const db = toolDb({ report: reportRow({ status: "published", approver_id: "user_admin" }) }).db;
    const first = await callTool(db, reports.runs, "approve_report", { report_id: "rep-1" });
    const token = first.result?.structuredContent?.requestState as string;
    const body = await callTool(db, reports.runs, "approve_report", {
      report_id: "rep-1",
      confirmation_token: token,
      confirmation_text: "PUBLISH REPORT",
    });

    expect(body.result?.content?.[0]?.text).toContain("already published");
    expect(reports.approvals).toHaveLength(0);
  });
});

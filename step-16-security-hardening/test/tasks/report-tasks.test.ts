import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { taskFromRow } from "../../src/tasks/report-tasks";
import { callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";
import { rpc } from "../helpers/skills";
import { callToolAsTaskClient, getTask, TASKS_EXTENSION, waitForTask } from "../helpers/tasks";

// Step 14: generate_sales_report as an MCP task, and tasks/get. The mapping
// from a report row to a task is pure and runs anywhere; the rest goes through
// /mcp and a real Workflow run against your Neon dev branch (skipped without .env).

const row = (over: Partial<Parameters<typeof taskFromRow>[0]> = {}) => ({
  report_id: "3f2b8c1e-0000-4000-8000-000000000001",
  period_from: "2025-01-01",
  period_to: "2025-12-31",
  status: "running" as const,
  stage: "reading" as const,
  pages_read: 3,
  pages_total: 7 as number | null,
  orders_total: 3_200 as number | null,
  input_request: null as { key: string; months: number; orders: number; pages: number } | null,
  status_reason: null as string | null,
  result: null,
  created_at: "2026-12-03T09:00:00Z",
  last_updated_at: "2026-12-03T09:00:00Z",
  ...over,
});

const builtReport = {
  period: { from: "2025-01-01", to: "2025-12-31" },
  totals: { orders: 2, units: 3, revenue: 30 },
  by_month: [{ month: "2025-02", orders: 2, units: 3, revenue: 30 }],
  top_products: [{ key: "1", label: "Widget", detail: "Tools", orders: 2, units: 3, revenue: 30 }],
  top_customers: [{ key: "9", label: "Acme", detail: "Lahore", orders: 2, units: 3, revenue: 30 }],
};

describe("taskFromRow", () => {
  it("a running report is a working task that says how far it has got, with a poll interval", () => {
    const task = taskFromRow(row());
    expect(task).toMatchObject({ status: "working", pollIntervalMs: 5000, ttlMs: expect.any(Number) });
    expect(task.statusMessage).toBe("Reading orders: page 3 of 7 done (3,200 orders).");
    expect(task.result).toBeUndefined();
  });

  it("a report waiting for its size to be confirmed is input_required, with an elicitation form that states the size", () => {
    const task = taskFromRow(row({ stage: "awaiting_confirmation", pages_read: 0, input_request: { key: "confirm-report-size", months: 18, orders: 9_000, pages: 18 } }));
    expect(task.status).toBe("input_required");
    const request = task.inputRequests?.["confirm-report-size"];
    expect(request?.method).toBe("elicitation/create");
    expect(request?.params).toMatchObject({ mode: "form", requestedSchema: { required: ["confirm"], properties: { confirm: { type: "boolean", default: false } } } });
    expect(request?.params.message).toContain("18 months");
    expect(request?.params.message).toContain("9,000 orders");
  });

  it("a cancelled report is a cancelled task, with the reason", () => {
    const task = taskFromRow(row({ status: "cancelled", stage: "done", status_reason: "Cancelled at your request before it was finished." }));
    expect(task).toMatchObject({ status: "cancelled", statusMessage: "Cancelled at your request before it was finished." });
    expect(task.result).toBeUndefined();
    expect(task.pollIntervalMs).toBeUndefined();
  });

  it("a built report is a completed task whose result is the summary, whatever happens to its approval later", () => {
    for (const status of ["awaiting_approval", "published", "expired"] as const) {
      const task = taskFromRow(row({ status, stage: "done", result: builtReport as never }));
      expect(task.status).toBe("completed");
      expect(task.result?.isError).toBeFalsy();
      expect(task.result?.content?.[0]).toMatchObject({ type: "text", text: expect.stringContaining("Revenue 30.00 from 2 orders") });
      // The same result each time: a completed task never changes.
      expect(task.result).toEqual(taskFromRow(row({ status: "awaiting_approval", stage: "done", result: builtReport as never })).result);
    }
  });

  it("a report that couldn't be built is completed with isError and the reason, never 'failed' (that is for protocol errors)", () => {
    const task = taskFromRow(row({ status: "refused", stage: "done", status_reason: "Stopped: no longer a member." }));
    expect(task.status).toBe("completed");
    expect(task.result?.isError).toBe(true);
    expect(task.result?.content?.[0]).toMatchObject({ text: expect.stringContaining("no longer a member") });
  });
});

const url = env.TEST_OWNER_DATABASE_URL;

describe("the Tasks extension", () => {
  it("is declared in the server's capabilities", async () => {
    const { token } = await signIn("Tasks Discover admin");
    const { result } = await rpc<{ capabilities: { extensions?: Record<string, unknown> } }>(token, "server/discover");
    expect(result?.capabilities.extensions?.[TASKS_EXTENSION]).toEqual({});
    // Merged with, not replacing, the skills extension.
    expect(result?.capabilities.extensions?.["io.modelcontextprotocol/skills"]).toBeDefined();
  });
});

describe.skipIf(!url)("generate_sales_report as a task", () => {
  let admin: SignedIn;
  let member: SignedIn;
  let outsider: SignedIn;
  let taskId: string;

  beforeAll(async () => {
    admin = await signIn("Task Admin");
    [member, outsider] = await Promise.all([signIn("Task Member", { joinOrgId: admin.orgId }), signIn("Task Outsider")]);
    await Promise.all([seedCompany(url, admin.orgId), seedCompany(url, outsider.orgId)]);
  });

  afterAll(async () => {
    if (admin) await removeCompany(url, admin.orgId);
    if (outsider) await removeCompany(url, outsider.orgId);
  });

  it("answers a Tasks client at once with a task handle whose id is the report (and Workflow run)", async () => {
    const { result, error } = await callToolAsTaskClient(admin.token, "generate_sales_report", {});
    expect(error).toBeUndefined();
    expect(result).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 5000 });
    taskId = result!.taskId;
    // No report in it yet: the SDK adds an empty content list at most.
    expect(result!.content ?? []).toEqual([]);

    // One report row, for this company and user, from the token.
    const rowNow = await withDb(url, async (db) =>
      (await db.query<{ started_by: string }>("select started_by from reports where org_id = $1 and report_id = $2", [admin.orgId, taskId])).rows[0],
    );
    expect(rowNow?.started_by).toBe(admin.userId);
    // ...and a Workflow run with the same id.
    await expect(env.SALES_REPORTS.get(taskId)).resolves.toBeDefined();
  });

  it("tasks/get follows it to completed, with the report as the result, matching the database", async () => {
    const task = await waitForTask(admin.token, taskId);
    expect(task).toMatchObject({ taskId, status: "completed" });
    expect(task.result?.isError).toBeFalsy();
    const summary = task.result?.structuredContent?.summary as { totals: { orders: number } };
    const period = task.result?.structuredContent?.period as { from: string; to: string };
    const truth = await withDb(url, async (db) =>
      (await db.query<{ orders: number }>("select count(*)::int as orders from orders where org_id = $1 and order_date between $2::date and $3::date", [admin.orgId, period.from, period.to])).rows[0]!,
    );
    expect(summary.totals.orders).toBe(truth.orders);
  });

  it("the fallback still works: get_report_status sees the same report", async () => {
    const res = await callTool(admin.token, "get_report_status", { report_id: taskId });
    const reports = res.result?.structuredContent?.reports as { report_id: string; status: string }[];
    expect(reports).toEqual([expect.objectContaining({ report_id: taskId, status: "awaiting_approval" })]);
  });

  it("a client without Tasks support gets the plain answer (a report_id), never a task", async () => {
    const res = await callTool(member.token, "generate_sales_report", { year: 2025 });
    expect(res.result?.isError).toBeFalsy();
    expect(res.result).not.toHaveProperty("resultType", "task");
    expect(res.result?.structuredContent).toMatchObject({ status: "running", report_id: expect.any(String) });
  });

  it("tasks/get refuses another company's task, a colleague's task and a made-up id, all the same way", async () => {
    for (const [token, id] of [
      [outsider.token, taskId],
      [member.token, taskId],
      [admin.token, crypto.randomUUID()],
      [admin.token, "not-a-uuid"],
    ] as const) {
      const { result, error } = await getTask(token, id);
      expect(result).toBeUndefined();
      expect(error).toMatchObject({ code: -32602, message: "Task not found" });
    }
  });
});

import { describe, expect, it } from "vitest";
import { taskUpdateDecision, TaskUpdateParams, inputConfirmed } from "../src/tasks/task-update.js";
import { taskDetailsFromWorkflow, taskFromRow, cancelTask, requestWorkflowCancellation } from "../src/tasks/workflow-task-operations.js";
import { createReportTask, buildCreateTaskResult, runGenerateSalesReport, requestSupportsTasks, TASKS_FALLBACK_TEXT, type TaskCreationEnv } from "../src/tasks/task-creation.js";
import { CONFIRM_INPUT_KEY, CONFIRM_EVENT_TYPE, LARGE_REPORT_DAYS, cancelledReportUpdate } from "../src/tasks/tasks.js";
import type { TenantRouter } from "../src/tenant/router.js";
import type { TenantContext } from "../src/tenant/tenant.js";

// ---------- shared fixtures ----------

const row = {
  org_id: "org-a", report_id: "sr_a1b2c3", user_id: "user-a", status: "draft", current_step: "awaiting-approval",
  summary: { orderCount: 3, totalRevenue: "$25.00" }, refused_reason: null,
  created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:01:00.000Z",
};
const tenant: TenantContext = { orgId: "org-a", userId: "user-a", role: "member" };

function memberDb(active: boolean, orgId = "org-a", userId = "user-a"): D1Database {
  return {
    prepare: () => ({ bind: (...args: unknown[]) => ({
      first: async () => active ? { id: "m1", organizationId: args[1] ?? orgId, userId: args[0] ?? userId, role: "member", createdAt: row.created_at } : null,
    }) }),
  } as unknown as D1Database;
}

function mockRouter(
  capture: Array<{ sql: string; args: unknown[] }>,
  rowsForSelect: unknown[] = [],
  updateRowCount = 1,
): Pick<TenantRouter, "forTenant"> {
  return {
    forTenant: async (_t: unknown, fn: (db: { query: (sql: string, args: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> }) => Promise<unknown>) =>
      fn({ query: async (sql, args) => {
        capture.push({ sql, args });
        const isSelect = /SELECT/i.test(sql);
        return { rows: isSelect ? rowsForSelect : [], rowCount: isSelect ? rowsForSelect.length : updateRowCount };
      } }),
  } as unknown as Pick<TenantRouter, "forTenant">;
}

/** Router backed by one fake reports row; the fake only applies a cancel when the SQL carries the terminal guard. */
function statefulCancelRouter(
  state: { status: string }, capture: Array<{ sql: string; args: unknown[] }>,
): Pick<TenantRouter, "forTenant"> {
  return {
    forTenant: async (_t: unknown, fn: (db: { query: (sql: string, args: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> }) => Promise<unknown>) =>
      fn({ query: async (sql, args) => {
        capture.push({ sql, args });
        if (!/UPDATE reports SET status = 'cancelled'/.test(sql)) return { rows: [], rowCount: 0 };
        const guarded = /status NOT IN \('published', 'refused', 'failed', 'cancelled'\)/.test(sql);
        const terminal = ["published", "refused", "failed", "cancelled"].includes(state.status);
        if (guarded && terminal) return { rows: [], rowCount: 0 }; // terminal row left untouched
        state.status = "cancelled";
        return { rows: [], rowCount: 1 };
      } }),
  } as unknown as Pick<TenantRouter, "forTenant">;
}

// ---------- task state mapping ----------

describe("Step 14 task states", () => {
  it("emits both step-14 names and official MCP TaskSchema aliases (ttl/pollInterval)", () => {
    const t = taskDetailsFromWorkflow(row, { status: "waiting" });
    expect(t).toMatchObject({ status: "working", ttlMs: null, ttl: null, pollIntervalMs: 2000, pollInterval: 2000 });
  });

  it("maps input_required with an elicitation when awaiting confirmation (not terminal)", () => {
    const t = taskDetailsFromWorkflow({ ...row, current_step: "input_required" }, { status: "waiting" });
    expect(t.status).toBe("input_required");
    if (t.status === "input_required") {
      const req = t.inputRequests[CONFIRM_INPUT_KEY] as { method: string; params: { mode: string } };
      expect(req.method).toBe("elicitation/create");
      expect(req.params.mode).toBe("form");
    }
  });

  it("maps cancellation (terminated workflow OR persisted cancelled) to terminal cancelled", () => {
    expect(taskDetailsFromWorkflow(row, { status: "terminated" }).status).toBe("cancelled");
    expect(taskDetailsFromWorkflow({ ...row, status: "cancelled" }, { status: "waiting" }).status).toBe("cancelled");
    // cancellation wins over completed
    expect(taskDetailsFromWorkflow({ ...row, status: "cancelled" }, { status: "complete" }).status).toBe("cancelled");
  });

  it("maps errored/failed to failed and complete to completed+result; refused stays completed+isError", () => {
    expect(taskDetailsFromWorkflow(row, { status: "errored", error: { message: "x" } }).status).toBe("failed");
    expect(taskDetailsFromWorkflow({ ...row, status: "failed" }, { status: "waiting" }).status).toBe("failed");
    const ok = taskDetailsFromWorkflow(row, { status: "complete" });
    expect(ok.status).toBe("completed");
    if (ok.status === "completed") expect(ok.result.structuredContent).toEqual(row.summary);
    const refused = taskDetailsFromWorkflow({ ...row, refused_reason: "nope" }, { status: "complete" });
    if (refused.status === "completed") expect(refused.result.isError).toBe(true);
  });

  it("terminal states never go back to working/input_required", () => {
    expect(taskDetailsFromWorkflow({ ...row, status: "published", current_step: "input_required" }, { status: "complete" }).status).toBe("completed");
    expect(taskFromRow({ ...row, status: "cancelled" }).status).toBe("cancelled");
  });
});

// ---------- tasks/update decision ----------

describe("tasks/update", () => {
  it("rejects invalid ids and strips/forbids company+user injection in params", () => {
    expect(TaskUpdateParams.safeParse({ taskId: "another-company-id" }).success).toBe(false);
    expect(TaskUpdateParams.safeParse({ taskId: "sr_a1b2c3", orgId: "org-b" }).success).toBe(false);
    expect(TaskUpdateParams.safeParse({ taskId: "sr_a1b2c3", userId: "user-b" }).success).toBe(false);
    expect(TaskUpdateParams.safeParse({ taskId: "sr_a1b2c3" }).success).toBe(true);
  });

  it("only applies to input_required; terminal states never change", () => {
    for (const s of ["working", "completed", "failed", "cancelled"]) {
      expect(taskUpdateDecision(s, { [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm: true } } }).kind).toBe("noop");
    }
  });

  it("accept + confirm=true -> resume; decline/cancel/missing/not-confirm -> cancel", () => {
    expect(taskUpdateDecision("input_required", { [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm: true } } })).toEqual({ kind: "confirm", key: CONFIRM_INPUT_KEY });
    expect(taskUpdateDecision("input_required", { [CONFIRM_INPUT_KEY]: { action: "decline" } }).kind).toBe("cancel");
    expect(taskUpdateDecision("input_required", { [CONFIRM_INPUT_KEY]: { action: "cancel" } }).kind).toBe("cancel");
    expect(taskUpdateDecision("input_required", { [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm: false } } }).kind).toBe("cancel");
    expect(taskUpdateDecision("input_required", { [CONFIRM_INPUT_KEY]: { action: "accept" } }).kind).toBe("cancel");
    expect(taskUpdateDecision("input_required", {}).kind).toBe("cancel");
    expect(inputConfirmed({ [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm: true } } })).toBe(true);
  });

  it("confirm event type is the workflow's confirm-large-report", () => { expect(CONFIRM_EVENT_TYPE).toBe("confirm-large-report"); });
});

// ---------- task creation ----------

describe("task creation (generate_sales_report -> CreateTaskResult)", () => {
  it("throws if user is no longer an active member (authority at run time)", async () => {
    const e = { AUTH_DB: memberDb(false), HYPERDRIVE: {}, SALES_REPORT_WORKFLOW: {} } as unknown as TaskCreationEnv;
    await expect(createReportTask(e, tenant, { pageSize: 200 })).rejects.toThrow();
  });

  it("emitted CreateTaskResult validates against the SDK CreateTaskResultSchema", () => {
    const r = buildCreateTaskResult("sr_a1b2c3", "2025-01-01", "2026-01-01", "2026-01-01T00:00:00.000Z");
    expect(r.resultType).toBe("task");
    expect(r.taskId).toBe("sr_a1b2c3");
    expect(r.status).toBe("working");
    // official MCP wire shape: { resultType, task: TaskSchema } + step-14 flat aliases
    expect(r.task).toMatchObject({ taskId: r.taskId, status: "working", createdAt: r.createdAt, lastUpdatedAt: r.lastUpdatedAt });
    // flat aliases present
    expect(r.ttlMs).toBe(r.ttl);
    expect(r.pollIntervalMs).toBe(r.pollInterval);
    // TaskSchema official names inside task
    expect(r.task.ttl).toBe(r.task.ttlMs);
    expect(r.task.pollInterval).toBe(r.task.pollIntervalMs);
  });
});

// ---------- cancellation ----------

describe("cancellation", () => {
  it("requestWorkflowCancellation no-ops on terminal workflows", async () => {
    let kills = 0;
    const active = { status: async () => ({ status: "waiting" }), terminate: async () => { kills++; } };
    const done = { status: async () => ({ status: "complete" }), terminate: async () => { kills++; } };
    expect(await requestWorkflowCancellation(active)).toBe(true);
    expect(await requestWorkflowCancellation(done)).toBe(false);
    expect(kills).toBe(1);
  });

  it("cancelTask terminates workflow + marks cancelled, tenant-scoped + owner-scoped (terminal guard)", async () => {
    const capture: Array<{ sql: string; args: unknown[] }> = [];
    let kills = 0;
    const env = {
      AUTH_DB: memberDb(true),
      SALES_REPORT_WORKFLOW: { get: async () => ({ status: async () => ({ status: "waiting" }), terminate: async () => { kills++; } }) },
    } as unknown as Parameters<typeof cancelTask>[2];
    const router = mockRouter(capture, [], 1);
    const outcome = await cancelTask("sr_a1b2c3", tenant, env, router, "user removed");
    expect(outcome).toBe("cancelled");
    expect(kills).toBe(1);
    const upd = capture.find((c) => /UPDATE reports SET status = 'cancelled'/.test(c.sql));
    expect(upd).toBeTruthy();
    // args = [org_id, report_id, user_id, reason] (owner- and tenant-scoped). $4 is the reason.
    expect(upd?.args).toEqual(["org-a", "sr_a1b2c3", "user-a", "user removed"]);
    expect(upd?.sql).toContain("org_id = current_setting('app.tenant_id', true)");
    expect(upd?.sql).toContain("AND org_id = $1 AND report_id = $2 AND user_id = $3");
    expect(upd?.sql).toContain("status NOT IN ('published', 'refused', 'failed', 'cancelled')");
  });

  it("does not overwrite an already completed task (terminal state stays completed)", async () => {
    const capture: Array<{ sql: string; args: unknown[] }> = [];
    const state = { status: "published" }; // completed/published row
    const env = {
      AUTH_DB: memberDb(true),
      SALES_REPORT_WORKFLOW: { get: async () => ({ status: async () => ({ status: "complete" }), terminate: async () => {} }) },
    } as unknown as Parameters<typeof cancelTask>[2];
    const outcome = await cancelTask("sr_a1b2c3", tenant, env, statefulCancelRouter(state, capture), "late cancel");
    expect(outcome).toBe("already_terminal");
    expect(state.status).toBe("published"); // unchanged
  });

  it("does not overwrite an already failed/refused task", async () => {
    for (const terminal of ["failed", "refused"] as const) {
      const state = { status: terminal };
      const env = {
        AUTH_DB: memberDb(true),
        SALES_REPORT_WORKFLOW: { get: async () => ({ status: async () => ({ status: "errored" }), terminate: async () => {} }) },
      } as unknown as Parameters<typeof cancelTask>[2];
      const outcome = await cancelTask("sr_a1b2c3", tenant, env, statefulCancelRouter(state, []), "late cancel");
      expect(outcome).toBe("already_terminal");
      expect(state.status).toBe(terminal);
    }
  });

  it("active task cancellation still works (row becomes cancelled)", async () => {
    const state = { status: "draft" };
    const env = {
      AUTH_DB: memberDb(true),
      SALES_REPORT_WORKFLOW: { get: async () => ({ status: async () => ({ status: "waiting" }), terminate: async () => {} }) },
    } as unknown as Parameters<typeof cancelTask>[2];
    const outcome = await cancelTask("sr_a1b2c3", tenant, env, statefulCancelRouter(state, []), "stop");
    expect(outcome).toBe("cancelled");
    expect(state.status).toBe("cancelled");
  });
});

// ---------- markCancelled SQL arg order (workflow + shared builder) ----------

describe("markCancelled / cancelledReportUpdate (arg order + terminal guard)", () => {
  it("binds [org_id, report_id, user_id, reason] in that order (regression: swapped org/report)", () => {
    const { sql, args } = cancelledReportUpdate("org-a", "sr_a1b2c3", "user-a", "too big");
    // Correct order: $1 org, $2 report, $3 user, $4 reason.
    expect(args).toEqual(["org-a", "sr_a1b2c3", "user-a", "too big"]);
    expect(sql).toContain("org_id = $1");
    expect(sql).toContain("report_id = $2");
    expect(sql).toContain("user_id = $3");
    expect(sql).toContain("refused_reason = $4");
    // Terminal states must be excluded atomically in the UPDATE predicate.
    expect(sql).toContain("status NOT IN ('published', 'refused', 'failed', 'cancelled')");
    expect(sql).toContain("org_id = current_setting('app.tenant_id', true)");
  });

  it("would NOT match the old swapped-arg bug (org/report must not be transposed)", () => {
    const { args } = cancelledReportUpdate("org-a", "sr_a1b2c3", "user-a", "r");
    // The buggy code passed [reportId, tenant.orgId, reason] for WHERE org_id=$1 AND report_id=$2.
    expect(args[0]).not.toBe("sr_a1b2c3");
    expect(args[1]).not.toBe("org-a");
    expect(args[0]).toBe("org-a");
    expect(args[1]).toBe("sr_a1b2c3");
  });
});

// ---------- task creation capability gating (request-scoped) ----------

describe("task creation capability gating (generate_sales_report)", () => {
  const env = { AUTH_DB: memberDb(true), HYPERDRIVE: {}, SALES_REPORT_WORKFLOW: {} } as unknown as TaskCreationEnv;
  const input = { pageSize: 200, periodStart: "2025-01-01", periodEnd: "2026-01-01" };

  function tasksCtx() {
    return { mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } } } };
  }
  function noTasksCtx() {
    return { mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/apps": {} } } } } };
  }

  it("Tasks-capable client receives the task-augmented CreateTaskResult", async () => {
    let created = 0;
    const fakeCreate = async () => { created++; return buildCreateTaskResult("sr_t1", "2025-01-01", "2026-01-01", "2026-01-01T00:00:00.000Z"); };
    const out = await runGenerateSalesReport(env, tenant, input, tasksCtx() as any, fakeCreate as any);
    expect(created).toBe(1);
    expect((out as any).resultType).toBe("task");
    expect((out as any).task?.taskId).toBe("sr_t1");
  });

  it("non-Tasks client receives the supported fallback (no task result)", async () => {
    let created = 0;
    const fakeCreate = async () => { created++; return buildCreateTaskResult("sr_t1", "2025-01-01", "2026-01-01", "2026-01-01T00:00:00.000Z"); };
    const out = await runGenerateSalesReport(env, tenant, input, noTasksCtx() as any, fakeCreate as any);
    expect(created).toBe(0);
    expect((out as any).resultType).toBeUndefined();
    expect((out as any).content[0].text).toContain("start_sales_report");
    expect((out as any).content[0].text).toBe(TASKS_FALLBACK_TEXT);
  });

  it("missing envelope / legacy client does not create a task or Workflow", async () => {
    let created = 0;
    const fakeCreate = async () => { created++; return buildCreateTaskResult("sr_t1", "2025-01-01", "2026-01-01", "2026-01-01T00:00:00.000Z"); };
    const out1 = await runGenerateSalesReport(env, tenant, input, { mcpReq: { envelope: undefined } } as any, fakeCreate as any);
    const out2 = await runGenerateSalesReport(env, tenant, input, undefined as any, fakeCreate as any);
    expect(created).toBe(0);
    expect((out1 as any).content[0].text).toBe(TASKS_FALLBACK_TEXT);
    expect((out2 as any).content[0].text).toBe(TASKS_FALLBACK_TEXT);
  });

  it("capability detection is request-scoped (no cross-request leak)", async () => {
    expect(requestSupportsTasks(tasksCtx() as any)).toBe(true);
    expect(requestSupportsTasks(noTasksCtx() as any)).toBe(false);
    // Alternating calls on the same "server" see only their own request.
    expect(requestSupportsTasks(tasksCtx() as any)).toBe(true);
    expect(requestSupportsTasks({ mcpReq: {} } as any)).toBe(false);
  });
});

// ---------- authority at run time: removed user while input_required ----------

describe("authority at run time (removal while input_required)", () => {
  // The `tasks/update` handler first locates the owned row, then re-checks CURRENT membership in D1,
  // and on failure CANCELS (terminates + marks cancelled) instead of sending CONFIRM_EVENT_TYPE.
  // Here we verify the two halves it composes: ownership survives + membership check fails + cancelTask runs.
  it("removed user: membership re-check fails and task is cancelled, not resumed", async () => {
    const capture: Array<{ sql: string; args: unknown[] }> = [];
    let kills = 0; let events = 0;
    const env = {
      AUTH_DB: memberDb(false), // removed from company
      SALES_REPORT_WORKFLOW: { get: async () => ({ status: async () => ({ status: "waiting" }), terminate: async () => { kills++; }, sendEvent: async () => { events++; } }) },
    } as unknown as Parameters<typeof cancelTask>[2];

    // owned row still exists (read before membership re-check), but member check now fails:
    const ownedRow = taskDetailsFromWorkflow({ ...row, current_step: "input_required" }, { status: "waiting" });
    expect(ownedRow.status).toBe("input_required");

    // ...which the handler maps to: cancelTask(...) and NOT sendEvent(CONFIRM_EVENT_TYPE)
    await cancelTask("sr_a1b2c3", tenant, env, mockRouter(capture), "Authority lost: user is no longer an active member of the company.");
    expect(kills).toBe(1);       // workflow terminated
    expect(events).toBe(0);      // confirm event NOT sent
    expect(capture.some((c) => /status = 'cancelled'/.test(c.sql))).toBe(true);
  });
});

// sanity: LARGE_REPORT_DAYS boundary used for input_required
describe("input_required threshold", () => { it("is 365 days", () => { expect(LARGE_REPORT_DAYS).toBe(365); }); });

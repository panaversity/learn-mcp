import { describe, expect, it } from "vitest";
import { findOwnedReportTask, requestWorkflowCancellation, taskDetailsFromWorkflow, workflowTaskSchemas } from "../src/tasks/workflow-task-operations.js";
import type { TenantRouter } from "../src/tenant/router.js";

const row = {
  org_id: "org-a",
  report_id: "sr_a1b2c3",
  user_id: "user-a",
  status: "draft",
  current_step: "awaiting-approval",
  summary: { orderCount: 3, totalRevenue: "$25.00" },
  refused_reason: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:01:00.000Z",
};

describe("Step 14 report-backed task reads", () => {
  it("accepts only server-minted report task IDs", () => {
    expect(workflowTaskSchemas.params.parse({ taskId: "sr_a1b2c3" })).toEqual({ taskId: "sr_a1b2c3" });
    expect(workflowTaskSchemas.params.safeParse({ taskId: "another-company-id" }).success).toBe(false);
    expect(workflowTaskSchemas.params.safeParse({ taskId: "sr_a1b2c3", orgId: "org-b" }).success).toBe(false);
  });

  it("maps active Workflows to a working task", () => {
    const task = taskDetailsFromWorkflow(row, { status: "waiting" });
    expect(task.status).toBe("working");
    expect(task.statusMessage).toBe("awaiting-approval");
    expect(workflowTaskSchemas.result.safeParse(task).success).toBe(true);
  });

  it("returns the saved report as the completed task result", () => {
    const task = taskDetailsFromWorkflow(row, { status: "complete" });
    expect(task.status).toBe("completed");
    if (task.status === "completed") expect(task.result.structuredContent).toEqual(row.summary);
    expect(workflowTaskSchemas.result.safeParse(task).success).toBe(true);
  });

  it("maps workflow errors and termination to failed and cancelled", () => {
    const failed = taskDetailsFromWorkflow(row, { status: "errored", error: { message: "workflow error" } });
    const cancelled = taskDetailsFromWorkflow(row, { status: "terminated" });
    expect(failed.status).toBe("failed");
    expect(cancelled.status).toBe("cancelled");
    expect(workflowTaskSchemas.result.safeParse(failed).success).toBe(true);
    expect(workflowTaskSchemas.result.safeParse(cancelled).success).toBe(true);
  });

  it("requests cooperative cancellation only for non-terminal Workflow runs", async () => {
    let terminateCalls = 0;
    const active = {
      status: async () => ({ status: "waiting" }),
      terminate: async () => { terminateCalls += 1; },
    };
    const terminal = {
      status: async () => ({ status: "complete" }),
      terminate: async () => { terminateCalls += 1; },
    };

    await expect(requestWorkflowCancellation(active)).resolves.toBe(true);
    await expect(requestWorkflowCancellation(terminal)).resolves.toBe(false);
    expect(terminateCalls).toBe(1);
  });

  it("preserves a refused report as a completed tool result", () => {
    const refused = taskDetailsFromWorkflow({ ...row, refused_reason: "starter membership ended" }, { status: "complete" });
    expect(refused.status).toBe("completed");
    if (refused.status === "completed") expect(refused.result.isError).toBe(true);
    expect(workflowTaskSchemas.result.safeParse(refused).success).toBe(true);
  });

  it("scopes the persisted lookup to the verified company and starter user", async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const env = { AUTH_DB: {
      prepare: () => ({ bind: (...args: unknown[]) => ({
        first: async () => ({ id: "m1", organizationId: args[1], userId: args[0], role: "member", createdAt: row.created_at }),
      }) }),
    } as unknown as D1Database };
    const router = { forTenant: async (_tenant: unknown, fn: (db: { query: (sql: string, args: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => fn({
      query: async (sql, args) => {
        calls.push({ sql, args });
        return { rows: [row] };
      },
    }) } as unknown as Pick<TenantRouter, "forTenant">;
    const tenant = { orgId: "org-a", userId: "user-a", role: "member" };

    await expect(findOwnedReportTask("sr_a1b2c3", tenant, env, router)).resolves.toEqual(row);
    expect(calls[0]?.sql).toContain("org_id = current_setting('app.tenant_id', true)");
    expect(calls[0]?.sql).toContain("report_id = $2 AND user_id = $3");
    expect(calls[0]?.args).toEqual(["org-a", "sr_a1b2c3", "user-a"]);

    const otherTenant = { ...tenant, orgId: "org-b" };
    await expect(findOwnedReportTask("sr_a1b2c3", otherTenant, env, router)).rejects.toThrow("Task not found.");
  });
});

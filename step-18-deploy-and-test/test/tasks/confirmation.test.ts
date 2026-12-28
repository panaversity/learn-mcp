import { env } from "cloudflare:workers";
import { introspectWorkflowInstance, type WorkflowInstanceModifier } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { CONFIRM_EVENT, CONFIRM_KEY, REPORT_PARAMS_VERSION, type ConfirmEvent, type ReportParams, type RunOutcome } from "../../src/reports";
import { periodFor } from "../../src/reports/start";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";
import { callToolAsTaskClient, cancelTask, getTask, updateTask, waitForTask } from "../helpers/tasks";
import { callTool } from "../helpers/mcp";

// Step 14, prompt 4: a report over a year asks the user to confirm its size
// (input_required, answered with tasks/update), and tasks/cancel stops a
// report by terminating its Workflow run. Through /mcp as a Tasks client, and
// at the Workflow itself with the Vitest plugin's introspection. Without .env
// the database parts are skipped.

describe("periodFor with months", () => {
  const now = new Date("2026-12-03T06:00:00Z");
  it("gives the last N full months", () => {
    expect(periodFor(undefined, now, 18)).toEqual({ from: "2025-06-01", to: "2026-11-30" });
    expect(periodFor(undefined, now, 1)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodFor(undefined, now, 24)).toEqual({ from: "2024-12-01", to: "2026-11-30" });
  });
});

const url = env.TEST_OWNER_DATABASE_URL;

type Row = { status: string; stage: string; status_reason: string | null; input_request: unknown; pages_read: number };
const reportRow = (orgId: string, reportId: string) =>
  withDb(url, async (db) =>
    (await db.query<Row>("select status, stage, status_reason, input_request, pages_read from reports where org_id = $1 and report_id = $2", [orgId, reportId])).rows[0]!,
  );

/** The Workflow run's own status, as Cloudflare reports it. */
const runStatus = async (id: string) => (await (await env.SALES_REPORTS.get(id)).status()).status;

/** A run that hasn't ended: still going, or paused on an event. */
const ALIVE = ["queued", "running", "waiting"];

/**
 * Waits until the run has the given status. The report row can say "asking"
 * or "cancelled" a moment before the run itself gets there.
 */
async function untilRun(id: string, status: string): Promise<string> {
  let now = await runStatus(id);
  for (let i = 0; i < 40 && now !== status; i++) {
    await new Promise((r) => setTimeout(r, 250));
    now = await runStatus(id);
  }
  return now;
}

const accept = (confirm: boolean) => ({ [CONFIRM_KEY]: { action: "accept", content: { confirm } } });

// Each test waits for a real run to reach its question (three Workflow steps,
// each a round trip to Neon) before it starts, so they get longer than the default.
describe.skipIf(!url)("an 18-month report as a task", { timeout: 60_000 }, () => {
  let user: SignedIn;
  let colleague: SignedIn;
  let outsider: SignedIn;

  beforeAll(async () => {
    user = await signIn("Confirm Admin");
    [colleague, outsider] = await Promise.all([signIn("Confirm Colleague", { joinOrgId: user.orgId }), signIn("Confirm Outsider")]);
    await Promise.all([seedCompany(url, user.orgId), seedCompany(url, outsider.orgId)]);
  });

  afterAll(async () => {
    if (user) await removeCompany(url, user.orgId);
    if (outsider) await removeCompany(url, outsider.orgId);
  });

  // Each user may build one report at a time, so a test that stops early must
  // not leave one running for the next test.
  afterEach(async () => {
    await withDb(url, (db) => db.query("update reports set status = 'cancelled', stage = 'done', input_request = null where org_id = $1 and status = 'running'", [user.orgId]));
  });

  /** Starts an 18-month report as a task and waits until it asks for confirmation. */
  async function startLong(starter: SignedIn): Promise<string> {
    const { result, error } = await callToolAsTaskClient(starter.token, "generate_sales_report", { months: 18 });
    expect(error).toBeUndefined();
    expect(result).toMatchObject({ resultType: "task", status: "working" });
    const task = await waitForTask(starter.token, result!.taskId);
    expect(task.status).toBe("input_required");
    return result!.taskId;
  }

  it("asks first: input_required, with a form stating the size; nothing is read yet", async () => {
    const taskId = await startLong(user);
    const { result } = await getTask(user.token, taskId);
    const form = (result as unknown as { inputRequests: Record<string, { method: string; params: { message: string } }> }).inputRequests[CONFIRM_KEY]!;
    expect(form.method).toBe("elicitation/create");
    expect(form.params.message).toMatch(/18 months .* more than a year: [\d,]+ orders/);
    expect((await reportRow(user.orgId, taskId)).pages_read).toBe(0);
    // The run is alive, paused on the question (locally it may still say "running").
    expect(ALIVE).toContain(await runStatus(taskId));
    await cancelTask(user.token, taskId);
  });

  it("someone else's answer is refused: another company and a colleague get 'Task not found', and the task still waits", async () => {
    const taskId = await startLong(user);
    for (const other of [outsider, colleague]) {
      const { error } = await updateTask(other.token, taskId, accept(true));
      expect(error).toMatchObject({ code: -32602, message: "Task not found" });
    }
    expect((await getTask(user.token, taskId)).result?.status).toBe("input_required");
    await cancelTask(user.token, taskId);
  });

  it("confirmed: the task goes back to working, then completes with the report", async () => {
    const taskId = await startLong(user);
    const { result, error } = await updateTask(user.token, taskId, accept(true));
    expect(error).toBeUndefined();
    expect(result).toBeDefined();
    // The question is closed at once, so the client doesn't ask twice.
    expect((await getTask(user.token, taskId)).result?.status).not.toBe("input_required");
    const task = await waitForTask(user.token, taskId);
    expect(task.status).toBe("completed");
    expect(task.result?.isError).toBeFalsy();
    expect(task.result?.content?.[0]?.text).toContain("is built");
  });

  it("declined: the task is cancelled with a reason, and the run ends", async () => {
    const taskId = await startLong(user);
    await updateTask(user.token, taskId, { [CONFIRM_KEY]: { action: "decline" } });
    const task = await waitForTask(user.token, taskId);
    expect(task).toMatchObject({ status: "cancelled", statusMessage: expect.stringMatching(/you chose not to build/) });
    expect(await untilRun(taskId, "complete")).toBe("complete");
  });

  it("a malformed answer is refused and the question stays open; an answer to no open question is ignored", async () => {
    const taskId = await startLong(user);
    const bad = await updateTask(user.token, taskId, { [CONFIRM_KEY]: { yes: true } });
    expect(bad.error).toMatchObject({ code: -32602 });
    expect((await getTask(user.token, taskId)).result?.status).toBe("input_required");
    const other = await updateTask(user.token, taskId, { "some-other-key": { action: "accept" } });
    expect(other.error).toBeUndefined();
    expect((await getTask(user.token, taskId)).result?.status).toBe("input_required");
    await cancelTask(user.token, taskId);
  });

  it("tasks/cancel marks the report cancelled and terminates its Workflow run; cancelling again changes nothing", async () => {
    const taskId = await startLong(user);
    const { error } = await cancelTask(user.token, taskId);
    expect(error).toBeUndefined();
    expect((await getTask(user.token, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: expect.stringMatching(/at your request/) });
    expect(await reportRow(user.orgId, taskId)).toMatchObject({ status: "cancelled", stage: "done", input_request: null });
    expect(await untilRun(taskId, "terminated")).toBe("terminated");
    expect((await cancelTask(user.token, taskId)).error).toBeUndefined();
    expect((await getTask(user.token, taskId)).result?.status).toBe("cancelled");
  });

  it("tasks/cancel on another company's task, or a colleague's, is 'Task not found' and stops nothing", async () => {
    const taskId = await startLong(user);
    for (const other of [outsider, colleague]) {
      expect((await cancelTask(other.token, taskId)).error).toMatchObject({ code: -32602, message: "Task not found" });
    }
    expect(ALIVE).toContain(await runStatus(taskId));
    expect((await getTask(user.token, taskId)).result?.status).toBe("input_required");
    await cancelTask(user.token, taskId);
  });

  it("a client without Tasks can't start a report over 12 months (it couldn't confirm it)", async () => {
    const res = await callTool(colleague.token, "generate_sales_report", { months: 18 });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toMatch(/doesn't support MCP tasks/);
  });
});

describe.skipIf(!url)("the confirmation step of the Workflow (authority at run time)", () => {
  let owner: SignedIn;
  let outsider: SignedIn;

  beforeAll(async () => {
    [owner, outsider] = await Promise.all([signIn("Confirm Owner"), signIn("Confirm Stranger")]);
    await seedCompany(url, owner.orgId);
  });

  afterAll(async () => {
    if (owner) await removeCompany(url, owner.orgId);
  });

  const answerFrom = (who: SignedIn, confirmed = true): { type: string; payload: ConfirmEvent } => ({
    type: CONFIRM_EVENT,
    payload: { v: REPORT_PARAMS_VERSION, key: CONFIRM_KEY, confirmed, responder: { orgId: who.orgId, userId: who.userId, requestId: "answer-request" } },
  });

  /** Records an 18-month report for `starter`, runs it with the given test changes, and returns its outcome and row. */
  async function runLong(starter: SignedIn, modify: (m: WorkflowInstanceModifier) => Promise<void>, before?: () => Promise<void>) {
    const reportId = crypto.randomUUID();
    const period = periodFor(undefined, new Date(), 18)!;
    await withDb(url, (db) =>
      db.query("insert into reports (org_id, report_id, started_by, request_id, period_from, period_to) values ($1, $2, $3, 'test-request', $4, $5)", [starter.orgId, reportId, starter.userId, period.from, period.to]),
    );
    const params: ReportParams = { v: REPORT_PARAMS_VERSION, tenant: { orgId: owner.orgId, userId: starter.userId, requestId: "test-request" }, reportId, ...period };
    const instance = await introspectWorkflowInstance(env.SALES_REPORTS, reportId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await modify(m);
      });
      await before?.();
      await env.SALES_REPORTS.create({ id: reportId, params });
      await instance.waitForStatus("complete");
      return { output: (await instance.getOutput()) as RunOutcome, row: await reportRow(owner.orgId, reportId) };
    } finally {
      await instance.dispose();
    }
  }

  it("a user removed from the company while the task waited is cancelled with a clear reason, and nothing is read", async () => {
    const leaver = await signIn("Confirm Leaver", { joinOrgId: owner.orgId });
    const run = await runLong(
      leaver,
      async (m) => {
        // The run started (and asked) while the user was still a member...
        await m.mockStepResult({ name: "check-starter" }, { ok: true, databaseBinding: "HYPERDRIVE" });
        // ...and the user's "yes" arrives after they were removed.
        await m.mockEvent(answerFrom(leaver));
      },
      async () => {
        await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(leaver.userId, owner.orgId).run();
      },
    );
    expect(run.output).toEqual({ status: "cancelled", reportId: expect.any(String) });
    expect(run.row).toMatchObject({ status: "cancelled", pages_read: 0, status_reason: expect.stringMatching(/was removed from the company while it waited/) });
  });

  it("an answer from anyone but the starter (here, another company's user) cancels it instead of building it", async () => {
    const run = await runLong(owner, (m) => m.mockEvent(answerFrom(outsider)));
    expect(run.output.status).toBe("cancelled");
    expect(run.row.status_reason).toMatch(/didn't come from the user who started/);
  });

  it("no answer in time: cancelled, saying so", async () => {
    const run = await runLong(owner, (m) => m.forceEventTimeout({ name: "wait-for-confirmation" }));
    expect(run.output.status).toBe("cancelled");
    expect(run.row.status_reason).toMatch(/nobody confirmed/);
  });

  it("the starter's yes, still a member: it reads the orders and builds the report", async () => {
    const run = await runLong(owner, async (m) => {
      await m.mockEvent(answerFrom(owner));
      // Stop at the approval wait: building is what this test is about.
      await m.forceEventTimeout({ name: "wait-for-approval" });
    });
    expect(run.output.status).toBe("expired");
    expect(run.row.pages_read).toBeGreaterThanOrEqual(1);
  });
});

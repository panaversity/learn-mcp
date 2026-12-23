import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { databaseUrlFor, placementOf } from "../db/router";
import { forTenant } from "../db/tenant";
import { resolveTenant } from "../tenant";
import { mergePages, type PageTotals } from "./aggregate";
import { APPROVAL_EVENT, APPROVAL_TIMEOUT, approvalEventSchema, reportParamsSchema, type ApprovalEvent, type ReportParams } from "./params";
import { loadReport, MAX_PAGES, publishReport, readOrdersPage, recordProgress, saveResult, stopReport, type PageCursor } from "./store";

/**
 * Step 13: generate_sales_report, a Cloudflare Workflow.
 *
 * A report reads a year of orders, which can take longer than one tool call
 * should, so start_sales_report records it and starts a run of this Workflow,
 * then answers at once. The run lives in THIS Worker (wrangler.jsonc,
 * "workflows"), next to the /mcp server that starts it and the tools that
 * check on it.
 *
 * DURABLE EXECUTION. Cloudflare saves the result of every finished step. If
 * the run is interrupted (a restart, a deploy, a crash), Cloudflare calls
 * run() again from the top, and each step that already finished hands back
 * its saved result instead of running again. So:
 *   * anything needed later must come out of a step's return value, never a
 *     variable set outside a step;
 *   * step names must be the same on every replay (read-orders-page-3, never
 *     anything built from the clock or a random number);
 *   * a step can still run MORE THAN ONCE (it failed and is retried, or it
 *     finished but the result wasn't saved before a crash), so every step must
 *     be safe to repeat: that is what "idempotent" means here.
 *
 * WHO THE RUN IS FOR. The params carry the tenant envelope (company, user,
 * request) from the verified token of the request that started it. Every
 * database step reaches the company's database through the tenant router and
 * runs its queries in forTenant(), with the company from that envelope. The
 * starter's membership is re-checked in the auth database before the run
 * reads anything and again right before it saves: the run can last minutes,
 * and the user may have been removed meanwhile.
 *
 * THE STEPS, and why each is safe to repeat:
 *   1. check-starter       reads only, plus a "refused" write that changes a
 *                          running report only once (status = 'running').
 *   2. read-orders-page-N  reads one fixed page of orders (same cursor, same
 *                          order, same rows on a replay); its one write,
 *                          pages_read = greatest(pages_read, N), gives the same
 *                          row however many times it runs.
 *   3. compute-totals      a pure function of the saved page totals: same
 *                          input, same output, nothing written.
 *   4. save-report         "update ... where status = 'running'": the first run
 *                          moves the report to awaiting_approval, a repeat
 *                          matches no row.
 *   5. wait-for-approval   step.waitForEvent: not a step.do, nothing to repeat.
 *                          Cloudflare saves the event it received.
 *      expire-report       (on timeout) stopReport only changes a report that
 *                          hasn't ended.
 *   6. publish-report      re-checks the approver and the starter, then
 *                          "update ... where status = 'awaiting_approval'":
 *                          a repeat matches no row.
 *   record-failure         stopReport only changes a report that hasn't ended.
 */

export const SALES_REPORT_WORKFLOW = "learn-mcp-step-13-sales-report";

/**
 * Retries for steps that use the database: 5 more tries, waiting 10 s, 20 s,
 * 40 s, 80 s and 160 s, which rides out Neon waking up or a dropped
 * connection. One try may take at most a minute.
 */
const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
  timeout: "1 minute",
};

/** What a run ends with (the instance's output, shown by `wrangler workflows instances describe`). */
export type RunOutcome = { status: "published" | "refused" | "expired"; reportId: string };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, unknown> {
  async run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<RunOutcome> {
    // Check the params before trusting them. This is deterministic (same
    // params, same answer), so it may run outside a step. Params that don't
    // fit can't name a company we could safely write to, so just log and stop.
    const parsed = reportParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      console.error(JSON.stringify({ event: "report_params_rejected", instance_id: event.instanceId }));
      throw new NonRetryableError("Malformed report params.");
    }
    const p = parsed.data;

    try {
      // 1. Is the starter still a member? Also learn where the company's data lives.
      const start = await step.do("check-starter", DB_STEP, () => this.checkStarter(p));
      if (!start.ok) return { status: "refused", reportId: p.reportId };
      const where = { databaseBinding: start.databaseBinding };

      // 2. Read and add up the orders, one page per step. The cursor for the
      //    next page comes from the previous step's SAVED result, so on a replay
      //    the same pages are read in the same order.
      const pages: PageTotals[] = [];
      let after: PageCursor | null = null;
      for (let n = 1; ; n++) {
        if (n > MAX_PAGES) {
          throw new NonRetryableError(`This period has more than ${MAX_PAGES * 500} orders, more than one report can cover. Choose a shorter period.`);
        }
        const cursor: PageCursor | null = after;
        const page = await step.do(`read-orders-page-${n}`, DB_STEP, () =>
          forTenant({ tenant: p.tenant, databaseUrl: databaseUrlFor(this.env, where) }, async (db) => {
            const result = await readOrdersPage(db, p.tenant.orgId, p, cursor);
            await recordProgress(db, p.tenant.orgId, p.reportId, "reading", n);
            return result;
          }),
        );
        pages.push(page.totals);
        if (!page.next) break;
        after = page.next;
      }

      // 3. Add the pages together. Pure, so no retries needed beyond the default.
      const report = await step.do("compute-totals", async () => mergePages(pages, { from: p.from, to: p.to }));

      // 4. Save it, after checking once more that the starter may still have it.
      const saved = await step.do("save-report", DB_STEP, () => this.save(p, report));
      if (!saved) return { status: "refused", reportId: p.reportId };
      console.log(JSON.stringify({ event: "report_ready", ...idsOf(p), pages: pages.length, orders: report.totals.orders }));

      // 5. Wait for an admin to approve it (approve_report sends the event).
      //    WHILE IT WAITS the run is not running at all: Cloudflare has saved
      //    every step so far, the instance's status is "waiting", it uses no
      //    CPU, costs nothing and doesn't count toward the concurrency limit.
      //    When the event arrives, Cloudflare wakes it, replays run() from the
      //    top (every finished step returns its saved result at once) and
      //    carries on from here with the event's payload. An event sent before
      //    the run got here is kept and delivered when it does.
      //    If nobody approves within APPROVAL_TIMEOUT, waitForEvent throws.
      let approval: unknown;
      try {
        approval = (await step.waitForEvent<ApprovalEvent>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT })).payload;
      } catch {
        await step.do("expire-report", DB_STEP, () =>
          this.inCompanyDatabase(p, (db) =>
            stopReport(db, p.tenant.orgId, p.reportId, "expired", `Expired: no company admin approved this report within ${APPROVAL_TIMEOUT}. Start a new one if it's still needed.`),
          ),
        );
        console.log(JSON.stringify({ event: "report_expired", ...idsOf(p) }));
        return { status: "expired", reportId: p.reportId };
      }

      // 6. Publish it, re-checking authority in the same step, right before the write.
      const published = await step.do("publish-report", DB_STEP, () => this.publish(p, approval));
      return { status: published ? "published" : "refused", reportId: p.reportId };
    } catch (error) {
      // A step failed after all its retries (or can never succeed). Record it,
      // so the report never sits at "running" for ever, then let the run end
      // as errored, so the dashboard shows it too.
      const reason = error instanceof NonRetryableError ? error.message : "The report couldn't be finished because the sales database kept failing. Start it again in a few minutes.";
      await step.do("record-failure", DB_STEP, () =>
        this.inCompanyDatabase(p, (db) => stopReport(db, p.tenant.orgId, p.reportId, "failed", reason)),
      );
      console.error(JSON.stringify({ event: "report_failed", ...idsOf(p), message: error instanceof Error ? error.message : String(error) }));
      throw error;
    }
  }

  /**
   * Authority at run time: is the user who started the report still a member
   * of the company, NOW, in the auth database (the same check every /mcp
   * request makes)? Any member may run a sales report, so membership is
   * enough. If not, the report is refused and nothing is read.
   */
  private async checkStarter(p: ReportParams): Promise<{ ok: true; databaseBinding: string } | { ok: false }> {
    const { orgId, userId, requestId } = p.tenant;
    const tenant = await resolveTenant(this.env.DB, { orgId, userId }, requestId, (id) => placementOf(this.env, id));
    const placement = tenant ?? (await placementOf(this.env, orgId));
    const ok = await forTenant({ tenant: p.tenant, databaseUrl: databaseUrlFor(this.env, placement) }, async (db) => {
      const report = await loadReport(db, orgId, p.reportId);
      // Wrong company or wrong user: retrying can't fix it.
      if (!report) throw new NonRetryableError("Report not found in this company.");
      if (report.started_by !== userId) throw new NonRetryableError("Report was started by another user.");
      // Already ended (a replay after it was refused or failed): do nothing more.
      if (report.status !== "running") return false;
      if (!tenant) {
        await stopReport(db, orgId, p.reportId, "refused", "Stopped: the user who started this report is no longer a member of the company.");
        return false;
      }
      await recordProgress(db, orgId, p.reportId, "checking");
      return true;
    });
    if (!ok) console.warn(JSON.stringify({ event: "report_refused", ...idsOf(p), member: Boolean(tenant) }));
    return ok ? { ok: true, databaseBinding: placement.databaseBinding } : { ok: false };
  }

  /** Re-checks the starter's membership, then saves the report. Returns false if it was refused instead. */
  private async save(p: ReportParams, report: ReturnType<typeof mergePages>): Promise<boolean> {
    const { orgId, userId, requestId } = p.tenant;
    const tenant = await resolveTenant(this.env.DB, { orgId, userId }, requestId, (id) => placementOf(this.env, id));
    return this.inCompanyDatabase(p, async (db) => {
      if (!tenant) {
        await stopReport(db, orgId, p.reportId, "refused", "Stopped: the user who started this report is no longer a member of the company, so it wasn't saved.");
        return false;
      }
      await saveResult(db, orgId, p.reportId, report);
      return true;
    });
  }

  /**
   * Authority at run time, right before the one consequential write. The
   * approval may have been given minutes or days after the report was
   * started, and the publish may run later still (a retry), so check NOW, in
   * the auth database, that:
   *   * the approver is from this company and is STILL an admin there, and
   *   * the user who started the report is STILL a member.
   * If either has lost the right, the report ends refused with a reason that
   * says who and why, and nothing is published. Never trust the role the
   * approver had when they clicked approve.
   *
   * Safe to repeat: publishReport and stopReport only change a report that is
   * still awaiting approval, so a second run of this step changes nothing,
   * even if a role changed in between.
   */
  private async publish(p: ReportParams, payload: unknown): Promise<boolean> {
    const { orgId, userId, requestId } = p.tenant;
    const event = approvalEventSchema.safeParse(payload);
    const approver = event.success && event.data.approver.orgId === orgId ? event.data.approver : null;

    // Both checks against the auth database, at the same moment.
    const [approverNow, starterNow] = await Promise.all([
      approver ? resolveTenant(this.env.DB, { orgId, userId: approver.userId }, approver.requestId, (id) => placementOf(this.env, id)) : null,
      resolveTenant(this.env.DB, { orgId, userId }, requestId, (id) => placementOf(this.env, id)),
    ]);
    const refusal = !approver
      ? "Refused: the approval didn't come from an admin of this company, so the report wasn't published."
      : !approverNow
        ? "Refused: the admin who approved this report is no longer a member of the company, so it wasn't published. Another admin can start and approve a new report."
        : approverNow.role !== "admin"
          ? "Refused: the person who approved this report is no longer an admin of the company, so it wasn't published. An admin can start and approve a new report."
          : !starterNow
            ? "Refused: the user who started this report is no longer a member of the company, so it wasn't published."
            : null;

    return this.inCompanyDatabase(p, async (db) => {
      if (refusal) {
        await stopReport(db, orgId, p.reportId, "refused", refusal);
        console.warn(JSON.stringify({ event: "report_publish_refused", ...idsOf(p), approver_id: approver?.userId ?? null, approver_member: Boolean(approverNow), approver_admin: approverNow?.role === "admin", starter_member: Boolean(starterNow) }));
        return false;
      }
      const changed = await publishReport(db, orgId, p.reportId, approver!.userId);
      console.log(JSON.stringify({ event: "report_published", ...idsOf(p), approver_id: approver!.userId, approval_request_id: approver!.requestId, changed }));
      return true;
    });
  }

  /** Runs `work` in the company's database (through the tenant router), as the company in the envelope. */
  private async inCompanyDatabase<T>(p: ReportParams, work: Parameters<typeof forTenant<T>>[1]): Promise<T> {
    const placement = await placementOf(this.env, p.tenant.orgId);
    return forTenant({ tenant: p.tenant, databaseUrl: databaseUrlFor(this.env, placement) }, work);
  }
}

const idsOf = (p: ReportParams) => ({ org_id: p.tenant.orgId, user_id: p.tenant.userId, request_id: p.tenant.requestId, report_id: p.reportId });

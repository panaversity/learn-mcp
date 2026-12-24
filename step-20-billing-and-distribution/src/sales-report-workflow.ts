import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Client } from "pg";
import { planStillAllowsWork } from "./billing";
import { forTenant } from "./postgres";
import { resolveTenantDatabase } from "./tenant-db";
import { currentMemberRole } from "./tenant";
import {
  CONFIRM_AFTER_MONTHS,
  MAX_REPORT_PAGES,
  SALES_REPORT_CONFIRM_EVENT_TYPE,
  SALES_REPORT_CONFIRM_TIMEOUT,
  SALES_REPORT_EVENT_TYPE,
  SALES_REPORT_PAGE_SIZE,
  SALES_REPORT_PAGE_SQL,
  SALES_REPORT_WAIT_TIMEOUT,
  aggregateOrderRows,
  mergeReportPages,
  monthsInPeriod,
  periodEndExclusive,
  periodStartDate,
  reportApprovalEventSchema,
  reportConfirmationEventSchema,
  salesReportParamsSchema,
  type OrderPageRow,
  type ReportApprovalEvent,
  type ReportConfirmationEvent,
  type ReportPageAggregate,
  type SalesReportParams
} from "./sales-report";

/**
 * The tenant router inside a Workflow step: resolve this company's database
 * from D1, then run the queries in a transaction scoped by app.tenant_id.
 * Each step calls this itself, because a connection must not be reused
 * across steps.
 */
async function withTenantDatabase<T>(
  env: Env,
  orgId: string,
  operation: (client: Client) => Promise<T>
): Promise<T> {
  const database = await resolveTenantDatabase(env, { orgId });
  if (!database) throw new Error("No database is configured for this company.");
  return forTenant({ orgId }, database.connectionString, operation);
}

/**
 * Build a sales report for a period as a durable job.
 *
 * Params carry the tenant envelope from the verified token and the period.
 * Every step re-checks the tenant, runs its queries through the tenant
 * router, and is written to give the same result when it runs twice.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportParams> {
  async run(event: WorkflowEvent<SalesReportParams>, step: WorkflowStep) {
    const runId = event.instanceId;
    const parsed = salesReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new NonRetryableError("Invalid sales report parameters.");
    }
    const { tenant, from, to, minimumPlan } = parsed.data;
    const { orgId, userId } = tenant;
    const months = monthsInPeriod(from, to);

    // Authority at run time: the run may start long after the tool call, so
    // the starter's membership is checked again here.
    const access = await step.do("authorize starter", async () => {
      const membership = await this.env.AUTH_DB
        .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
        .bind(orgId, userId)
        .first<{ role: string }>();
      if (!membership) {
        return { allowed: false, reason: "The user who started the report is no longer a member of this company." };
      }
      const database = await resolveTenantDatabase(this.env, { orgId });
      if (!database) {
        return { allowed: false, reason: "No database is configured for this company." };
      }
      return { allowed: true, reason: null };
    });

    if (!access.allowed) {
      await step.do("record access refusal", async () => {
        await withTenantDatabase(this.env, orgId, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'refused', refusal_reason = $3, updated_at = now()
             WHERE org_id = $1 AND run_id = $2 AND status <> 'published'`,
            [orgId, runId, access.reason ?? "Access refused."]
          );
        });
        return { recorded: true };
      });
      return { runId, status: "refused" };
    }

    // A report longer than a year pauses for the user's confirmation. The row
    // status makes that pause visible to tasks/get (input_required), and the
    // Workflow waits on an event that tasks/update sends.
    if (months > CONFIRM_AFTER_MONTHS) {
      await step.do("ask for size confirmation", async () => {
        await withTenantDatabase(this.env, orgId, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'awaiting_confirmation', updated_at = now()
             WHERE org_id = $1 AND run_id = $2 AND status = 'running'`,
            [orgId, runId]
          );
        });
        return { months };
      });

      const answer = await step
        .waitForEvent<ReportConfirmationEvent>("wait for size confirmation", {
          type: SALES_REPORT_CONFIRM_EVENT_TYPE,
          timeout: SALES_REPORT_CONFIRM_TIMEOUT
        })
        .catch(() => null);

      // The answer is attacker-controlled input: validate it and re-check the
      // starter's membership right before acting on it.
      const decision = await step.do("check the size confirmation", async () => {
        if (!answer) {
          return { kind: "expired" as const, reason: "No confirmation arrived within the wait window." };
        }
        const parsedAnswer = reportConfirmationEventSchema.safeParse(answer.payload);
        if (!parsedAnswer.success) {
          return { kind: "refused" as const, reason: "The confirmation was malformed." };
        }
        if (parsedAnswer.data.responderId !== userId) {
          return { kind: "refused" as const, reason: "The confirmation came from a different user." };
        }
        const starter = await this.env.AUTH_DB
          .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
          .bind(orgId, userId)
          .first<{ role: string }>();
        if (!starter) {
          return { kind: "removed" as const, reason: "The user who started the report is no longer a member of this company." };
        }
        if (!parsedAnswer.data.confirmed) {
          return { kind: "declined" as const, reason: parsedAnswer.data.reason ?? "The user declined the larger report." };
        }
        return { kind: "confirmed" as const, reason: null };
      });

      if (decision.kind !== "confirmed") {
        await step.do("record the confirmation outcome", async () => {
          const status = decision.kind === "removed" ? "cancelled" : decision.kind === "expired" ? "expired" : "refused";
          await withTenantDatabase(this.env, orgId, async (client) => {
            await client.query(
              `UPDATE public.sales_reports
               SET status = $3, refusal_reason = $4, updated_at = now()
               WHERE org_id = $1 AND run_id = $2 AND status <> 'published'`,
              [orgId, runId, status, decision.reason]
            );
          });
          return { status };
        });
        return { runId, status: decision.kind };
      }

      await step.do("resume after confirmation", async () => {
        await withTenantDatabase(this.env, orgId, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'running', updated_at = now()
             WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_confirmation'`,
            [orgId, runId]
          );
        });
        return { resumed: true };
      });
    }

    // Read the period in pages. Each page's aggregate is saved, so a crash
    // resumes at the next page instead of re-reading everything.
    const pages: ReportPageAggregate[] = [];
    let cursor: { orderedAt: string; orderId: string } | null = null;
    let done = false;
    let pageNumber = 0;
    while (!done && pageNumber < MAX_REPORT_PAGES) {
      pageNumber += 1;
      const page = pageNumber;
      const pageCursor: { orderedAt: string; orderId: string } | null = cursor;
      const result: ReportPageAggregate = await step.do(`read orders page ${page}`, {
        retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
        timeout: "5 minutes"
      }, async (): Promise<ReportPageAggregate> => {
        return withTenantDatabase(this.env, orgId, async (client) => {
          const { rows } = await client.query<OrderPageRow>(SALES_REPORT_PAGE_SQL, [
            orgId,
            periodStartDate(from),
            periodEndExclusive(to),
            pageCursor?.orderedAt ?? null,
            pageCursor?.orderId ?? null,
            SALES_REPORT_PAGE_SIZE + 1
          ]);
          return aggregateOrderRows(rows, page, SALES_REPORT_PAGE_SIZE);
        });
      });
      pages.push(result);
      done = result.done;
      cursor = result.nextCursor;

      // Progress comes from the steps that did the work: absolute values, so a
      // retried step writes the same numbers.
      const ordersRead = pages.reduce((sum, saved) => sum + saved.totals.orderCount, 0);
      await step.do(`record progress after page ${page}`, async () => {
        await withTenantDatabase(this.env, orgId, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET pages_read = $3, orders_read = $4, updated_at = now()
             WHERE org_id = $1 AND run_id = $2`,
            [orgId, runId, page, ordersRead]
          );
        });
        return { page, ordersRead };
      });

      if (!done) {
        // A durable pause frees the instance between reads and costs nothing.
        await step.sleep(`pause before page ${page + 1}`, "1 second");
      }
    }

    const summary = await step.do("combine page totals", async () => {
      return mergeReportPages(pages, { from, to, maxPages: MAX_REPORT_PAGES });
    });

    // Authority at run time: saving the report is a company write, so the
    // starter's current membership is checked again right before it.
    const starterStillMember = await step.do("re-check starter before saving", async () => {
      const role = await currentMemberRole(this.env.AUTH_DB, orgId, userId);
      if (!role) {
        return { allowed: false, reason: "The user who started the report is no longer a member of this company." };
      }
      if (minimumPlan) {
        const database = await resolveTenantDatabase(this.env, { orgId });
        if (!database || !(await planStillAllowsWork({ orgId, databaseUrl: database.connectionString, minimumPlan }))) {
          return { allowed: false, reason: "The company's plan was cancelled or downgraded while the report was running." };
        }
      }
      return { allowed: true, reason: null };
    });
    if (!starterStillMember.allowed) {
      await step.do("record the cancellation", async () => {
        await withTenantDatabase(this.env, orgId, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'cancelled', refusal_reason = $3, updated_at = now()
             WHERE org_id = $1 AND run_id = $2 AND status <> 'published'`,
            [orgId, runId, starterStillMember.reason]
          );
        });
        return { status: "cancelled" };
      });
      return { runId, status: "cancelled" };
    }

    await step.do("save report for approval", {
      retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
      timeout: "1 minute"
    }, async () => {
      await withTenantDatabase(this.env, orgId, async (client) => {
        await client.query(
          `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, status, summary, updated_at)
           VALUES ($1, $2, $3, $4, 'awaiting_approval', $5::jsonb, now())
           ON CONFLICT (org_id, run_id) DO UPDATE
             SET summary = EXCLUDED.summary,
                 status = CASE WHEN public.sales_reports.status = 'published' THEN 'published' ELSE 'awaiting_approval' END,
                 updated_at = now()`,
          [orgId, runId, userId, Number(from.slice(0, 4)), JSON.stringify(summary)]
        );
      });
      return { saved: true };
    });

    const approvalEvent = await step
      .waitForEvent<ReportApprovalEvent>("wait for manager approval", {
        type: SALES_REPORT_EVENT_TYPE,
        timeout: SALES_REPORT_WAIT_TIMEOUT
      })
      .catch(() => null);

    // The approval event is a step result. This step validates it and checks,
    // right before the consequential action, that the approver and starter
    // still hold their rights.
    const outcome = await step.do("re-check approval authority", async () => {
      if (!approvalEvent) {
        return { kind: "expired" as const, mayPublish: false, approverId: null, reason: "No approval arrived within the wait window." };
      }
      const parsedEvent = reportApprovalEventSchema.safeParse(approvalEvent.payload);
      if (!parsedEvent.success) {
        return { kind: "invalid" as const, mayPublish: false, approverId: null, reason: "The approval event was malformed." };
      }
      const approval = parsedEvent.data;
      if (!approval.approved) {
        return { kind: "declined" as const, mayPublish: false, approverId: approval.approverId, reason: approval.reason ?? "The manager declined the report." };
      }
      const approver = await this.env.AUTH_DB
        .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
        .bind(orgId, approval.approverId)
        .first<{ role: string }>();
      if (!approver || approver.role !== "admin") {
        return { kind: "refused" as const, mayPublish: false, approverId: approval.approverId, reason: "The approver is no longer an admin of this company." };
      }
      const starter = await this.env.AUTH_DB
        .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
        .bind(orgId, userId)
        .first<{ role: string }>();
      if (!starter) {
        return { kind: "refused" as const, mayPublish: false, approverId: approval.approverId, reason: "The user who started the report is no longer a member of this company." };
      }
      return { kind: "approved" as const, mayPublish: true, approverId: approval.approverId, reason: approval.reason ?? null };
    });

    const final = await step.do("record outcome", async () => {
      const status = outcome.mayPublish ? "published" : outcome.kind === "expired" ? "expired" : "refused";
      await withTenantDatabase(this.env, orgId, async (client) => {
        await client.query(
          `UPDATE public.sales_reports
           SET status = $3,
               approved_by = CASE WHEN $3 = 'published' THEN $4 ELSE approved_by END,
               published_at = CASE WHEN $3 = 'published' THEN now() ELSE published_at END,
               refusal_reason = CASE WHEN $3 = 'published' THEN NULL ELSE $5 END,
               updated_at = now()
           WHERE org_id = $1 AND run_id = $2 AND status <> 'published'`,
          [orgId, runId, status, outcome.approverId, outcome.reason]
        );
      });
      return { status };
    });

    return { runId, status: final.status };
  }
}

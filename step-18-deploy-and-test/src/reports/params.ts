import { z } from "zod";
import { isTenantEnvelope, type TenantEnvelope } from "../tenant";

/**
 * Step 13: the params of one SalesReportWorkflow run. start_sales_report
 * builds them, and the Workflow reads them back and checks them with this same
 * schema before trusting anything in them (Cloudflare doesn't check a
 * Workflow's params against its TypeScript type).
 *
 *   v         the params format's version, so a later change can't be misread
 *   tenant    the tenant envelope (company, user, request), from the verified
 *             token of the request that started the report, never from input
 *   reportId  the report's id, also the Workflow instance id
 *   from, to  the period, YYYY-MM-DD, both days included, at most two years
 *             (step 14; step 13 allowed one). Over a year needs the user to
 *             confirm the size first (needsConfirmation).
 */
export const REPORT_PARAMS_VERSION = 1;

/** The longest report, in years. Migration 0015 makes the same check in the database. */
export const MAX_REPORT_YEARS = 2;

export const reportParamsSchema = z
  .object({
    v: z.literal(REPORT_PARAMS_VERSION),
    tenant: z.custom<TenantEnvelope>(isTenantEnvelope, "a valid tenant envelope"),
    reportId: z.uuid(),
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .refine((p) => p.from <= p.to && p.to < yearsAfter(p.from, MAX_REPORT_YEARS), `the period must run forwards and cover at most ${MAX_REPORT_YEARS} years`);
export type ReportParams = z.infer<typeof reportParamsSchema>;

/**
 * Step 14: a report covering more than a year of orders waits for the user to
 * confirm its size before it reads anything (the task's input_required). A
 * calendar year or the last 12 months never needs it.
 */
export function needsConfirmation(period: { from: string; to: string }): boolean {
  return period.to >= oneYearAfter(period.from);
}

/**
 * Step 14, prompt 4: the size confirmation. tasks/update sends it to the run
 * with instance.sendEvent({ type: CONFIRM_EVENT, payload }), and the run's
 * "wait-for-confirmation" step receives it.
 *
 *   key        the input request it answers (one per task, never reused)
 *   confirmed  true only if the user accepted the form AND ticked "build it"
 *   responder  the tenant envelope of whoever answered, from THEIR verified
 *              token, never from input. The run checks it is the company and
 *              user who started the report, and that this user is still a
 *              member, before reading a single order.
 */
export const CONFIRM_EVENT = "size-confirmed";
/** How long a report waits for its size to be confirmed before it is cancelled. */
export const CONFIRM_TIMEOUT = "1 day";
/** The one input request a report task can have. Never reused within a task. */
export const CONFIRM_KEY = "confirm-report-size";

export const confirmEventSchema = z.object({
  v: z.literal(REPORT_PARAMS_VERSION),
  key: z.literal(CONFIRM_KEY),
  confirmed: z.boolean(),
  responder: z.custom<TenantEnvelope>(isTenantEnvelope, "a valid tenant envelope"),
});
export type ConfirmEvent = z.infer<typeof confirmEventSchema>;

/**
 * Step 13, prompt 5: the approval event. approve_report sends it to a run
 * with instance.sendEvent({ type: APPROVAL_EVENT, payload }), and the run's
 * "wait-for-approval" step receives it.
 *
 *   approver  the tenant envelope of the admin who approved, from THEIR
 *             verified token, never from input. The run checks it is the same
 *             company and re-checks, right before publishing, that this user
 *             is still an admin there.
 */
export const APPROVAL_EVENT = "report-approved";
/**
 * How long a built report waits for an admin before it expires. A week covers
 * an admin who is away for a few days. While it waits the run costs nothing
 * (see workflow.ts).
 */
export const APPROVAL_TIMEOUT = "7 days";

export const approvalEventSchema = z.object({
  v: z.literal(REPORT_PARAMS_VERSION),
  approver: z.custom<TenantEnvelope>(isTenantEnvelope, "a valid tenant envelope"),
});
export type ApprovalEvent = z.infer<typeof approvalEventSchema>;

/**
 * The same date `years` later (YYYY-MM-DD): a period of "at most N years" ends
 * BEFORE it, so 2025-01-01 to 2025-12-31 is one year and to 2026-01-01 is more.
 * Migration 0015 makes the same check in the database.
 */
export function yearsAfter(date: string, years: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

export const oneYearAfter = (date: string) => yearsAfter(date, 1);

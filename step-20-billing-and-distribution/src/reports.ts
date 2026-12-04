/**
 * Step 13: durable jobs with Cloudflare Workflows.
 *
 * A year-end sales report is one job with ordered steps: read a year of orders
 * in pages, compute the totals, save the report, wait for a manager's approval,
 * then publish it. That is too long for a tool call, and it must survive a
 * crash or a redeploy halfway through.
 *
 * `SalesReportWorkflow` is that job. Each `step.do` saves its result, so a
 * finished step is never run again, and a failed one is retried. The final step
 * waits on `step.waitForEvent` for `approve_report`, which uses no CPU while it
 * waits.
 *
 * Two rules from step 7 hold here as well:
 *
 * - **The tenant envelope travels with the run.** The Workflow's params carry
 *   `orgId`, `orgName`, `userId` and `requestId`, and every query runs through
 *   `db.forTenant(orgId, ...)`, so row-level security applies to background work
 *   exactly as it does to a tool call.
 * - **Authority is checked at run time, not at start.** A run can wait days for
 *   approval. Right before publishing, the workflow re-reads the approver's role
 *   and the starter's membership from the auth database. A demotion or removal
 *   ends the run as `refused` and nothing is published.
 *
 * The `reports` table (db/migrations/0007_sales_reports.sql) is the run's
 * durable status: the tools read it instead of trusting the Worker's memory,
 * and it is scoped to the company by row-level security.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { AppEnv } from "./db";
import { getDatabase } from "./db";
import { getAuth } from "./auth";
import { recheckMembership } from "./identity";
import { PLANS, readPlan } from "./billing";

/** ---------------------------------------------------------------------------
 * Shapes
 * ------------------------------------------------------------------------- */

/** The step 7 tenant envelope, plus which year to report on. */
export type ReportParams = {
  orgId: string;
  orgName: string;
  userId: string;
  requestId: string;
  year: number;
};

/** What `approve_report` sends into the waiting workflow. */
export type ReportApproval = {
  approverId: string;
  approverName: string;
};

/** The event type the waiting step listens for. */
export const APPROVAL_EVENT = "report.approved";

/** A waiting instance gives up after this long; the report is then `expired`. */
export const APPROVAL_TIMEOUT = "7 days";

/** Rows read per page, and the most pages one report will read. */
export const REPORT_PAGE_SIZE = 500;
export const MAX_REPORT_PAGES = 100;

export const REPORT_STATUSES = [
  "queued",
  "running",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** One sales line, as the report reads it from Neon. */
export type ReportLine = {
  order_id: string;
  order_date: string;
  customer: string;
  city: string;
  product: string;
  category: string;
  quantity: number;
  unit_price: number;
  line_no: number;
  revenue: number;
};

export type ReportTotal = {
  month: string;
  orders: number;
  units: number;
  revenue: number;
};

export type ReportRanking = {
  name: string;
  detail: string;
  orders: number;
  units: number;
  revenue: number;
};

/** The finished report, stored as `jsonb` in `public.reports`. */
export type SalesReport = {
  year: number;
  generated_at: string;
  totals: {
    orders: number;
    lines: number;
    units: number;
    revenue: number;
  };
  by_month: ReportTotal[];
  top_products: ReportRanking[];
  top_customers: ReportRanking[];
  /** True when there were more lines than MAX_REPORT_PAGES pages hold. */
  truncated: boolean;
};

/** The row `get_report_status` reads. */
export type ReportRecord = {
  report_id: string;
  created_by: string;
  report_year: number;
  status: ReportStatus;
  current_step: string | null;
  summary: SalesReport | null;
  approver_id: string | null;
  refusal_reason: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
};

export class ReportSetupError extends Error {}
export class ReportInputError extends Error {}

/** ---------------------------------------------------------------------------
 * SQL: fixed statements, company as $1, as everywhere else in this server
 * ------------------------------------------------------------------------- */

export const INSERT_REPORT_SQL = `insert into public.reports
       (org_id, report_id, created_by, report_year, status, current_step, updated_at)
values ($1, $2, $3, $4, 'queued', 'queued', now())
on conflict (org_id, report_id) do nothing
returning report_id, status`;

const REPORT_COLUMNS = `report_id, created_by, report_year, status, current_step,
       summary, approver_id, refusal_reason, error,
       to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as created_at,
       to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as updated_at,
       to_char(published_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as published_at`;

/** A report is visible to the whole company; the tools never name another one. */
export const REPORT_BY_ID_SQL = `select ${REPORT_COLUMNS}
  from public.reports
 where org_id = $1 and report_id = $2`;

export const LATEST_REPORT_SQL = `select ${REPORT_COLUMNS}
  from public.reports
 where org_id = $1 and created_by = $2
 order by created_at desc
 limit 1`;

/** Idempotent: a retried step sets the same status again. */
export const MARK_REPORT_STEP_SQL = `update public.reports
   set status = $3, current_step = $4,
       error = $5, refusal_reason = $6, updated_at = now()
 where org_id = $1 and report_id = $2
returning report_id, status, current_step`;

/** Save the finished summary, and move to the approval wait. */
export const SAVE_REPORT_SQL = `update public.reports
   set summary = $3::jsonb, status = 'awaiting_approval',
       current_step = 'wait-for-approval', error = null, updated_at = now()
 where org_id = $1 and report_id = $2
returning report_id, status, current_step`;

/**
 * Publish. The `status in (...)` guard makes a retried step harmless: the
 * second run updates the same row and publishes nothing twice (publishing here
 * is a status change, so the report is simply available).
 */
export const PUBLISH_REPORT_SQL = `update public.reports
   set status = 'published', approver_id = $3, published_at = coalesce(published_at, now()),
       current_step = 'published', refusal_reason = null, error = null, updated_at = now()
 where org_id = $1 and report_id = $2
   and status in ('awaiting_approval', 'published')
returning report_id, status, approver_id, published_at`;

/** Refuse, but never overwrite a report that already published. */
export const REFUSE_REPORT_SQL = `update public.reports
   set status = 'refused', refusal_reason = $3, current_step = 'refused', updated_at = now()
 where org_id = $1 and report_id = $2 and status <> 'published'
returning report_id, status, refusal_reason`;

/**
 * One page of the year's sales lines.
 *
 * The cursor is (order_date, order_id, line_no), the same key the page is
 * sorted by, so a page boundary cannot split an order's lines or repeat one.
 * The cursor parameters are nullable: the first page passes three nulls, and
 * `($4::date is null or ...)` serves both cases from one statement.
 */
export const REPORT_LINES_SQL = `select o.order_id,
       to_char(o.order_date, 'YYYY-MM-DD') as order_date,
       cu.name as customer,
       cu.city,
       p.name as product,
       c.name as category,
       i.quantity::int as quantity,
       i.unit_price::float8 as unit_price,
       i.line_no::int as line_no,
       (i.quantity * i.unit_price)::float8 as revenue
  from public.orders o
  join public.customers cu
    on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
  join public.products p
    on p.org_id = i.org_id and p.product_id = i.product_id
  join public.categories c
    on c.org_id = p.org_id and c.category_id = p.category_id
 where o.org_id = $1
   and o.order_date >= $2::date and o.order_date < $3::date
   and ($4::date is null or (o.order_date, o.order_id, i.line_no) > ($4::date, $5::text, $6::int))
 order by o.order_date, o.order_id, i.line_no
 limit $7`;

/** ---------------------------------------------------------------------------
 * Summaries: pure functions, so a retried step gives the same report
 * ------------------------------------------------------------------------- */

const round2 = (value: number): number => Math.round(value * 100) / 100;

const monthKey = (date: string): string => date.slice(0, 7);

/**
 * Turn the year's lines into the report a manager signs off.
 *
 * This is a pure function of its inputs: no clock, no database, no randomness.
 * That is what makes the `summarize` step safe to retry — a second run with the
 * same lines produces exactly the same report.
 */
export function summarizeSales(year: number, lines: ReportLine[], truncated = false): SalesReport {
  const orders = new Set<string>();
  const months = new Map<string, { orders: Set<string>; units: number; revenue: number }>();
  const products = new Map<string, { detail: string; orders: Set<string>; units: number; revenue: number }>();
  const customers = new Map<string, { detail: string; orders: Set<string>; units: number; revenue: number }>();

  let units = 0;
  let revenue = 0;

  for (const line of lines) {
    const lineRevenue = Number(line.revenue ?? line.quantity * line.unit_price);
    const quantity = Number(line.quantity ?? 0);

    orders.add(line.order_id);
    units += quantity;
    revenue += lineRevenue;

    const month = monthKey(line.order_date);
    const monthBucket = months.get(month) ?? { orders: new Set<string>(), units: 0, revenue: 0 };
    monthBucket.orders.add(line.order_id);
    monthBucket.units += quantity;
    monthBucket.revenue += lineRevenue;
    months.set(month, monthBucket);

    const productBucket = products.get(line.product) ?? {
      detail: line.category,
      orders: new Set<string>(),
      units: 0,
      revenue: 0,
    };
    productBucket.orders.add(line.order_id);
    productBucket.units += quantity;
    productBucket.revenue += lineRevenue;
    products.set(line.product, productBucket);

    const customerBucket = customers.get(line.customer) ?? {
      detail: line.city,
      orders: new Set<string>(),
      units: 0,
      revenue: 0,
    };
    customerBucket.orders.add(line.order_id);
    customerBucket.units += quantity;
    customerBucket.revenue += lineRevenue;
    customers.set(line.customer, customerBucket);
  }

  const byMonth: ReportTotal[] = Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, "0")}`;
    const bucket = months.get(month);
    return {
      month,
      orders: bucket?.orders.size ?? 0,
      units: bucket?.units ?? 0,
      revenue: round2(bucket?.revenue ?? 0),
    };
  });

  const rank = (buckets: typeof products): ReportRanking[] =>
    [...buckets.entries()]
      .map(([name, bucket]) => ({
        name,
        detail: bucket.detail,
        orders: bucket.orders.size,
        units: bucket.units,
        revenue: round2(bucket.revenue),
      }))
      .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name))
      .slice(0, 10);

  return {
    year,
    generated_at: `${year}-12-31`,
    totals: {
      orders: orders.size,
      lines: lines.length,
      units,
      revenue: round2(revenue),
    },
    by_month: byMonth,
    top_products: rank(products),
    top_customers: rank(customers),
    truncated,
  };
}

/** Read every page of the year's lines through the tenant router. */
export async function loadReportLines(
  db: ReturnType<typeof getDatabase>,
  orgId: string,
  year: number,
): Promise<{ lines: ReportLine[]; truncated: boolean }> {
  const from = `${year}-01-01`;
  const to = `${year + 1}-01-01`;
  const lines: ReportLine[] = [];

  let cursor: { date: string; orderId: string; lineNo: number } | null = null;

  for (let page = 0; page < MAX_REPORT_PAGES; page++) {
    const rows = await db.forTenant(orgId, ({ query }) =>
      query<ReportLine>(REPORT_LINES_SQL, [
        orgId,
        from,
        to,
        cursor?.date ?? null,
        cursor?.orderId ?? null,
        cursor?.lineNo ?? null,
        REPORT_PAGE_SIZE,
      ]),
    );

    lines.push(...rows);
    if (rows.length < REPORT_PAGE_SIZE) return { lines, truncated: false };

    const last = rows[rows.length - 1]!;
    cursor = { date: last.order_date, orderId: last.order_id, lineNo: Number(last.line_no) };
  }

  return { lines, truncated: true };
}

/** ---------------------------------------------------------------------------
 * Authority at run time
 * ------------------------------------------------------------------------- */

export type ApprovalDecision =
  | { publish: true }
  | { publish: false; reason: string };

/**
 * The last check before publishing, as a pure function of two fresh membership
 * reads. The approver must still be an admin (or the owner); the person who
 * started the run must still be a member at all. A demotion or removal since
 * the approval was sent wins over the approval.
 */
export function approvalDecision(
  starter: { member: boolean; role: string | null },
  approver: { member: boolean; role: string | null },
): ApprovalDecision {
  if (!starter.member) {
    return {
      publish: false,
      reason:
        "The person who started this report is no longer a member of this company, so the report was not published.",
    };
  }
  if (!approver.member) {
    return {
      publish: false,
      reason:
        "The approver is no longer a member of this company, so the report was not published.",
    };
  }
  if (approver.role !== "admin" && approver.role !== "owner") {
    return {
      publish: false,
      reason: `The approver's role is now ${approver.role ?? "unknown"}, which may not publish reports, so the report was not published.`,
    };
  }
  return { publish: true };
}

/** ---------------------------------------------------------------------------
 * Describing a report for the model
 * ------------------------------------------------------------------------- */

const money = (value: number): string => `$${round2(value).toLocaleString("en-US")}`;

export function describeReport(report: SalesReport): string {
  const best = [...report.by_month].sort((a, b) => b.revenue - a.revenue)[0];
  const activeMonths = report.by_month.filter((month) => month.orders > 0);

  const lines = [
    `Sales report for ${report.year}: ${money(report.totals.revenue)} revenue from ${report.totals.orders} orders (${report.totals.units} units).`,
    best && best.revenue > 0
      ? `Best month: ${best.month} with ${money(best.revenue)} from ${best.orders} orders. Active months: ${activeMonths.length} of 12.`
      : "No sales were recorded in this year.",
  ];

  if (report.top_products.length > 0) {
    lines.push(
      `Top products:\n${report.top_products
        .slice(0, 5)
        .map((product, index) => `  ${index + 1}. ${product.name} (${product.detail}) — ${money(product.revenue)}, ${product.units} units`)
        .join("\n")}`,
    );
  }

  if (report.top_customers.length > 0) {
    lines.push(
      `Top customers:\n${report.top_customers
        .slice(0, 5)
        .map((customer, index) => `  ${index + 1}. ${customer.name} (${customer.detail}) — ${money(customer.revenue)}, ${customer.orders} orders`)
        .join("\n")}`,
    );
  }

  if (report.truncated) {
    lines.push(
      "This report read the first 50,000 order lines of the year; the totals cover those lines only. Split the year if you need every line.",
    );
  }

  return lines.join("\n\n");
}

/** Human words for a stored status, used when the workflow has not reported. */
export function describeReportStatus(record: ReportRecord): string {
  const heading = `Report ${record.report_id} for ${record.report_year} in ${record.status.replaceAll("_", " ")}.`;
  const parts = [heading];

  if (record.current_step) parts.push(`Current step: ${record.current_step}.`);

  if (record.summary) parts.push(describeReport(record.summary));

  if (record.status === "awaiting_approval") {
    parts.push(
      "Send approve_report with this report_id to publish it. An admin or owner of the company must approve, and the workflow re-checks their role at that moment.",
    );
  }
  if (record.status === "published") {
    parts.push(
      `Published${record.approver_id ? ` after approval by ${record.approver_id}` : ""}.`,
    );
  }
  if (record.refusal_reason) parts.push(`Stopped: ${record.refusal_reason}`);
  if (record.error) parts.push(`Error: ${record.error}`);

  return parts.join("\n\n");
}

/** ---------------------------------------------------------------------------
 * The Workflow itself
 * ------------------------------------------------------------------------- */

/**
 * How the tools reach the Workflow binding. Kept behind an interface so a test
 * can pass a stub, and so a missing binding is one clear error instead of a
 * crash inside a tool.
 */
export type ReportRuns = {
  start(reportId: string, params: ReportParams): Promise<void>;
  status(reportId: string): Promise<{ status: string; error: string | null } | null>;
  approve(reportId: string, approval: ReportApproval): Promise<void>;
  cancel(reportId: string): Promise<void>;
};

type WorkflowBinding = {
  create(options: { id?: string; params: ReportParams }): Promise<unknown>;
  get(id: string): {
    status(): Promise<{ status: string; error?: { message?: string } | null }>;
    sendEvent(event: { type: string; payload: ReportApproval }): Promise<void>;
    terminate(): Promise<void>;
  };
};

/**
 * Bind the tools to `SALES_REPORT` lazily, like step 12's queue: a missing
 * binding breaks only the report tools, and its message says what to add.
 */
export function getReportRuns(env: { SALES_REPORT?: unknown }): ReportRuns {
  const binding = (): WorkflowBinding => {
    if (!env.SALES_REPORT) {
      throw new ReportSetupError(
        "SALES_REPORT is not bound. Add the `workflows` entry for SalesReportWorkflow to wrangler.jsonc and deploy again.",
      );
    }
    return env.SALES_REPORT as WorkflowBinding;
  };

  return {
    async start(reportId, params) {
      await binding().create({ id: reportId, params });
    },
    async status(reportId) {
      try {
        const instance = await binding().get(reportId).status();
        return { status: instance.status, error: instance.error?.message ?? null };
      } catch {
        // The instance may already have been cleaned up; the reports row still
        // has the durable answer.
        return null;
      }
    },
    async approve(reportId, approval) {
      await binding().get(reportId).sendEvent({ type: APPROVAL_EVENT, payload: approval });
    },
    async cancel(reportId) {
      try {
        await binding().get(reportId).terminate();
      } catch {
        // The instance may already have finished or been cleaned up; the row
        // below still records the cancellation.
      }
    },
  };
}

/**
 * One run of the year-end report.
 *
 * Steps, and why each is safe to retry:
 *
 * 1. `mark-running` — one idempotent update of the reports row.
 * 2. `load-orders` — reads pages; reading twice writes nothing.
 * 3. `summarize` — a pure function of the loaded lines.
 * 4. `save-report` — one update keyed by (org, report id), so it overwrites
 *    rather than appends.
 * 5. `wait-for-approval` — no work, and no CPU, until the event arrives.
 * 6. `publish` — re-checks authority, then one guarded update; a retry finds
 *    the row already published and publishes nothing twice.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = event.payload;
    const orgId = params.orgId;
    const reportId = params.requestId;

    const auth = getAuth(this.env as AppEnv, this.env.BETTER_AUTH_URL ?? "https://sales-report.invalid");
    const db = getDatabase(this.env as AppEnv);

    const mark = (status: ReportStatus, currentStep: string, reason: string | null = null) =>
      db.forTenant(orgId, ({ query }) =>
        query(MARK_REPORT_STEP_SQL, [orgId, reportId, status, currentStep, null, reason]),
      );

    try {
      await step.do("mark-running", async () => {
        await mark("running", "load-orders");
        return "running";
      });

      // Step 20: the plan is checked at run time, like membership below. A
      // company that cancelled after starting a report does not get the report
      // read, and the row says why instead of hanging on "running".
      const planAllowsReports = await step.do("check-plan", async () => {
        const record = await readPlan(db, orgId);
        return PLANS[record.plan].features.reports;
      });

      if (!planAllowsReports) {
        const reason =
          "This company's plan no longer includes year-end reports, so the report was stopped before it read any sales data. An owner or admin can change the plan with upgrade_plan.";
        await db.forTenant(orgId, ({ query }) =>
          query(REFUSE_REPORT_SQL, [orgId, reportId, reason]),
        );
        return { status: "refused", reason };
      }

      const loaded = await step.do(
        "load-orders",
        {
          retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
          timeout: "5 minutes",
        },
        async () => {
          const result = await loadReportLines(db, orgId, params.year);
          console.log(
            `sales-report ${reportId}: read ${result.lines.length} line${result.lines.length === 1 ? "" : "s"}${result.truncated ? " (truncated)" : ""}`,
          );
          return result;
        },
      );

      const report = await step.do("summarize", async () =>
        summarizeSales(params.year, loaded.lines, loaded.truncated),
      );

      await step.do(
        "save-report",
        { retries: { limit: 3, delay: "10 seconds" }, timeout: "1 minute" },
        async () => {
          await db.forTenant(orgId, ({ query }) =>
            query(SAVE_REPORT_SQL, [orgId, reportId, JSON.stringify(report)]),
          );
          return report.totals.revenue;
        },
      );

      // Nothing runs while the instance waits, so a week-long wait costs no CPU.
      let approval: ReportApproval;
      try {
        const event = await step.waitForEvent<ReportApproval>("wait-for-approval", {
          type: APPROVAL_EVENT,
          timeout: APPROVAL_TIMEOUT,
        });
        approval = event.payload;
      } catch {
        await mark("expired", "expired", "No approval arrived within 7 days, so the report was not published. Start a new report when it is needed.");
        return { status: "expired" };
      }

      const published = await step.do(
        "publish",
        { retries: { limit: 3, delay: "10 seconds" }, timeout: "1 minute" },
        async () => {
          // Step 20: a cancellation during the approval wait stops the
          // publication, so a report is never published on a plan that is gone.
          const planRecord = await readPlan(db, orgId);
          if (!PLANS[planRecord.plan].features.reports) {
            const reason =
              "The company's plan stopped including year-end reports while this report waited for approval, so it was not published. Nothing was published; the report can be started again after an upgrade.";
            await db.forTenant(orgId, ({ query }) =>
              query(REFUSE_REPORT_SQL, [orgId, reportId, reason]),
            );
            return { status: "refused", reason };
          }

          // Authority at run time: the approval may be days old, and both
          // people may have changed since.
          const [starter, approver] = await Promise.all([
            recheckMembership(auth, params.userId, orgId),
            recheckMembership(auth, approval.approverId, orgId),
          ]);

          const decision = approvalDecision(starter, approver);
          if (!decision.publish) {
            await db.forTenant(orgId, ({ query }) =>
              query(REFUSE_REPORT_SQL, [orgId, reportId, decision.reason]),
            );
            return { status: "refused", reason: decision.reason };
          }

          const [row] = await db.forTenant(orgId, ({ query }) =>
            query(PUBLISH_REPORT_SQL, [orgId, reportId, approval.approverId]),
          );
          return row
            ? { status: "published" }
            : { status: "refused", reason: "The report was no longer waiting for approval, so nothing was published." };
        },
      );

      return published;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The instance is about to fail; leave a readable reason on the row so
      // get_report_status can explain it instead of showing "running" forever.
      try {
        await mark("failed", "failed", null);
        await db.forTenant(orgId, ({ query }) =>
          query(
            `update public.reports set error = $3, updated_at = now() where org_id = $1 and report_id = $2`,
            [orgId, reportId, message],
          ),
        );
      } catch {
        // The database may be the reason the step failed; the Workflow's own
        // error is still the source of truth in the dashboard.
      }
      throw error;
    }
  }
}

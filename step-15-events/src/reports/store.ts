import type { Client } from "pg";
import type { Bucket, PageTotals, SalesReport } from "./aggregate";

/**
 * Step 13: the reports table (migration 0014), and the order reads the
 * Workflow makes. Every function here runs inside a forTenant transaction, so
 * row-level security limits it to the company set for that transaction. They
 * take orgId as well and put it in every WHERE, so a query never relies on
 * row-level security alone.
 *
 * Every write is conditional on the report's status ("... where status =
 * 'running'"): a Workflow step can run twice, and the second time the row has
 * already moved on, so the write matches nothing and changes nothing.
 */

export type ReportStatus = "running" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
export type ReportStage = "queued" | "checking" | "awaiting_confirmation" | "reading" | "computing" | "saving" | "awaiting_approval" | "publishing" | "done";

/** Step 14: the open size question of a report waiting for confirmation (migration 0015). */
export type InputRequest = { key: string; months: number; orders: number; pages: number };

/** Orders per page: one page's totals stay a few kilobytes, and one query stays well under a second. */
export const ORDERS_PER_PAGE = 500;
/** 200 pages (100,000 orders) per report keeps a run far below the 1,024 steps a Workflow may take on the Free plan. */
export const MAX_PAGES = 200;

export type ReportRow = { status: ReportStatus; started_by: string };

/**
 * Records a new report, before its Workflow run starts (src/reports/start.ts).
 * Returns when it was recorded (ISO 8601, UTC): a task handle carries it as createdAt.
 */
export async function createReport(
  db: Client,
  r: { orgId: string; reportId: string; startedBy: string; requestId: string; from: string; to: string },
): Promise<string> {
  const { rows } = await db.query<{ created_at: string }>(
    `insert into reports (org_id, report_id, started_by, request_id, period_from, period_to) values ($1, $2, $3, $4, $5, $6)
     returning ${isoUtc("created_at")} as created_at`,
    [r.orgId, r.reportId, r.startedBy, r.requestId, r.from, r.to],
  );
  return rows[0]!.created_at;
}

/** SQL for a timestamptz column as ISO 8601 in UTC, e.g. 2026-12-03T09:30:00Z. */
export const isoUtc = (column: string) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

export async function loadReport(db: Client, orgId: string, reportId: string): Promise<ReportRow | undefined> {
  const { rows } = await db.query<ReportRow>("select status, started_by from reports where org_id = $1 and report_id = $2", [orgId, reportId]);
  return rows[0];
}

/**
 * Records where a running report is. Only a running report changes, and
 * pages_read never goes backwards. Moving on from a stage clears any open
 * size question (step 14).
 */
export async function recordProgress(db: Client, orgId: string, reportId: string, stage: Exclude<ReportStage, "awaiting_confirmation">, pagesRead = 0): Promise<void> {
  await db.query(
    `update reports set stage = $3, pages_read = greatest(pages_read, $4), input_request = null, updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running'`,
    [orgId, reportId, stage, pagesRead],
  );
}

/**
 * Step 14: how big a report is (orders and pages in its period), counted
 * before it reads anything, so progress can say "page 3 of 7" and a long
 * report can tell the user its size. Writes only to a running report.
 */
export async function measureReport(db: Client, orgId: string, reportId: string, period: { from: string; to: string }): Promise<{ orders: number; pages: number }> {
  const { rows } = await db.query<{ orders: number }>(
    "select count(*)::int as orders from orders where org_id = $1 and order_date between $2::date and $3::date",
    [orgId, period.from, period.to],
  );
  const orders = rows[0]?.orders ?? 0;
  const pages = Math.max(1, Math.ceil(orders / ORDERS_PER_PAGE));
  await db.query(
    `update reports set orders_total = $3, pages_total = $4, updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running'`,
    [orgId, reportId, orders, pages],
  );
  return { orders, pages };
}

/**
 * Step 14: the report waits for the user to confirm its size. The open
 * question is saved with it, so tasks/get (on any copy of the Worker) can show
 * it as the task's input request. Only a running report that isn't already
 * past this point changes, so asking twice asks once.
 */
export async function askConfirmation(db: Client, orgId: string, reportId: string, request: InputRequest): Promise<void> {
  await db.query(
    `update reports set stage = 'awaiting_confirmation', input_request = $3::jsonb, updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running' and stage in ('queued', 'checking')`,
    [orgId, reportId, JSON.stringify(request)],
  );
}

/**
 * Step 14: tasks/update got an answer. Closes the open question at once, so
 * the next tasks/get shows "working" again instead of asking twice. Returns
 * whether this call closed it (a repeated answer finds nothing to close).
 */
export async function closeConfirmation(db: Client, orgId: string, reportId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update reports set stage = 'checking', input_request = null, updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running' and stage = 'awaiting_confirmation'`,
    [orgId, reportId],
  );
  return rowCount === 1;
}

/**
 * Step 14: cancels a report that is still being built (tasks/cancel). Only a
 * RUNNING report changes: one that finished meanwhile is a completed task,
 * and a completed task never changes. Returns whether it was cancelled.
 */
export async function cancelReport(db: Client, orgId: string, reportId: string, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update reports set status = 'cancelled', stage = 'done', input_request = null, status_reason = left($3, 500), finished_at = now(), updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running'`,
    [orgId, reportId, reason],
  );
  return rowCount === 1;
}

/** Where the next page starts: just after this order. */
export type PageCursor = { date: string; order_number: string };

/**
 * Reads one page of orders in the period, oldest first, starting just after
 * `after` (keyset paging: "the next 500 after this order", never "skip 5,000",
 * so a page is as fast at the end of the year as at the start). Postgres adds
 * the page up by month, product and customer; only the totals come back.
 * `next` is null on the last page.
 */
export async function readOrdersPage(
  db: Client,
  orgId: string,
  period: { from: string; to: string },
  after: PageCursor | null,
): Promise<{ totals: PageTotals; next: PageCursor | null }> {
  // 1. The page: which orders, in a fixed order (date, then number), so a
  //    replay of this step reads exactly the same orders.
  const { rows: page } = await db.query<{ order_number: string; order_date: string }>(
    `select order_number, order_date::text as order_date
     from orders
     where org_id = $1 and order_date between $2::date and $3::date
       and ($4::date is null or (order_date, order_number) > ($4::date, $5::text))
     order by order_date, order_number
     limit $6`,
    [orgId, period.from, period.to, after?.date ?? null, after?.order_number ?? null, ORDERS_PER_PAGE],
  );
  const empty: PageTotals = { orders: 0, units: 0, revenue_cents: 0, months: [], products: [], customers: [] };
  if (page.length === 0) return { totals: empty, next: null };

  // 2. Its totals, grouped three ways in one query. Revenue in whole cents.
  const { rows } = await db.query<Bucket & { kind: "month" | "product" | "customer" }>(
    `with lines as (
       select o.order_number, o.order_date, o.customer_id, oi.product_id, oi.quantity,
              round(oi.quantity * oi.unit_price * 100)::float8 as cents
       from orders o
       join order_items oi on oi.org_id = o.org_id and oi.order_number = o.order_number
       where o.org_id = $1 and o.order_number = any($2::text[])
     )
     select 'month' as kind, to_char(order_date, 'YYYY-MM') as key, to_char(order_date, 'YYYY-MM') as label, null::text as detail,
            count(distinct order_number)::int as orders, sum(quantity)::int as units, sum(cents)::float8 as revenue_cents
     from lines group by 2, 3
     union all
     select 'product', l.product_id::text, p.name, c.name,
            count(distinct l.order_number)::int, sum(l.quantity)::int, sum(l.cents)::float8
     from lines l
     join products p   on p.org_id = $1 and p.product_id = l.product_id
     join categories c on c.org_id = $1 and c.category_id = p.category_id
     group by l.product_id, p.name, c.name
     union all
     select 'customer', l.customer_id::text, cu.name, cu.city,
            count(distinct l.order_number)::int, sum(l.quantity)::int, sum(l.cents)::float8
     from lines l
     join customers cu on cu.org_id = $1 and cu.customer_id = l.customer_id
     group by l.customer_id, cu.name, cu.city`,
    [orgId, page.map((o) => o.order_number)],
  );

  const pick = (kind: string): Bucket[] =>
    rows.filter((r) => r.kind === kind).map(({ key, label, detail, orders, units, revenue_cents }) => ({ key, label, detail, orders, units, revenue_cents }));
  const months = pick("month");
  const last = page[page.length - 1]!;
  return {
    totals: {
      // Every order on the page, including any without lines (they add nothing else).
      orders: page.length,
      units: months.reduce((n, b) => n + b.units, 0),
      revenue_cents: months.reduce((n, b) => n + b.revenue_cents, 0),
      months,
      products: pick("product"),
      customers: pick("customer"),
    },
    // A short page is the last one: there is nothing after it.
    next: page.length < ORDERS_PER_PAGE ? null : { date: last.order_date, order_number: last.order_number },
  };
}

/**
 * Saves the finished report and hands it over for approval. Only a report
 * that is still running changes, so saving twice writes once.
 */
export async function saveResult(db: Client, orgId: string, reportId: string, report: SalesReport): Promise<void> {
  await db.query(
    `update reports set result = $3::jsonb, status = 'awaiting_approval', stage = 'awaiting_approval', input_request = null, updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'running'`,
    [orgId, reportId, JSON.stringify(report)],
  );
}

/**
 * Publishes an approved report. Only a report still waiting for approval
 * changes, so publishing twice publishes once, and a report that expired or
 * was refused meanwhile is never published. Returns whether it changed.
 */
export async function publishReport(db: Client, orgId: string, reportId: string, approvedBy: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update reports set status = 'published', stage = 'done', approved_by = $3, approved_at = now(), published_at = now(), finished_at = now(), updated_at = now()
     where org_id = $1 and report_id = $2 and status = 'awaiting_approval'`,
    [orgId, reportId, approvedBy],
  );
  return rowCount === 1;
}

/**
 * Ends a report early, with a reason the user can act on. Only a report that
 * hasn't ended yet (running or awaiting approval) changes, so an ended report
 * is never overwritten by a late or repeated step.
 */
export async function stopReport(db: Client, orgId: string, reportId: string, status: "refused" | "expired" | "failed", reason: string): Promise<void> {
  await db.query(
    `update reports set status = $3, stage = 'done', input_request = null, status_reason = left($4, 500), finished_at = now(), updated_at = now()
     where org_id = $1 and report_id = $2 and status in ('running', 'awaiting_approval')`,
    [orgId, reportId, status, reason],
  );
}

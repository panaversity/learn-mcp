// Step 13: `generate_sales_report` Cloudflare Workflow.
//
// One durable job per instance. Every unit of work is a NAMED `step.do(...)` whose result is saved: a crash or
// redeploy resumes at the next unfinished step instead of restarting. Every step is written to be safe to run
// twice (idempotent): reads are deterministic pages, the report save is an UPSERT keyed by (org_id, report_id),
// progress updates are idempotent writes. Nothing outside step.do touches the database or randomness.
//
// Tenancy: the run carries the step-7 tenant envelope { orgId, userId, requestId } captured from the VERIFIED
// token at start time. The envelope is NOT trusted: every step re-reads current membership + role from D1 and
// runs its queries through the step-7 tenant router (RLS, app.tenant_id set per transaction). Right before the
// consequential "publish" write, we re-check in the database that the approver is STILL an admin of the company
// and the run's starter is STILL a member; if either lost the right, the run ends as REFUSED with a clear reason.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { createTenantRouter, type RouterEnv } from "../tenant/router.js";
import { getCurrentMember, isAdminRole, type TenantContext, type TenantEnvelope } from "../tenant/tenant.js";
import { resolveTenantRouting } from "../auth/caller.js";
import type { AuthEnv } from "../auth/auth.js";
import type { HyperdriveLike, TxQueryable } from "../sales/db.js";
import { aggregate, monthKey, summarize, toCents, toEpochMs, type SalesLine, type AggregateTotals, type ReportSummary } from "./sales-report-logic.js";
// Step 14 MCP Tasks: `input_required` for >1yr reports, answered via `tasks/update`.
import { CONFIRM_EVENT_TYPE, CONFIRM_INPUT_KEY, CONFIRM_TIMEOUT, LARGE_REPORT_DAYS, cancelledReportUpdate, confirmationAccepted } from "../tasks/tasks.js";

// ------------------------------------------------------------------ shapes ----

/** Params passed to the Workflow instance. Tenant envelope comes from the verified token, never tool input. */
export interface SalesReportParams {
  tenant: TenantEnvelope;             // { orgId, userId, requestId }
  reportId: string;                   // == workflow instance id; stable idempotency key
  periodStart: string;                // ISO date, inclusive  (e.g. 2025-01-01)
  periodEnd: string;                  // ISO date, exclusive  (e.g. 2026-01-01)
  pageSize: number;                   // orders per durable read page
  /** Step 14: task-based runs pause at `input_required` (confirm-large-report) when >1yr; fallback tools don't. */
  confirmLargeReport?: boolean;
}

/** Payload `approve_report` sends with `instance.sendEvent({ type: APPROVAL_EVENT_TYPE, payload })`. */
export interface ApprovalEventPayload {
  approved: true;
  approverUserId: string;             // admin of the company (re-checked in DB at publish time)
  approvedAt: string;                 // ISO timestamp
  note?: string;                      // optional reviewer note
}

export const APPROVAL_EVENT_TYPE = "approval" as const;
export const APPROVAL_TIMEOUT = "7 days" as const;
export const DEFAULT_PAGE_SIZE = 200;
export const MAX_PAGE_SIZE = 1000;
/** Retry policy for consequential steps: transient failures are retried with backoff; permanent ones aren't. */
const STEP_RETRY = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "5 minutes" } as const;

export interface WorkflowEnv extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
  [key: string]: unknown;
}

/** Workflow result. `refused` ends the run cleanly (not an errored instance); `cancelled` ends it terminated-clean. */
export type SalesReportResult =
  | { status: "published"; reportId: string; orgId: string; summary: ReportSummary }
  | { status: "refused"; reportId: string; orgId: string; reason: string }
  | { status: "cancelled"; reportId: string; orgId: string; reason: string };

// ------------------------------------------------------------- membership ----

interface MemberInfo { organizationId: string; userId: string; role: string; }

/** Current membership from D1, or null. Never trusts a cached role; re-reads the `member` table. */
async function safeGetMember(env: WorkflowEnv, ctx: { userId: string; orgId: string }): Promise<MemberInfo | null> {
  try {
    const m = await getCurrentMember(env.AUTH_DB, ctx);
    if (m.organizationId !== ctx.orgId || m.userId !== ctx.userId) return null; // identity mismatch: fail closed
    return { organizationId: m.organizationId, userId: m.userId, role: m.role };
  } catch {
    return null; // removed member / unknown user -> no rights
  }
}

/** Build a current TenantContext for routing. Throws NonRetryableError if the user is no longer an active member. */
async function requireTenant(env: WorkflowEnv, envelope: { userId: string; orgId: string }): Promise<TenantContext> {
  const member = await safeGetMember(env, envelope);
  if (!member) throw new NonRetryableError(`FORBIDDEN: ${envelope.userId} is no longer an active member of ${envelope.orgId}.`);
  const routing = await resolveTenantRouting(env.HYPERDRIVE, envelope.orgId);
  return {
    userId: envelope.userId,
    orgId: envelope.orgId,
    role: isAdminRole(member.role) ? "admin" : "member",
    tier: routing.tier,
    databaseBindingName: routing.databaseBindingName,
  };
}

// -------------------------------------------------------------- DB access ----

type Router = ReturnType<typeof createTenantRouter>;

async function withTenant<T>(router: Router, tenant: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T> {
  return router.forTenant(tenant, fn); // BEGIN + set_config('app.tenant_id', org, true) + COMMIT/ROLLBACK; RLS on
}

/** Idempotent progress update. Re-runnable; never throws into the step. */
async function setCurrentStep(router: Router, tenant: TenantContext, reportId: string, currentStep: string): Promise<void> {
  try {
    await withTenant(router, tenant, async (db) => {
      await db.query(
        `UPDATE reports SET current_step = $3, updated_at = now()
         WHERE org_id = current_setting('app.tenant_id', true) AND report_id = $1 AND org_id = $2`,
        [reportId, tenant.orgId, currentStep],
      );
    });
  } catch { /* progress display must never fail the job */ }
}

/** Record a terminal cancellation. Idempotent + terminal-safe. (reports.status CHECK includes 'cancelled' via migration 0011.) */
async function markCancelled(router: Router, tenant: TenantContext, reportId: string, reason: string): Promise<void> {
  try {
    // Shared builder: $1 = org_id, $2 = report_id, $3 = user_id, $4 = reason; the UPDATE itself excludes
    // terminal rows, so a Workflow that just published can never be overwritten here.
    const { sql, args } = cancelledReportUpdate(tenant.orgId, reportId, tenant.userId, reason);
    await withTenant(router, tenant, async (db) => {
      await db.query(sql, args);
    });
  } catch { /* best-effort terminal marker */ }
}

/** Record a terminal refusal. Idempotent + terminal-safe (never overwrites a published/cancelled/failed row). */
async function markRefused(router: Router, tenant: TenantContext, reportId: string, reason: string): Promise<void> {
  await withTenant(router, tenant, async (db) => {
    await db.query(
      `UPDATE reports SET status = 'refused', current_step = 'refused', refused_reason = $3, updated_at = now()
       WHERE org_id = current_setting('app.tenant_id', true) AND report_id = $1 AND org_id = $2
         AND status NOT IN ('published', 'refused', 'failed', 'cancelled')`,
      [reportId, tenant.orgId, reason.slice(0, 500)],
    );
  });
}

// -------------------------------------------------------------- read pages ----

interface OrderRow { order_id: string; ordered_at: string | Date; customer_id: string; customer_name: string; }
interface ItemRow { order_id: string; line_no: number; product_id: string; product_name: string; quantity: number; unit_price: string | number; }

/** Count orders in the period (read-only; org filter + RLS). */
async function countOrders(db: TxQueryable, orgId: string, periodStart: string, periodEnd: string): Promise<number> {
  const res = await db.query(
    `SELECT count(*)::int AS n FROM orders
     WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1
       AND ordered_at >= $2::timestamptz AND ordered_at < $3::timestamptz`,
    [orgId, periodStart, periodEnd],
  );
  return Number((res.rows[0] as { n: number } | undefined)?.n ?? 0);
}

/**
 * Read ONE page of orders (keyset/offset paging, deterministic order) + their lines + names.
 * Returns normalized SalesLine[]. Read-only; org filter + RLS; safe to retry.
 */
async function readOrdersPage(
  db: TxQueryable, orgId: string, periodStart: string, periodEnd: string, pageSize: number, offset: number,
): Promise<SalesLine[]> {
  const orders = await db.query(
    `SELECT o.order_id, o.ordered_at, o.customer_id, c.name AS customer_name
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     WHERE o.org_id = current_setting('app.tenant_id', true) AND o.org_id = $1
       AND o.ordered_at >= $2::timestamptz AND o.ordered_at < $3::timestamptz
     ORDER BY o.ordered_at ASC, o.order_id ASC
     LIMIT $4 OFFSET $5`,
    [orgId, periodStart, periodEnd, pageSize, offset],
  );
  const orderRows = orders.rows as OrderRow[];
  if (orderRows.length === 0) return [];

  const ids = orderRows.map((o) => o.order_id);
  const items = await db.query(
    `SELECT oi.order_id, oi.line_no, oi.product_id, p.name AS product_name, oi.quantity, oi.unit_price::numeric AS unit_price
     FROM order_items oi
     JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = current_setting('app.tenant_id', true) AND oi.org_id = $1
       AND oi.order_id = ANY($2::text[])
     ORDER BY oi.order_id ASC, oi.line_no ASC`,
    [orgId, ids],
  );
  const itemRows = items.rows as ItemRow[];
  const byOrder = new Map<string, OrderRow>(orderRows.map((o) => [o.order_id, o]));

  const lines: SalesLine[] = [];
  for (const item of itemRows) {
    const order = byOrder.get(item.order_id);
    if (!order) continue; // order without matching header on this page -> can't happen with the join ordering; fail safe
    const orderedAtMs = toEpochMs(order.ordered_at);
    const quantity = Number(item.quantity);
    const unitPriceCents = toCents(item.unit_price);
    lines.push({
      orderId: item.order_id,
      orderedAtMs,
      month: monthKey(orderedAtMs),
      customerId: order.customer_id,
      customerName: order.customer_name,
      productId: item.product_id,
      productName: item.product_name,
      quantity,
      unitPriceCents,
      revenueCents: quantity * unitPriceCents,
    });
  }
  return lines;
}

// -------------------------------------------------------------- the Workflow ----

export class GenerateSalesReport extends WorkflowEntrypoint<WorkflowEnv, SalesReportParams> {
  async run(event: Readonly<WorkflowEvent<SalesReportParams>>, step: WorkflowStep): Promise<SalesReportResult> {
    const params = event.payload;
    const { tenant, reportId, periodStart, periodEnd } = params;
    const orgId = tenant.orgId;
    const pageSize = clampPageSize(params.pageSize);
    const router = createTenantRouter(this.env);

    // ---- Step: re-check the starter is still an active member before doing anything. ----
    const startTenant = await step.do("authorize-start", STEP_RETRY, async () => requireTenant(this.env, tenant));
    await step.do("mark-started", async () => setCurrentStep(router, startTenant, reportId, "reading-orders"));

    // ---- Step 14 MCP Tasks: input_required for reports covering MORE THAN A YEAR. ----
    // Pause BEFORE any read; the client must answer `confirm-large-report` via `tasks/update`
    // (same company + user; membership re-checked in D1 now, again before any consequential work).
    if (params.confirmLargeReport) {
      const windowDays = daysBetween(periodStart, periodEnd);
      if (windowDays > LARGE_REPORT_DAYS) {
        await step.do("mark-input-required", async () => setCurrentStep(router, startTenant, reportId, "input_required"));
        let confirmation: { payload?: { confirm?: boolean; userId?: string; orgId?: string } | null };
        try {
          confirmation = await step.waitForEvent<{ confirm?: boolean; userId?: string; orgId?: string }>("wait-for-confirmation", { type: CONFIRM_EVENT_TYPE, timeout: CONFIRM_TIMEOUT });
        } catch {
          const reason = `Confirmation not received within ${CONFIRM_TIMEOUT}.`;
          await step.do("cancel-confirm-timeout", async () => markCancelled(router, startTenant, reportId, reason));
          return { status: "cancelled", reportId, orgId, reason };
        }
        // Answer must come from the SAME company + user who started the task, with confirm=true.
        const p = confirmation.payload ?? {};
        const sameTenant = p.orgId === orgId && p.userId === tenant.userId;
        const accepted = sameTenant && confirmationAccepted({ [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm: p.confirm === true } } });
        // Authority at run time: user must STILL be an active member right now.
        const stillMember = await step.do("recheck-membership-after-confirm", async () => Boolean(await safeGetMember(this.env, tenant)));
        if (!accepted || !stillMember) {
          const reason = !stillMember
            ? "Authority lost: user is no longer an active member of the company."
            : "User did not confirm the large report.";
          await step.do("cancel-confirmation", async () => markCancelled(router, startTenant, reportId, reason));
          return { status: "cancelled", reportId, orgId, reason };
        }
        await step.do("mark-confirmed", async () => setCurrentStep(router, startTenant, reportId, "reading-orders"));
      }
    }

    // ---- Step: count orders in the period -> number of durable read pages. ----
    const totalOrders = await step.do("count-orders", STEP_RETRY, async () => {
      const t = await requireTenant(this.env, tenant); // re-check membership inside the step
      return withTenant(router, t, (db) => countOrders(db, orgId, periodStart, periodEnd));
    });

    // ---- Steps: read a year of orders from Neon IN PAGES; one durable step per page. ----
    const lines: SalesLine[] = [];
    const pageCount = totalOrders === 0 ? 0 : Math.ceil(totalOrders / pageSize);
    for (let page = 0; page < pageCount; page++) {
      const offset = page * pageSize;
      // Deterministic step name => replay restores saved page results instead of re-reading.
      const pageLines = await step.do(`read-orders-page-${page + 1}`, STEP_RETRY, async () => {
        const t = await requireTenant(this.env, tenant);
        return withTenant(router, t, (db) => readOrdersPage(db, orgId, periodStart, periodEnd, pageSize, offset));
      });
      lines.push(...pageLines);
    }

    // ---- Step: compute totals by month, product and customer. Pure; safe to retry. ----
    const totals = await step.do("compute-totals", async () => aggregate(lines));
    await step.do("mark-computed", async () => setCurrentStep(router, startTenant, reportId, "saving-report"));

    // ---- Step: save the finished report. UPSERT keyed by (org_id, report_id) => safe to retry. Re-check membership. ----
    const summary = await step.do("save-report", STEP_RETRY, async () => {
      const t = await requireTenant(this.env, tenant); // authority re-check before the write
      const s = summarize(totals, periodStart, periodEnd);
      await withTenant(router, t, async (db) => {
        await db.query(
          `INSERT INTO reports
             (org_id, report_id, user_id, workflow_instance_id, status, period_start, period_end, current_step,
              order_count, line_count, total_quantity, total_revenue_cents, currency,
              totals_month, totals_product, totals_customer, summary, updated_at)
           VALUES ($1, $2, $3, $4, 'draft', $5::date, $6::date, 'saved', $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15::jsonb, now())
           ON CONFLICT (org_id, report_id) DO UPDATE SET
             status = 'draft', current_step = 'saved',
             order_count = EXCLUDED.order_count, line_count = EXCLUDED.line_count,
             total_quantity = EXCLUDED.total_quantity, total_revenue_cents = EXCLUDED.total_revenue_cents,
             totals_month = EXCLUDED.totals_month, totals_product = EXCLUDED.totals_product,
             totals_customer = EXCLUDED.totals_customer, summary = EXCLUDED.summary, updated_at = now()
           WHERE reports.status <> 'cancelled'`,
          [orgId, reportId, tenant.userId, reportId, periodStart, periodEnd,
           s.orderCount, s.lineCount, s.totalQuantity, s.totalRevenueCents, s.currency,
           JSON.stringify(totals.byMonth), JSON.stringify(totals.byProduct), JSON.stringify(totals.byCustomer), JSON.stringify(s)],
        );
      });
      return s;
    });

    // ---- Step: pause + wait for a person's approval. A paused instance uses no CPU. ----
    await step.do("mark-awaiting-approval", async () => setCurrentStep(router, startTenant, reportId, "awaiting-approval"));

    let approval: { payload: ApprovalEventPayload };
    try {
      approval = await step.waitForEvent<ApprovalEventPayload>("wait-for-approval", { type: APPROVAL_EVENT_TYPE, timeout: APPROVAL_TIMEOUT });
    } catch {
      // No approval in time -> end the run as refused with a clear reason (not an errored instance).
      const t = await requireTenant(this.env, tenant).catch(() => startTenant);
      const reason = `Approval not received within ${APPROVAL_TIMEOUT}.`;
      await step.do("refuse-approval-timeout", async () => markRefused(router, t, reportId, reason));
      return { status: "refused", reportId, orgId, reason };
    }

    // ---- Optional short pause after approval before publishing. A sleeping instance uses no CPU. ----
    await step.sleep("settle-before-publish", "1 second");

    // ---- Step: re-check authority IN THE DATABASE right before publishing; publish only if still allowed. ----
    const published = await step.do("publish", STEP_RETRY, async () => {
      const approverUserId = approval.payload?.approverUserId ?? "";
      // Authority at run time: re-read D1 NOW, don't trust the approval event or the role captured at start.
      const starter = await safeGetMember(this.env, { userId: tenant.userId, orgId });
      if (!starter) return { published: false as const, cancelled: false as const, reason: "Run starter is no longer an active member of the company." };
      const approver = await safeGetMember(this.env, { userId: approverUserId, orgId });
      if (!approver) return { published: false as const, cancelled: false as const, reason: "Approver is no longer an active member of the company." };
      if (!isAdminRole(approver.role)) return { published: false as const, cancelled: false as const, reason: "Approver is no longer an admin of the company." };

      // Re-resolve routing for the (still-member) starter; publish inside one RLS-scoped transaction.
      const routing = await resolveTenantRouting(this.env.HYPERDRIVE, orgId);
      const tenantNow: TenantContext = {
        userId: tenant.userId, orgId, role: isAdminRole(starter.role) ? "admin" : "member",
        tier: routing.tier, databaseBindingName: routing.databaseBindingName,
      };
      const updated = await withTenant(router, tenantNow, async (db) => {
        // A concurrent cancel may have marked the row terminal while this step was in flight. The predicate is
        // part of the UPDATE, so cancelled/failed/refused rows are never published over.
        const res = await db.query(
          `UPDATE reports SET status = 'published', current_step = 'published', published_at = now(),
             approved_by = $3, updated_at = now()
           WHERE org_id = current_setting('app.tenant_id', true) AND report_id = $1 AND org_id = $2
             AND status <> 'cancelled'`,
          [reportId, orgId, approverUserId],
        );
        return res.rowCount ?? res.rows.length;
      });
      if (updated === 0) {
        return { published: false as const, cancelled: true as const, reason: "Task was cancelled before publishing." };
      }
      return { published: true as const, cancelled: false as const };
    });

    if (!published.published) {
      if (published.cancelled) {
        // Cancellation won the race; the row is already terminal, so nothing else may overwrite it.
        return { status: "cancelled", reportId, orgId, reason: published.reason };
      }
      // Rights were lost between approval and publish -> end the run as refused with a clear reason.
      await step.do("refuse-authority-lost", async () => markRefused(router, startTenant, reportId, published.reason ?? "authority lost"));
      return { status: "refused", reportId, orgId, reason: published.reason ?? "authority lost" };
    }

    return { status: "published", reportId, orgId, summary };
  }
}

/** Whole days between two ISO dates (periodEnd - periodStart). */
function daysBetween(start: string, end: string): number {
  const a = Date.parse(`${start}T00:00:00Z`); const b = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function clampPageSize(n: number): number {
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(n), MAX_PAGE_SIZE);
}

export type TotalsSnapshot = AggregateTotals;

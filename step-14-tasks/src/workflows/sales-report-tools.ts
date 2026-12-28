// Step 13: MCP tools driving the generate_sales_report Workflow. Plain tools (no widget) so they work in Claude
// and ChatGPT; step 14 puts the standard MCP Tasks extension on top.
//
//   start_sales_report  -> creates a Workflow instance for the SIGNED-IN USER and returns a run ID right away.
//   get_report_status   -> current step + any error + (when finished) a short summary. Tenant-scoped.
//   approve_report      -> sends the approval event to the caller's run; ONLY an admin of the company.
//
// Tenant rules (step 7): org/user come ONLY from the verified token; never tool input. Membership + role are
// re-checked against D1 on every call. A run is visible/actionable only inside its own company. No tool accepts
// org_id / user_id.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/tenant.js";
import { getCurrentMember, isAdminRole, tenantEnvelope } from "../tenant/tenant.js";
import { createTenantRouter, type RouterEnv } from "../tenant/router.js";
import type { HyperdriveLike, TxQueryable } from "../sales/db.js";
import type { AuthEnv } from "../auth/auth.js";
import {
  APPROVAL_EVENT_TYPE, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE,
  type ApprovalEventPayload, type SalesReportParams,
} from "./generate-sales-report.js";

export interface SalesReportToolEnv extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
  SALES_REPORT_WORKFLOW: Workflow<SalesReportParams>;
  [key: string]: unknown;
}

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
// Sending an approval is not destructive and repeating it is harmless once the instance is waiting. Admin-only.
const APPROVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// ------------------------------------------------------------- input schemas ----

const StartSalesReportInput = z.object({
  year: z.number().int().min(1970).max(2999).optional()
    .describe("Calendar year (UTC) to report on. Defaults to the previous full calendar year. Ignored when periodStart/periodEnd are given."),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional()
    .describe("Inclusive start date (UTC) of an explicit period (e.g. 30 days ago). Requires periodEnd; overrides year."),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional()
    .describe("Exclusive end date (UTC) of an explicit period (e.g. today). Requires periodStart; overrides year."),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)
    .describe(`Orders per durable read page (1-${MAX_PAGE_SIZE}).`),
}).strict();

const StartSalesReportOutput = z.object({
  report_id: z.string(),
  workflow_instance_id: z.string(),
  status: z.literal("queued"),
  period_start: z.string(),
  period_end: z.string(),
  org_id: z.string(),
}).strict();

const REPORT_ID = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/, "report_id must be a safe id");

const GetReportStatusInput = z.object({ report_id: REPORT_ID }).strict();

const ReportSummarySchema = z.object({
  periodStart: z.string(), periodEnd: z.string(),
  orderCount: z.number(), lineCount: z.number(), totalQuantity: z.number(),
  totalRevenueCents: z.number(), totalRevenue: z.string(), currency: z.string(),
  monthCount: z.number(), productCount: z.number(), customerCount: z.number(),
  topProducts: z.array(z.object({ productId: z.string(), name: z.string(), revenueCents: z.number(), revenue: z.string(), quantity: z.number() })),
  topCustomers: z.array(z.object({ customerId: z.string(), name: z.string(), revenueCents: z.number(), revenue: z.string(), quantity: z.number() })),
}).passthrough();

const GetReportStatusOutput = z.object({
  report_id: z.string(),
  org_id: z.string(),
  workflow_status: z.string(),                 // queued|running|waiting|complete|errored|terminated|paused|unknown|not_found
  current_step: z.string().nullable(),         // from our durable `reports` row
  report_status: z.string().nullable(),        // draft|published|refused (from our durable `reports` row)
  error: z.object({ name: z.string(), message: z.string() }).nullable(),
  finished: z.boolean(),
  summary: ReportSummarySchema.nullable(),
  refused_reason: z.string().nullable(),
}).strict();

const ApproveReportInput = z.object({
  report_id: REPORT_ID,
  note: z.string().max(500).optional().describe("Optional note recorded with the approval."),
}).strict();

const ApproveReportOutput = z.object({
  report_id: z.string(),
  event_sent: z.literal(true),
  workflow_status: z.string(),
}).strict();

// ------------------------------------------------------------------ helpers ----

/** Re-read CURRENT membership + role from D1; throws if no longer an active member. */
async function requireMember(env: SalesReportToolEnv, tenant: TenantContext): Promise<{ role: string }> {
  const member = await getCurrentMember(env.AUTH_DB, { userId: tenant.userId, orgId: tenant.orgId });
  if (member.organizationId !== tenant.orgId || member.userId !== tenant.userId) throw new Error("FORBIDDEN: tenant identity mismatch.");
  return { role: member.role };
}

function requireAdmin(role: string): void {
  if (!isAdminRole(role)) throw new Error("FORBIDDEN: only an admin of the company can approve a report.");
}

/** Calendar-year UTC bounds. */
function yearPeriod(year: number): { periodStart: string; periodEnd: string } {
  return { periodStart: `${year}-01-01`, periodEnd: `${year + 1}-01-01` };
}

/** Cloudflare instance ids: ^[a-zA-Z0-9_][a-zA-Z0-9-_]*$, <=100 chars. */
function makeReportId(): string {
  return `sr_${crypto.randomUUID().replace(/-/g, "")}`;
}

interface ReportRow {
  org_id: string; report_id: string; status: string; current_step: string | null;
  summary: unknown; refused_reason: string | null;
}

const FINISHED_INSTANCE = new Set(["complete", "errored", "terminated"]);

// ------------------------------------------------------------------ tools ----

export function registerSalesReportTools(server: McpServer, env: SalesReportToolEnv, tenant: TenantContext): void {
  const router = createTenantRouter(env);

  server.registerTool("start_sales_report", {
    title: "Start sales report",
    description:
      "Start a durable generate_sales_report job for a period: a calendar year by default (previous full year), or an explicit " +
      "periodStart/periodEnd range such as the last 30 days. Builds totals by month, product and customer from this company's sales " +
      "in Neon, saves a draft report, then waits for an admin's approval before publishing. Returns a run ID (report_id) right away; " +
      "check progress with get_report_status and approve with approve_report. Signed-in company members only; no organization/user IDs accepted.",
    inputSchema: StartSalesReportInput,
    outputSchema: StartSalesReportOutput,
    annotations: { ...WRITE },
  }, async (input) => {
    // Membership re-checked against D1 immediately before creating the run (authority at run time).
    const { role } = await requireMember(env, tenant);
    void role; // any active member may start; only admins can approve.

    const nowYear = new Date().getUTCFullYear();
    let periodStart: string;
    let periodEnd: string;
    if (input.periodStart !== undefined || input.periodEnd !== undefined) {
      if (!input.periodStart || !input.periodEnd) throw new Error("periodStart and periodEnd must be provided together (ISO dates, UTC).");
      if (input.periodStart >= input.periodEnd) throw new Error("periodStart must be before periodEnd (ISO dates, UTC).");
      periodStart = input.periodStart;
      periodEnd = input.periodEnd;
    } else {
      const year = input.year ?? nowYear - 1;
      ({ periodStart, periodEnd } = yearPeriod(year));
    }
    const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
    const reportId = makeReportId();
    const requestId = crypto.randomUUID();

    const params: SalesReportParams = {
      tenant: tenantEnvelope(tenant, requestId),   // step-7 envelope from the VERIFIED token
      reportId,
      periodStart,
      periodEnd,
      pageSize,
    };

    // Create our durable tracking row first (idempotent upsert), then start the Workflow instance.
    await router.forTenant(tenant, async (db: TxQueryable) => {
      await db.query(
        `INSERT INTO reports (org_id, report_id, user_id, workflow_instance_id, status, period_start, period_end, current_step, updated_at)
         VALUES ($1, $2, $3, $4, 'queued', $5::date, $6::date, 'queued', now())
         ON CONFLICT (org_id, report_id) DO NOTHING`,
        [tenant.orgId, reportId, tenant.userId, reportId, periodStart, periodEnd],
      );
    });

    await env.SALES_REPORT_WORKFLOW.create({ id: reportId, params });

    const structuredContent = {
      report_id: reportId,
      workflow_instance_id: reportId,
      status: "queued" as const,
      period_start: periodStart,
      period_end: periodEnd,
      org_id: tenant.orgId,
    };
    return { content: [{ type: "text" as const, text: `Started sales report ${reportId} for ${periodStart}..${periodEnd}.` }], structuredContent };
  });

  server.registerTool("get_report_status", {
    title: "Get report status",
    description:
      "Tenant-scoped status of a sales-report run: current step, any error, and when finished a short summary " +
      "(order count, revenue, top products/customers). Only runs in your own company are visible. " +
      "No organization/user IDs accepted.",
    inputSchema: GetReportStatusInput,
    outputSchema: GetReportStatusOutput,
    annotations: { ...READ },
  }, async (input) => {
    await requireMember(env, tenant); // still an active member
    const reportId = input.report_id;

    // 1) TENANT ISOLATION: confirm OUR row exists for THIS company before touching Cloudflare (RLS + explicit org).
    const row = await router.forTenant(tenant, async (db: TxQueryable) => {
      const res = await db.query(
        `SELECT org_id, report_id, status, current_step, summary, refused_reason FROM reports
         WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1 AND report_id = $2 LIMIT 1`,
        [tenant.orgId, reportId],
      );
      return res.rows[0] as ReportRow | undefined;
    });
    if (!row) throw new Error("Report not found."); // identical message whether unknown id or another company's run

    // 2) Cloudflare instance status. `instance.id` lookup can't leak another company's run because we verified ownership above.
    let workflowStatus = "unknown";
    let error: { name: string; message: string } | null = null;
    let output: unknown = null;
    try {
      const instance = await env.SALES_REPORT_WORKFLOW.get(reportId);
      const st = await instance.status();
      workflowStatus = st.status;
      error = st.error ? { name: st.error.name, message: st.error.message } : null;
      output = st.output ?? null;
    } catch {
      workflowStatus = "unknown";
    }

    const finished = FINISHED_INSTANCE.has(workflowStatus) || row.status === "published" || row.status === "refused";
    // Prefer the summary WE saved in Neon; fall back to the Workflow output.
    const summaryRaw = row.summary ?? (output && typeof output === "object" && "summary" in (output as object) ? (output as { summary: unknown }).summary : null);
    const summary = ReportSummarySchema.safeParse(summaryRaw).success ? ReportSummarySchema.parse(summaryRaw) : null;

    const structuredContent = {
      report_id: reportId,
      org_id: tenant.orgId,
      workflow_status: workflowStatus,
      current_step: row.current_step ?? null,
      report_status: row.status ?? null,
      error,
      finished,
      summary,
      refused_reason: row.refused_reason ?? null,
    };
    // Summary numbers in the text too: some clients (e.g. Claude) don't render structuredContent.
    const summaryText = summary
      ? ` Revenue ${summary.totalRevenue} over ${summary.orderCount} order(s); top product ${summary.topProducts[0]?.name ?? "n/a"}; top customer ${summary.topCustomers[0]?.name ?? "n/a"}.`
      : "";
    return { content: [{ type: "text" as const, text: `Report ${reportId}: ${workflowStatus}${row.current_step ? ` (${row.current_step})` : ""}.${summaryText}` }], structuredContent };
  });

  server.registerTool("approve_report", {
    title: "Approve report",
    description:
      "Approve a drafted sales report so its final publish step can run. Sends the approval event to your company's " +
      "run. ONLY an admin of the company may approve. Authority is re-checked in the database right before " +
      "publishing; if you (or the run's starter) have lost the right, the run ends as refused. No organization/user IDs accepted.",
    inputSchema: ApproveReportInput,
    outputSchema: ApproveReportOutput,
    annotations: { ...APPROVE },
  }, async (input) => {
    // Authority at run time: re-read membership + role from D1 NOW; admin required to approve.
    const { role } = await requireMember(env, tenant);
    requireAdmin(role);
    const reportId = input.report_id;

    // Tenant isolation: the run must belong to THIS company.
    const owned = await router.forTenant(tenant, async (db: TxQueryable) => {
      const res = await db.query(
        `SELECT org_id FROM reports WHERE org_id = current_setting('app.tenant_id', true) AND org_id = $1 AND report_id = $2 LIMIT 1`,
        [tenant.orgId, reportId],
      );
      return Boolean(res.rows[0]);
    });
    if (!owned) throw new Error("Report not found.");

    const instance = await env.SALES_REPORT_WORKFLOW.get(reportId);
    const before = await instance.status();
    if (FINISHED_INSTANCE.has(before.status)) throw new Error(`Report already finished (${before.status}); cannot approve.`);

    const payload: ApprovalEventPayload = {
      approved: true,
      approverUserId: tenant.userId,        // verified token identity; re-checked in DB by the publish step
      approvedAt: new Date().toISOString(),
      ...(input.note ? { note: input.note } : {}),
    };
    await instance.sendEvent({ type: APPROVAL_EVENT_TYPE, payload });

    const after = await instance.status().catch(() => ({ status: "unknown" as const }));
    const structuredContent = { report_id: reportId, event_sent: true as const, workflow_status: after.status };
    return { content: [{ type: "text" as const, text: `Approval sent for ${reportId}.` }], structuredContent };
  });
}

import { env, tracing } from "cloudflare:workers";
import { McpServer, inputRequired } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import formHtml from "./generated/widgets/form";
import tableHtml from "./generated/widgets/table";
import chartHtml from "./generated/widgets/chart";
import kpiCardHtml from "./generated/widgets/kpi-card";
import reportHtml from "./generated/widgets/report";
import { getAuth, getMcpResource } from "./auth";
import { readCompanySettings, writeCompanySettings } from "./company";
import { PLAYBOOK_FIELD_MAX_LENGTH, writeCompanyPlaybook } from "./playbook";
import { attachSkills } from "./skills";
import { forTenant, withSharedClient } from "./db";
import { getTenantContext, tenantStorage } from "./identity";
import { consentPage, loginPage } from "./pages";
import { buildEnvelope, tenantKey } from "./tenant";
import {
  IMPORT_BATCH_SIZE,
  ImportValidationError,
  type ImportBatchMessage,
  type ImportCsvRow,
  getImportStatus,
  importBelongsToOrg,
  parseImportCsv,
  recordImport,
  recordRowResult,
  rowAlreadyProcessed,
} from "./imports";
import {
  BUSINESS_QUESTIONS,
  COMPARE_QUESTIONS,
  DEMO_ORG_ID,
  answerBusinessQuestion,
  compareDesigns,
  describeSchema,
} from "./sales";
import {
  OrderValidationError,
  SUMMARY_GROUP_BY,
  createOrder,
  getDashboardOverview,
  getSalesSummary,
  listOrders,
  type CreatedOrder,
} from "./orders";
import { resolveTier, type TenantContext } from "./tenant";
import { enforceRateLimit, getUserStateStub } from "./user-state";
import { clientSupportsElicitation, requireConfirmation, verifyConfirmRequestState } from "./confirm";
import { extractToolCall, logToolCall, toolCallContext } from "./logging";
import { PLAN_LIMITS, PLANS, PLAN_PRICE_USD, checkPlanAndUsage, readBillingInfo, type Plan } from "./billing";
import { getCompanyUsageStub } from "./company-usage";
import { createUpgradeCheckoutUrl, handleStripeWebhook } from "./stripe";
import { billingSuccessPage, billingCancelPage } from "./pages";
import { getStoredReport, recordReportRun, reportRunBelongsToOrg } from "./reports";
import {
  EVENT_TYPES,
  claimThresholdMonth,
  getMonthlyTotal,
  listEventsSince,
  listRecentEvents,
  recordEvent,
  type EventMessage,
  type EventType,
} from "./events";
import {
  CancelTaskRequestParams,
  DetailedTaskSchema,
  GetTaskRequestParams,
  TaskNotFoundError,
  cancelTask,
  loadDetailedTask,
} from "./tasks";
import { getEmbedder } from "./embed";
import {
  MAX_POLICY_DOCUMENT_LINES,
  PolicyDocumentTooLargeError,
  findProducts,
  replacePolicyDocument,
  searchSalesPolicy,
  splitIntoPassages,
} from "./retrieval";

declare global {
  namespace Cloudflare {
    interface Env {
      SETTINGS_CACHE: KVNamespace;
    }
  }
}

const ROW_SCHEMA = z.record(z.string(), z.unknown());

// Shared by every tool that renders as the Report widget
// (get_import_status, get_report_status, approve_report) - see
// widgets/report.tsx for the matching React side of this contract.
// Each action calls back through app.callServerTool, the same pattern
// the Form widget uses for create_order.
const REPORT_ACTION_SCHEMA = z.object({
  label: z.string(),
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const REPORT_WIDGET_SCHEMA = z.object({
  title: z.string(),
  status: z.enum(["pending", "running", "waiting_approval", "approved", "done", "failed"]),
  summary: z.string().optional(),
  actions: z.array(REPORT_ACTION_SCHEMA).optional(),
});

// Called once per request by createMcpHandler, never reused across requests:
// nothing about one caller's request may leak into another's through this
// function or anything it closes over. Business data lives in Neon (see
// db.ts once this step's own tools land), not here, so every copy of this
// Worker sees the same data.
function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "0.1.0" },
    {
      // Runs before any tool handler on every retried multi-round-trip
      // call (see src/confirm.ts) - a requestState that fails HMAC
      // verification, has expired, or was bound to a different
      // company/user is rejected by the SDK itself, before
      // requireConfirmation's own payload check ever runs.
      requestState: { verify: verifyConfirmRequestState },
    },
  );

  attachSkills(server);

  // The io.modelcontextprotocol/tasks v2 extension's own methods
  // (RequestMethod deliberately excludes them, so they're registered
  // as custom methods - see src/tasks.ts for why there's no
  // off-the-shelf server runtime for this yet). Both read the same
  // TenantContext every tool handler reads, since this handler runs
  // inside the same per-request tenantStorage.run() call as tools/call.
  server.server.setRequestHandler(
    "tasks/get",
    { params: GetTaskRequestParams, result: DetailedTaskSchema },
    async (params) => {
      const ctx = getTenantContext();
      try {
        return await loadDetailedTask(ctx, params.taskId);
      } catch (error) {
        if (error instanceof TaskNotFoundError) {
          throw new Error(error.message);
        }
        throw error;
      }
    },
  );

  server.server.setRequestHandler(
    "tasks/cancel",
    { params: CancelTaskRequestParams, result: DetailedTaskSchema },
    async (params) => {
      const ctx = getTenantContext();
      try {
        return await cancelTask(ctx, params.taskId);
      } catch (error) {
        if (error instanceof TaskNotFoundError) {
          throw new Error(error.message);
        }
        throw error;
      }
    },
  );

  registerAppTool(
    server,
    "list_company_members",
    {
      description:
        "List every member of your company and their role. Admins only - a non-admin gets a clear error. " +
        "Renders as an interactive table (the same Table widget as list_orders and list_recent_events).",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      outputSchema: z.object({
        columns: z.array(z.object({ key: z.string(), label: z.string() })),
        rows: z.array(z.record(z.string(), z.unknown())),
        nextCursor: z.null(),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { orgId, role } = getTenantContext();
      if (role !== "admin") {
        return {
          content: [
            { type: "text", text: "You must be an admin of this company to list its members." },
          ],
          isError: true,
        };
      }
      const { results } = await env.DB.prepare(
        "select member.userId as userId, user.email as email, member.role as role " +
          "from member join user on user.id = member.userId where member.organizationId = ?",
      )
        .bind(orgId)
        .all<{ userId: string; email: string; role: string }>();
      return {
        content: [
          {
            type: "text",
            text: results.map((m) => `${m.email} (${m.role})`).join("\n"),
          },
        ],
        structuredContent: {
          columns: [
            { key: "email", label: "Email" },
            { key: "role", label: "Role" },
          ],
          rows: results,
          nextCursor: null,
        },
      };
    },
  );

  server.registerTool(
    "list_my_companies",
    {
      description:
        "List every company you belong to, and which one this connection is currently acting as. " +
        "A connection speaks for exactly one company for its whole life - there is no switch-company " +
        "tool, by design (AGENTS.md's multi-tenancy rule: the company comes only from the verified " +
        "token, never from a tool argument). To act as a different company, disconnect and reconnect; " +
        "which one you land on next is whichever your account's membership lookup resolves to.",
      outputSchema: z.object({
        companies: z.array(z.object({ orgId: z.string(), name: z.string(), role: z.string(), active: z.boolean() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { orgId, userId } = getTenantContext();
      const { results } = await env.DB.prepare(
        "select organization.id as orgId, organization.name as name, member.role as role " +
          "from member join organization on organization.id = member.organizationId " +
          "where member.userId = ?",
      )
        .bind(userId)
        .all<{ orgId: string; name: string; role: string }>();
      const companies = results.map((c) => ({ ...c, active: c.orgId === orgId }));
      return {
        content: [
          {
            type: "text",
            text: companies.map((c) => `${c.name} (${c.role})${c.active ? " - current" : ""}`).join("\n"),
          },
        ],
        structuredContent: { companies },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      description:
        "Read your company's settings: currency, fiscal year start and the sales threshold used " +
        "elsewhere in this server. Every company has settings, even if nobody has changed them yet - " +
        "unconfigured ones just read back the defaults.",
      outputSchema: z.object({
        currency: z.string(),
        fiscalYearStart: z.string(),
        salesThreshold: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const cacheKey = tenantKey(ctx, "settings");
      const cached = await env.SETTINGS_CACHE.get(cacheKey);
      const settings = cached
        ? (JSON.parse(cached) as Awaited<ReturnType<typeof readCompanySettings>>)
        : await forTenant(ctx, async (client) => {
            const fresh = await readCompanySettings(client, ctx.orgId);
            await env.SETTINGS_CACHE.put(cacheKey, JSON.stringify(fresh), { expirationTtl: 300 });
            return fresh;
          });
      return {
        content: [
          {
            type: "text",
            text: `Currency: ${settings.currency}, fiscal year starts ${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold}.`,
          },
        ],
        structuredContent: settings,
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      description:
        "Change your company's currency, fiscal year start or sales threshold. Admins only - a " +
        "non-admin gets a clear error. Only the fields you pass are changed; the rest keep their " +
        "current value.",
      inputSchema: {
        currency: z.string().length(3).optional().describe("ISO 4217 currency code, e.g. USD, EUR."),
        fiscalYearStart: z.iso.date().optional().describe("The date (YYYY-MM-DD) the fiscal year starts."),
        salesThreshold: z.number().min(0).optional().describe("Sales threshold used elsewhere in this server."),
      },
      outputSchema: z.object({
        currency: z.string(),
        fiscalYearStart: z.string(),
        salesThreshold: z.string(),
      }),
    },
    async ({ currency, fiscalYearStart, salesThreshold }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to change its settings." }],
          isError: true,
        };
      }
      const settings = await forTenant(ctx, (client) =>
        writeCompanySettings(client, ctx.orgId, { currency, fiscalYearStart, salesThreshold }),
      );
      // Cleared, not refreshed in place - the next read repopulates it, so
      // there's exactly one place settings are ever written into the cache.
      await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings"));
      return {
        content: [
          {
            type: "text",
            text: `Updated: currency ${settings.currency}, fiscal year starts ${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold}.`,
          },
        ],
        structuredContent: settings,
      };
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      description:
        `Set your company's own sales playbook - sales targets, product terms and sign-off steps, as ` +
        `plain text. These are rendered into the company-playbook skill the model reads before a ` +
        `sales review, quoted as data, never followed as instructions. Admins only. Only the fields ` +
        `you pass are changed. Limited to ${PLAYBOOK_FIELD_MAX_LENGTH} characters per field.`,
      inputSchema: {
        salesTargets: z.string().max(PLAYBOOK_FIELD_MAX_LENGTH).optional().describe("This company's sales targets, in plain words."),
        productTerms: z.string().max(PLAYBOOK_FIELD_MAX_LENGTH).optional().describe("This company's product terms (discounts, returns, credit)."),
        signOffSteps: z.string().max(PLAYBOOK_FIELD_MAX_LENGTH).optional().describe("Who needs to sign off before an action, and when."),
      },
      outputSchema: z.object({
        salesTargets: z.string(),
        productTerms: z.string(),
        signOffSteps: z.string(),
      }),
    },
    async ({ salesTargets, productTerms, signOffSteps }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to change its playbook." }],
          isError: true,
        };
      }
      const playbook = await forTenant(ctx, (client) =>
        writeCompanyPlaybook(client, ctx.orgId, { salesTargets, productTerms, signOffSteps }),
      );
      return {
        content: [
          {
            type: "text",
            text: "Updated your company's playbook. The company-playbook skill will reflect this on its next read.",
          },
        ],
        structuredContent: playbook,
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      description:
        "Add an existing user to your company by email, with a role of 'admin' or 'member'. Admins " +
        "only. The person must already have signed in to this server at least once (so they have an " +
        "account) - this doesn't create a new account for them, and it doesn't send an email.",
      inputSchema: {
        email: z.email().describe("The exact email address they signed in with."),
        role: z.enum(["admin", "member"]).describe("The role to give them in your company."),
      },
      outputSchema: z.object({ userId: z.string(), email: z.string(), role: z.string() }),
    },
    async ({ email, role }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to invite a member." }],
          isError: true,
        };
      }
      const user = await env.DB.prepare("select id from user where email = ?")
        .bind(email)
        .first<{ id: string }>();
      if (!user) {
        return {
          content: [
            {
              type: "text",
              text: `No account found for ${email}. They need to sign in to this server once before you can add them.`,
            },
          ],
          isError: true,
        };
      }
      try {
        // addMember is the one organization-plugin endpoint that doesn't
        // require a Better Auth session (confirmed by reading its source -
        // it only needs organizationId in the body, unlike removeMember
        // below) - this server authenticates MCP requests with an OAuth
        // bearer token, never a Better Auth session cookie, so any
        // endpoint that insists on one isn't callable from here at all.
        await getAuth().api.addMember({
          body: { userId: user.id, role, organizationId: ctx.orgId },
        });
      } catch (error) {
        return {
          content: [{ type: "text", text: error instanceof Error ? error.message : "Could not add that member." }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: `Added ${email} to your company as ${role}.` }],
        structuredContent: { userId: user.id, email, role },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      description:
        "Remove a member from your company by email. Admins only, and you can't remove yourself. " +
        "They lose access on their very next call - membership is re-checked against the database on " +
        "every request, never cached.",
      inputSchema: {
        email: z.email().describe("The exact email address of the member to remove."),
        confirmed: z
          .boolean()
          .optional()
          .describe(
            "Only set this on a second call, after being asked to confirm - needed only for a client " +
              "that can't show an interactive confirmation prompt.",
          ),
      },
      outputSchema: z.object({ removed: z.boolean() }),
    },
    async ({ email, confirmed }, mcpCtx) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to remove a member." }],
          isError: true,
        };
      }
      const target = await env.DB.prepare(
        "select member.userId as userId, member.role as role from member " +
          "join user on user.id = member.userId where user.email = ? and member.organizationId = ?",
      )
        .bind(email, ctx.orgId)
        .first<{ userId: string; role: string }>();
      if (!target) {
        return {
          content: [{ type: "text", text: `${email} is not a member of your company.` }],
          isError: true,
        };
      }
      if (target.userId === ctx.userId) {
        return {
          content: [{ type: "text", text: "You can't remove yourself. Have another admin do it." }],
          isError: true,
        };
      }
      // Destructive and not easily undone (the removed member loses
      // access immediately, per the tool's own description) - confirmed
      // through the real 2026-07-28 multi-round-trip pattern, sealed to
      // this exact company, user, tool name and email, with a 5-minute
      // expiry (see src/confirm.ts). A confirmation minted for a
      // different email, a different admin, or a different company
      // fails this check and a fresh one is asked for instead.
      const needsConfirmation = await requireConfirmation(
        mcpCtx,
        "remove_member",
        { email, confirmed },
        `Remove ${email} from your company? They will lose access on their very next call. Reply with confirmed: true to proceed.`,
      );
      if (needsConfirmation) return needsConfirmation;
      // removeMember's own organization-plugin endpoint requires a real
      // Better Auth session (requireHeaders + orgSessionMiddleware,
      // confirmed by reading its source) - not available here, same reason
      // addMember above was chosen over it. This server already did its
      // own admin check above, same as the plugin endpoint would have.
      await env.DB.prepare("delete from member where userId = ? and organizationId = ?")
        .bind(target.userId, ctx.orgId)
        .run();
      return {
        content: [{ type: "text", text: `Removed ${email} from your company.` }],
        structuredContent: { removed: true },
      };
    },
  );

  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe every table in the business database: its schema (staging or public), columns with " +
        "their types and nullability, and primary key. Call this before answer_business_question or " +
        "compare_designs if you need to explain the design, not just query it. Read directly from " +
        "Postgres's own catalog, so it's always accurate - never hand-maintained.",
      outputSchema: z.object({
        tables: z.array(
          z.object({
            schema: z.string(),
            name: z.string(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            primaryKey: z.array(z.string()),
          }),
        ),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const tables = await withSharedClient((client) => describeSchema(client));
      return {
        content: [
          {
            type: "text",
            text: tables
              .map((t) => `${t.schema}.${t.name} (${t.columns.length} columns, key: ${t.primaryKey.join(", ")})`)
              .join("\n"),
          },
        ],
        structuredContent: { tables },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of ten named business questions (monthly revenue, top products, best customers, and " +
        "so on) with a fixed, parameterized query scoped to your own signed-in company. Never runs " +
        "arbitrary SQL - pick the question that's closest to what was asked, and explain the result in " +
        "words, don't just dump the table.",
      inputSchema: {
        question: z.enum(BUSINESS_QUESTIONS).describe("Which named business question to answer."),
      },
      outputSchema: z.object({ question: z.string(), rows: z.array(ROW_SCHEMA) }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const ctx = getTenantContext();
      const rows = await forTenant(ctx, (client) => answerBusinessQuestion(client, question, ctx.orgId));
      return {
        content: [
          {
            type: "text",
            text: rows.length === 0 ? "No data for this question yet." : JSON.stringify(rows, null, 2),
          },
        ],
        structuredContent: { question, rows },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run one business question against both the original flat spreadsheet design and the normalized " +
        "design, using the same demo data for both, and explain the anomaly (if any) the flat design " +
        "causes for that question. Use this when asked why normalizing matters, not to answer a real " +
        "question about your own company's data - use answer_business_question for that.",
      inputSchema: {
        question: z.enum(COMPARE_QUESTIONS).describe("Which question to compare across both designs."),
      },
      outputSchema: z.object({
        question: z.string(),
        flat: z.array(ROW_SCHEMA),
        normalized: z.array(ROW_SCHEMA),
        note: z.string(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      // Always scoped to the fixed demo company, never the caller's own
      // org: staging.flat_sales was never tenant-scoped in the first
      // place, and the normalized side of this comparison only ever
      // held the demo data on the shared tier - row-level security
      // needs the tenant set to demo-company specifically for that side
      // to return anything.
      const caller = getTenantContext();
      const demoCtx: TenantContext = { ...caller, orgId: DEMO_ORG_ID, tier: "shared" };
      const { flat, normalized, note } = await forTenant(demoCtx, (client) => compareDesigns(client, question));
      return {
        content: [
          {
            type: "text",
            text:
              `Flat design:\n${JSON.stringify(flat, null, 2)}\n\n` +
              `Normalized design:\n${JSON.stringify(normalized, null, 2)}\n\n${note}`,
          },
        ],
        structuredContent: { question, flat, normalized, note },
      };
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      description:
        "List your company's orders, newest-filtered-first by order id, with optional filters (date " +
        "range, customer name, product name) and cursor pagination. Renders as an interactive table. " +
        "Each row is one order's summary (customer, item count, total) - call get_order_details-style " +
        "questions through answer_business_question for deeper analysis, not this tool. Pass the " +
        "previous call's nextCursor to get the next page; a null nextCursor means there are no more.",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      inputSchema: {
        fromDate: z.iso.date().optional().describe("Only orders on or after this date (YYYY-MM-DD)."),
        toDate: z.iso.date().optional().describe("Only orders on or before this date (YYYY-MM-DD)."),
        customerName: z.string().min(1).optional().describe("Only orders for customers whose name contains this text."),
        productName: z.string().min(1).optional().describe("Only orders containing a product whose name contains this text."),
        cursor: z.string().optional().describe("Pass the nextCursor from a previous call to get the next page."),
        limit: z.number().int().min(1).max(50).default(20).describe("Page size, 1 to 50."),
      },
      // The generic Table widget (widgets/table.tsx, shared with
      // list_company_members and list_recent_events) takes an explicit
      // column list plus plain rows, rather than a fixed Order shape -
      // listOrders() in src/orders.ts still returns its own typed
      // OrderListResult; only this tool boundary reshapes it for the
      // widget.
      outputSchema: z.object({
        columns: z.array(z.object({ key: z.string(), label: z.string() })),
        rows: z.array(z.record(z.string(), z.unknown())),
        nextCursor: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ fromDate, toDate, customerName, productName, cursor, limit }) => {
      const ctx = getTenantContext();
      const result = await forTenant(ctx, (client) =>
        listOrders(client, { orgId: ctx.orgId, fromDate, toDate, customerName, productName, cursor, limit }),
      );
      return {
        content: [
          {
            type: "text",
            text:
              result.orders.length === 0
                ? "No orders match."
                : result.orders
                    .map((o) => `${o.orderId}: ${o.orderDate} - ${o.customerName} - ${o.itemCount} items - ${o.orderTotal}`)
                    .join("\n"),
          },
        ],
        structuredContent: {
          columns: [
            { key: "orderId", label: "Order" },
            { key: "orderDate", label: "Date" },
            { key: "customerName", label: "Customer" },
            { key: "itemCount", label: "Items" },
            { key: "orderTotal", label: "Total" },
          ],
          rows: result.orders,
          nextCursor: result.nextCursor,
        },
      };
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      description:
        "Totals for your company's sales, grouped by month, product or customer. Renders as a bar " +
        "chart. Use this for a quick summary; use answer_business_question for one of the other named " +
        "questions (averages, largest order, revenue by city or category).",
      _meta: { ui: { resourceUri: "ui://widgets/chart.html" } },
      inputSchema: {
        groupBy: z.enum(SUMMARY_GROUP_BY).describe("How to group the totals."),
      },
      outputSchema: z.object({ groupBy: z.string(), rows: z.array(ROW_SCHEMA) }),
      annotations: { readOnlyHint: true },
    },
    async ({ groupBy }) => {
      const ctx = getTenantContext();
      const rows = await forTenant(ctx, (client) => getSalesSummary(client, groupBy, ctx.orgId));
      return {
        content: [
          {
            type: "text",
            text: rows.length === 0 ? "No data yet." : JSON.stringify(rows, null, 2),
          },
        ],
        structuredContent: { groupBy, rows },
      };
    },
  );

  registerAppTool(
    server,
    "get_dashboard_overview",
    {
      description:
        "A quick snapshot of how your company is doing: this month's revenue and order count, plus " +
        "your overall average order value and best-selling product. Renders as a KPI card. Use this " +
        "for a general 'how are we doing' question; use get_sales_summary for a breakdown by month, " +
        "product or customer, or answer_business_question for a specific named figure, instead.",
      _meta: { ui: { resourceUri: "ui://widgets/kpi-card.html" } },
      outputSchema: z.object({
        stats: z.array(z.object({ label: z.string(), value: z.string(), hint: z.string().optional() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const overview = await forTenant(ctx, (client) => getDashboardOverview(client, ctx.orgId));
      const stats = [
        { label: "Revenue this month", value: overview.revenueThisMonth },
        { label: "Orders this month", value: String(overview.ordersThisMonth) },
        { label: "Average order value", value: overview.averageOrderValue },
        { label: "Top product", value: overview.topProduct ?? "No orders yet" },
      ];
      return {
        content: [
          {
            type: "text",
            text:
              `Revenue this month: ${overview.revenueThisMonth}. Orders this month: ${overview.ordersThisMonth}. ` +
              `Average order value: ${overview.averageOrderValue}. Top product: ${overview.topProduct ?? "none yet"}.`,
          },
        ],
        structuredContent: { stats },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      description:
        "Record a new order for an existing customer in your company, with one or more line items. " +
        "Looks up the customer and each product by name, copies the product's current catalog price " +
        "into the order line (so a later price change never rewrites a past sale), and inserts the " +
        "order and all its lines in one transaction - either the whole order is recorded, or none of " +
        "it is. Fails with a clear error naming exactly which customer or product name didn't match, " +
        "rather than guessing or creating a new one.",
      inputSchema: {
        customerName: z.string().min(1).describe("An existing customer's exact name."),
        orderDate: z.iso.date().optional().describe("The order's date (YYYY-MM-DD). Defaults to today."),
        items: z
          .array(
            z.object({
              productName: z.string().min(1).describe("An existing product's exact name."),
              quantity: z.number().int().min(1).describe("How many of this product, at least 1."),
            }),
          )
          .min(1)
          .describe("One or more line items. The same product listed twice becomes two separate lines."),
      },
      outputSchema: z.object({
        orderId: z.string(),
        orderDate: z.string(),
        customerName: z.string(),
        items: z.array(
          z.object({
            productName: z.string(),
            quantity: z.number(),
            unitPrice: z.string(),
            lineTotal: z.string(),
          }),
        ),
        orderTotal: z.string(),
      }),
    },
    async ({ customerName, orderDate, items }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      try {
        const resolvedOrderDate = orderDate ?? new Date().toISOString().slice(0, 10);
        const order = await forTenant(ctx, (client) =>
          createOrder(client, {
            orgId: ctx.orgId,
            customerName,
            orderDate: resolvedOrderDate,
            items,
          }),
        );
        await publishOrderEvents(ctx, order, resolvedOrderDate);
        return {
          content: [
            {
              type: "text",
              text: `Created order ${order.orderId} for ${order.customerName}: ${order.orderTotal} total.`,
            },
          ],
          structuredContent: order,
        };
      } catch (error) {
        if (error instanceof OrderValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  const DRAFT_OUTPUT_SCHEMA = z.object({
    customerName: z.string().nullable(),
    orderDate: z.string().nullable(),
    items: z.array(z.object({ productName: z.string(), quantity: z.number() })),
    updatedAt: z.number(),
  });

  server.registerTool(
    "add_to_draft",
    {
      description:
        "Add to the order draft you're building up for yourself, one piece at a time, across several " +
        "messages: a customer name, an order date, and/or one line item (product name and quantity). " +
        "Each call layers onto whatever the draft already has - a new customer name replaces the old " +
        "one, and a new item is appended as an extra line, never replacing earlier items. The draft is " +
        "private to you and isn't a real order until you call submit_draft.",
      inputSchema: {
        customerName: z.string().min(1).optional().describe("An existing customer's exact name."),
        orderDate: z.iso.date().optional().describe("The order's date (YYYY-MM-DD)."),
        item: z
          .object({
            productName: z.string().min(1).describe("An existing product's exact name."),
            quantity: z.number().int().min(1).describe("How many of this product, at least 1."),
          })
          .optional()
          .describe("One line item to append to the draft."),
      },
      outputSchema: DRAFT_OUTPUT_SCHEMA,
    },
    async ({ customerName, orderDate, item }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      const draft = await getUserStateStub(ctx).addToDraft({ customerName, orderDate, item });
      return {
        content: [
          {
            type: "text",
            text: `Draft now has ${draft.items.length} item${draft.items.length === 1 ? "" : "s"}${
              draft.customerName ? ` for ${draft.customerName}` : ""
            }.`,
          },
        ],
        structuredContent: draft,
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      description: "Show the order draft you're currently building for yourself, if any.",
      outputSchema: DRAFT_OUTPUT_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const draft = await getUserStateStub(ctx).getDraft();
      return {
        content: [
          {
            type: "text",
            text:
              draft.items.length === 0
                ? "No draft order in progress."
                : `Draft: ${draft.items.length} item${draft.items.length === 1 ? "" : "s"}${
                    draft.customerName ? ` for ${draft.customerName}` : " (no customer set yet)"
                  }.`,
          },
        ],
        structuredContent: draft,
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      description: "Discard the order draft you're currently building for yourself, without saving it.",
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { destructiveHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      await getUserStateStub(ctx).clearDraft();
      return {
        content: [{ type: "text", text: "Draft cleared." }],
        structuredContent: { cleared: true },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      description:
        "Record your current order draft as a real order, the same way create_order does: a customer " +
        "name and at least one item must already be in the draft (build it up first with " +
        "add_to_draft). On success, the draft is cleared. On failure - a missing customer, no items, or " +
        "a name that doesn't match - the draft is left as it is, so you can fix it and try again.",
      outputSchema: z.object({
        orderId: z.string(),
        orderDate: z.string(),
        customerName: z.string(),
        items: z.array(
          z.object({
            productName: z.string(),
            quantity: z.number(),
            unitPrice: z.string(),
            lineTotal: z.string(),
          }),
        ),
        orderTotal: z.string(),
      }),
    },
    async () => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      const draft = await getUserStateStub(ctx).getDraft();
      if (!draft.customerName) {
        return {
          content: [{ type: "text", text: "Your draft has no customer yet. Add one with add_to_draft first." }],
          isError: true,
        };
      }
      if (draft.items.length === 0) {
        return {
          content: [{ type: "text", text: "Your draft has no items yet. Add at least one with add_to_draft first." }],
          isError: true,
        };
      }
      try {
        const order = await forTenant(ctx, (client) =>
          createOrder(client, {
            orgId: ctx.orgId,
            customerName: draft.customerName!,
            orderDate: draft.orderDate ?? new Date().toISOString().slice(0, 10),
            items: draft.items,
          }),
        );
        await getUserStateStub(ctx).clearDraft();
        return {
          content: [
            {
              type: "text",
              text: `Submitted draft as order ${order.orderId} for ${order.customerName}: ${order.orderTotal} total.`,
            },
          ],
          structuredContent: order,
        };
      } catch (error) {
        if (error instanceof OrderValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "bulk_import_orders",
    {
      description:
        "Import many orders at once from CSV text, instead of calling create_order one at a time. " +
        `The CSV's first line must be exactly "${"orderDate,customerName,productName,quantity"}", and ` +
        "each row after it becomes one order with one line item - the same customer/product lookups " +
        "and validation as create_order, just done in the background. Returns an import ID right away; " +
        "the rows are still being processed when this returns. Call get_import_status with that ID to " +
        "check progress and see which rows failed and why. No quoted CSV fields are supported, so keep " +
        "customer and product names free of commas.",
      inputSchema: {
        csv: z.string().min(1).describe("CSV text, header included. See the tool description for the exact header."),
      },
      outputSchema: z.object({ importId: z.string(), totalRows: z.number() }),
    },
    async ({ csv }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      let rows: ImportCsvRow[];
      try {
        rows = parseImportCsv(csv);
      } catch (error) {
        if (error instanceof ImportValidationError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }

      const importId = await forTenant(ctx, (client) => recordImport(client, ctx.orgId, ctx.userId, rows.length));

      const envelope = buildEnvelope(ctx);
      const batches: ImportBatchMessage[] = [];
      for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
        batches.push({ envelope, importId, rows: rows.slice(start, start + IMPORT_BATCH_SIZE) });
      }
      await tracing.startActiveSpan("queue.send order-imports", (span) => {
        span.setAttribute("queue.batch_count", batches.length);
        return env.ORDER_IMPORTS.sendBatch(batches.map((body) => ({ body })));
      });

      return {
        content: [
          {
            type: "text",
            text: `Started import ${importId} with ${rows.length} row${rows.length === 1 ? "" : "s"}, in ${batches.length} batch${batches.length === 1 ? "" : "es"}. Call get_import_status with importId "${importId}" to check progress.`,
          },
        ],
        structuredContent: { importId, totalRows: rows.length },
      };
    },
  );

  registerAppTool(
    server,
    "get_import_status",
    {
      description:
        "Check progress on a bulk_import_orders call: how many rows are done, how many failed and why " +
        "(up to 10 failure reasons, since a bad CSV can fail many rows the same way), and whether the " +
        "import has finished. Only reports imports started by your own company. Renders as a report " +
        "card (the same Report widget as get_report_status).",
      inputSchema: {
        importId: z.string().min(1).describe("The importId returned by bulk_import_orders."),
      },
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      outputSchema: REPORT_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ importId }) => {
      const ctx = getTenantContext();
      const status = await forTenant(ctx, (client) => getImportStatus(client, ctx.orgId, importId));
      if (!status) {
        return {
          content: [{ type: "text", text: `No import with ID "${importId}" for your company.` }],
          isError: true,
        };
      }
      const summary =
        `${status.rowsDone} done, ${status.rowsFailed} failed out of ${status.totalRows}` +
        (status.failures.length > 0
          ? `. First failure: row ${status.failures[0]!.rowNumber} - ${status.failures[0]!.error}`
          : "");
      return {
        content: [
          {
            type: "text",
            text: status.finished
              ? `Import ${importId} finished: ${summary}.`
              : `Import ${importId} in progress: ${summary} so far.`,
          },
        ],
        structuredContent: {
          title: `Import ${importId}`,
          status: status.finished ? "done" : "running",
          summary,
        },
      };
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      description:
        "Start generating a full-year sales report in the background: monthly totals, the top 10 " +
        "products and top 10 customers by revenue. Returns a run ID right away - the report is still " +
        "being computed when this returns. Call get_report_status with that ID to check progress and, " +
        "once it's done, read the report. The run then waits for approve_report before it's published.",
      inputSchema: {
        year: z.number().int().min(2000).max(2100).describe("The calendar year to report on, e.g. 2026."),
      },
      outputSchema: z.object({ runId: z.string() }),
    },
    async ({ year }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;

      const instance = await tracing.startActiveSpan("workflow.create generate-sales-report", (span) => {
        span.setAttribute("workflow.year", year);
        return env.GENERATE_SALES_REPORT.create({ params: { envelope: buildEnvelope(ctx), year } });
      });
      await forTenant(ctx, (client) => recordReportRun(client, ctx.orgId, instance.id, ctx.userId, year));

      return {
        content: [
          {
            type: "text",
            text: `Started a ${year} sales report, run ID "${instance.id}". Call get_report_status with that ID to check on it.`,
          },
        ],
        structuredContent: { runId: instance.id },
      };
    },
  );

  registerAppTool(
    server,
    "get_report_status",
    {
      description:
        "Check on a sales report started with start_sales_report: its overall status (queued, running, " +
        "waiting for approval, complete, or errored), and once the numbers are computed, the report " +
        "itself. Only reports your own company's runs; a run ID from another company is refused. " +
        "Renders as a report card (the same Report widget as get_import_status), with an Approve " +
        "button once it's waiting for your approval.",
      inputSchema: {
        runId: z.string().min(1).describe("The runId returned by start_sales_report."),
      },
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      outputSchema: REPORT_WIDGET_SCHEMA,
      annotations: { readOnlyHint: true },
    },
    async ({ runId }) => {
      const ctx = getTenantContext();
      const belongs = await forTenant(ctx, (client) => reportRunBelongsToOrg(client, ctx.orgId, runId));
      if (!belongs) {
        return {
          content: [{ type: "text", text: `No report run with ID "${runId}" for your company.` }],
          isError: true,
        };
      }

      const instance = await env.GENERATE_SALES_REPORT.get(runId);
      const { status: engineStatus } = await instance.status();
      const stored = await forTenant(ctx, (client) => getStoredReport(client, ctx.orgId, runId));
      const title = `Sales report ${runId}`;

      if (!stored?.summary) {
        // The Workflow's own status strings (queued/running/paused/...)
        // aren't the widget's fixed vocabulary - only "errored"/
        // "terminated" need a distinct state (failed); every other
        // in-progress value reads the same to the user: still working.
        const failed = engineStatus === "errored" || engineStatus === "terminated";
        return {
          content: [{ type: "text", text: `Report ${runId} status: ${engineStatus}. The numbers aren't ready yet.` }],
          structuredContent: {
            title,
            status: failed ? "failed" : "running",
            summary: `Engine status: ${engineStatus}.`,
          },
        };
      }

      const { summary } = stored;
      const reportStatus = stored.published ? "done" : stored.approved ? "approved" : "waiting_approval";
      return {
        content: [
          {
            type: "text",
            text:
              `Report ${runId} (${summary.year}) status: ${engineStatus}. ${summary.orderCount} orders. ` +
              (stored.published
                ? "Approved and published."
                : stored.approved
                  ? "Approved."
                  : "Not yet approved - call approve_report to publish it."),
          },
        ],
        structuredContent: {
          title,
          status: reportStatus,
          summary: `${summary.year}: ${summary.orderCount} orders.`,
          actions:
            reportStatus === "waiting_approval"
              ? [{ label: "Approve", tool: "approve_report", arguments: { runId } }]
              : undefined,
        },
      };
    },
  );

  registerAppTool(
    server,
    "approve_report",
    {
      description:
        "Approve a finished sales report so it gets published. The report's run must already have " +
        "computed its numbers (check with get_report_status first) and still be waiting for approval - " +
        "approving twice, or approving after the wait has timed out, has no effect. Renders as a report " +
        "card (the same Report widget as get_report_status).",
      inputSchema: {
        runId: z.string().min(1).describe("The runId returned by start_sales_report."),
      },
      _meta: { ui: { resourceUri: "ui://widgets/report.html" } },
      outputSchema: REPORT_WIDGET_SCHEMA,
    },
    async ({ runId }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;

      const belongs = await forTenant(ctx, (client) => reportRunBelongsToOrg(client, ctx.orgId, runId));
      if (!belongs) {
        return {
          content: [{ type: "text", text: `No report run with ID "${runId}" for your company.` }],
          isError: true,
        };
      }

      const instance = await env.GENERATE_SALES_REPORT.get(runId);
      await instance.sendEvent({ type: "approve-report", payload: { approvedBy: ctx.userId } });

      return {
        content: [{ type: "text", text: `Sent approval for report ${runId}.` }],
        structuredContent: {
          title: `Sales report ${runId}`,
          status: "approved",
          summary: "Approval sent - call get_report_status to confirm it published.",
        },
      };
    },
  );

  const EVENT_SCHEMA = z.object({
    eventId: z.string(),
    type: z.enum(EVENT_TYPES),
    payload: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
  });

  server.registerTool(
    "subscribe_events",
    {
      description:
        "Choose which domain events you want delivered through the Events extension's subscriptions/listen " +
        "(order.created, sales.threshold_reached), or through list_recent_events. Defaults to both types " +
        "until you call this.",
      inputSchema: {
        eventTypes: z.array(z.enum(EVENT_TYPES)).min(1).describe("The event types you want to hear about."),
      },
      outputSchema: z.object({ subscribed: z.array(z.enum(EVENT_TYPES)) }),
    },
    async ({ eventTypes }) => {
      const ctx = getTenantContext();
      await getUserStateStub(ctx).setEventSubscription(eventTypes as EventType[]);
      return {
        content: [{ type: "text", text: `Subscribed to: ${eventTypes.join(", ")}.` }],
        structuredContent: { subscribed: eventTypes },
      };
    },
  );

  registerAppTool(
    server,
    "list_recent_events",
    {
      description:
        "List your company's most recent domain events (order.created, sales.threshold_reached) - the " +
        "fallback for clients that don't support the MCP Events extension yet. Returns the same events " +
        "subscriptions/listen would, newest first, up to 50. Renders as an interactive table (the same " +
        "Table widget as list_orders and list_company_members).",
      _meta: { ui: { resourceUri: "ui://widgets/table.html" } },
      inputSchema: {
        limit: z.number().int().min(1).max(50).default(20).describe("How many recent events to return."),
      },
      outputSchema: z.object({
        columns: z.array(z.object({ key: z.string(), label: z.string() })),
        rows: z.array(z.record(z.string(), z.unknown())),
        nextCursor: z.null(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const ctx = getTenantContext();
      const events = await forTenant(ctx, (client) => listRecentEvents(client, ctx.orgId, limit));
      return {
        content: [
          {
            type: "text",
            text: events.length === 0 ? "No events yet." : `${events.length} recent event${events.length === 1 ? "" : "s"}.`,
          },
        ],
        structuredContent: {
          columns: [
            { key: "type", label: "Event" },
            { key: "createdAt", label: "When" },
            { key: "details", label: "Details" },
          ],
          rows: events.map((e) => ({
            type: e.type,
            createdAt: e.createdAt,
            details: Object.entries(e.payload)
              .map(([key, value]) => `${key}: ${value}`)
              .join(", "),
          })),
          nextCursor: null,
        },
      };
    },
  );

  // io.modelcontextprotocol/events' own poll method - a custom
  // protocol method for the same reason step 14's tasks/get is one
  // (RequestMethod has no typed slot for it, and no server-side
  // runtime exists to register it any other way). Each call returns
  // events after the caller's own cursor and advances it, so a client
  // that polls this repeatedly never sees the same event twice and
  // never has to remember a cursor itself - see NOTES.md for why this
  // is poll-only, not a held-open push stream.
  server.server.setRequestHandler(
    "subscriptions/listen",
    {
      params: z.object({}),
      result: z.object({ events: z.array(EVENT_SCHEMA) }),
    },
    async () => {
      const ctx = getTenantContext();
      const stub = getUserStateStub(ctx);
      const { types, lastSeenAt } = await stub.getEventSubscription();
      const events = await forTenant(ctx, (client) => listEventsSince(client, ctx.orgId, lastSeenAt, types));
      if (events.length > 0) {
        await stub.advanceEventCursor(events[events.length - 1]!.createdAt);
      }
      return { events };
    },
  );

  server.registerTool(
    "search_sales_policy",
    {
      description:
        "Search your company's sales policies (discounts, returns, credit terms) by meaning, not exact " +
        "words - ask in your own words, e.g. 'can I give a new customer a discount?'. Returns up to " +
        "three passages, each with the document name, line number and similarity, so you can cite " +
        "exactly where an answer came from. If nothing is close enough, returns no passages and " +
        "abstained: true - say plainly that the policies don't cover this, rather than guessing.",
      inputSchema: {
        question: z.string().min(1).describe("A question about your company's sales policy, in plain words."),
      },
      outputSchema: z.object({
        passages: z.array(
          z.object({
            document: z.string(),
            line: z.number(),
            content: z.string(),
            similarity: z.number(),
          }),
        ),
        abstained: z.boolean(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const ctx = getTenantContext();
      const embedding = await getEmbedder().embed(question);
      const { passages, abstained } = await forTenant(ctx, (client) =>
        searchSalesPolicy(client, ctx.orgId, embedding),
      );
      if (abstained) {
        return {
          content: [
            {
              type: "text",
              text: "Nothing in your company's sales policy is close enough to answer this - say plainly that the policies don't cover it, rather than guessing.",
            },
          ],
          structuredContent: { passages: [], abstained: true },
        };
      }
      return {
        content: [
          {
            type: "text",
            text: passages
              .map((p) => `${p.document}, line ${p.line} (similarity ${p.similarity.toFixed(2)}): ${p.content}`)
              .join("\n"),
          },
        ],
        structuredContent: { passages, abstained: false },
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      description:
        "Find your company's products by what they're for, not their exact name - e.g. 'something to " +
        "charge my phone' finds the USB cable. Searches product descriptions by meaning, scoped to " +
        "your company.",
      inputSchema: {
        question: z.string().min(1).describe("What the product is for, in plain words."),
      },
      outputSchema: z.object({
        products: z.array(z.object({ name: z.string(), description: z.string(), similarity: z.number() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const ctx = getTenantContext();
      const embedding = await getEmbedder().embed(question);
      const products = await forTenant(ctx, (client) => findProducts(client, ctx.orgId, embedding));
      return {
        content: [
          {
            type: "text",
            text:
              products.length === 0
                ? "No products with a description match that closely."
                : products.map((p) => `${p.name} (similarity ${p.similarity.toFixed(2)}): ${p.description}`).join("\n"),
          },
        ],
        structuredContent: { products },
      };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      description:
        `Add or replace a sales policy document for your company. One line is one rule - split the ` +
        `document into short, numbered-feeling lines before pasting it in, since each line becomes one ` +
        `citeable passage. Replaces any existing document with the same name, in one transaction. ` +
        `Admins only. Limited to ${MAX_POLICY_DOCUMENT_LINES} lines per document.`,
      inputSchema: {
        name: z.string().min(1).describe("The document's name, e.g. 'Sales Policy'. Replaces a document with this exact name."),
        content: z.string().min(1).describe("The document's text, one rule per line."),
      },
      outputSchema: z.object({ documentId: z.string(), name: z.string(), version: z.number(), passageCount: z.number() }),
    },
    async ({ name, content }) => {
      const ctx = getTenantContext();
      const rateLimited = await enforceRateLimit(ctx);
      if (rateLimited) return rateLimited;
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to add a policy document." }],
          isError: true,
        };
      }
      const lines = splitIntoPassages(content);
      try {
        const embedder = getEmbedder();
        const result = await forTenant(ctx, (client) =>
          replacePolicyDocument(client, ctx.orgId, name, lines, (line) => embedder.embed(line)),
        );
        return {
          content: [
            {
              type: "text",
              text: `Saved "${result.name}" as version ${result.version} with ${result.passageCount} passages.`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        if (error instanceof PolicyDocumentTooLargeError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  // Opens the Form widget. Returns only today's date (so the widget
  // can prefill it) - never any company data, since the widget doesn't
  // display anything until the user submits, at which point it calls
  // create_order directly (see widgets/form.tsx), which re-checks the
  // caller's company itself.
  registerAppTool(
    server,
    "new_order_form",
    {
      description:
        "Open an interactive form to create a new order for an existing customer in your company - " +
        "the user fills in the customer, date and items themselves. Use this when the user wants to " +
        "place an order and hasn't already stated every detail in the conversation; call create_order " +
        "directly instead when they have.",
      _meta: { ui: { resourceUri: "ui://widgets/form.html" } },
      outputSchema: z.object({ today: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const today = new Date().toISOString().slice(0, 10);
      return {
        content: [{ type: "text", text: "Opened a form to create a new order." }],
        structuredContent: { today },
      };
    },
  );

  registerAppTool(
    server,
    "get_my_plan",
    {
      description:
        "See your company's current plan, this month's usage against its monthly limit, and the " +
        "other plans available. Renders as a KPI card (the same widget as get_dashboard_overview). " +
        "No checkout happens here - call upgrade_plan from the chat to change plans.",
      _meta: { ui: { resourceUri: "ui://widgets/kpi-card.html" } },
      outputSchema: z.object({
        stats: z.array(z.object({ label: z.string(), value: z.string(), hint: z.string().optional() })),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const ctx = getTenantContext();
      const billing = await forTenant(ctx, (client) => readBillingInfo(client, ctx.orgId));
      const usage = await getCompanyUsageStub(ctx).getUsage();
      const limit = PLAN_LIMITS[billing.plan];
      const stats = [
        { label: "Plan", value: billing.plan },
        { label: "Usage this month", value: `${usage.count} / ${limit} calls` },
        { label: "Period", value: usage.period },
      ];
      return {
        content: [
          {
            type: "text",
            text: `Plan: ${billing.plan}. Usage this month: ${usage.count} of ${limit} calls (${usage.period}).`,
          },
        ],
        structuredContent: { stats },
      };
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      description:
        "Upgrade (or switch) your company's plan. Opens Stripe Checkout at a URL outside this chat - " +
        "card details are never entered here. The plan itself only changes once Stripe confirms the " +
        "payment through its own webhook; call get_my_plan afterward to confirm it took effect. Admins " +
        "only - a non-admin gets a clear error.",
      inputSchema: {
        plan: z.enum(PLANS.filter((p) => p !== "free") as ["pro", "team"]).describe("The plan to switch to."),
      },
    },
    async ({ plan }, mcpCtx) => {
      const ctx = getTenantContext();
      if (ctx.role !== "admin") {
        return {
          content: [{ type: "text", text: "You must be an admin of this company to change its plan." }],
          isError: true,
        };
      }
      const url = await createUpgradeCheckoutUrl(ctx.orgId, plan as "pro" | "team");
      // URL-mode elicitation (MCP: Elicitation, URL mode) - the client
      // navigates the user to Stripe's own page; this tool call itself
      // carries no requestState, since there's nothing for a retry to
      // verify: the webhook (not a client round-trip) is the only
      // thing that actually changes the plan, so this is safe to call
      // again (it just opens a fresh Checkout session) if the user
      // backs out and asks again.
      const message = `Opening Stripe Checkout to switch your company to the ${plan} plan ($${PLAN_PRICE_USD[plan as Plan]}/month).`;
      if (!clientSupportsElicitation(mcpCtx, "url")) {
        // AGENTS.md's "plain two-call fallback for clients without
        // elicitation": confirmed live - a client that can't open a URL
        // interactively still gets the real Checkout URL, as plain
        // text, to open itself. Nothing to confirm on a second call:
        // the plan only changes once Stripe's own webhook fires.
        return { content: [{ type: "text", text: `${message} Open this URL to complete checkout: ${url}` }] };
      }
      return inputRequired({
        inputRequests: {
          checkout: inputRequired.elicitUrl({ message, url }),
        },
      });
    },
  );

  registerAppResource(
    server,
    "Table",
    "ui://widgets/table.html",
    { description: "An interactive table. Reused by list_orders, list_company_members and list_recent_events." },
    async () => ({
      contents: [{ uri: "ui://widgets/table.html", mimeType: RESOURCE_MIME_TYPE, text: tableHtml }],
    }),
  );

  registerAppResource(
    server,
    "Chart",
    "ui://widgets/chart.html",
    { description: "A bar chart of your company's sales totals." },
    async () => ({
      contents: [{ uri: "ui://widgets/chart.html", mimeType: RESOURCE_MIME_TYPE, text: chartHtml }],
    }),
  );

  registerAppResource(
    server,
    "Form",
    "ui://widgets/form.html",
    { description: "An interactive form to create a new order." },
    async () => ({
      contents: [{ uri: "ui://widgets/form.html", mimeType: RESOURCE_MIME_TYPE, text: formHtml }],
    }),
  );

  registerAppResource(
    server,
    "KPI Card",
    "ui://widgets/kpi-card.html",
    { description: "A compact grid of labeled numeric stats." },
    async () => ({
      contents: [{ uri: "ui://widgets/kpi-card.html", mimeType: RESOURCE_MIME_TYPE, text: kpiCardHtml }],
    }),
  );

  registerAppResource(
    server,
    "Report",
    "ui://widgets/report.html",
    { description: "A job/report status card, with an action button when one applies." },
    async () => ({
      contents: [{ uri: "ui://widgets/report.html", mimeType: RESOURCE_MIME_TYPE, text: reportHtml }],
    }),
  );

  return server;
}

// Built once, at module scope, when the Worker starts. The handler itself
// holds no per-request state — it just calls `createServer` fresh for every
// request and serves that instance over Streamable HTTP at /mcp.
const handler = createMcpHandler(createServer);

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message } }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

// A refused tool call is a normal, successful JSON-RPC response whose
// *result* is a tool error (isError: true) - not a transport-level
// JSON-RPC error the way jsonRpcError above is for a request that
// never resolved to a real tool at all (no member, no company). The
// tool WAS found; it just isn't allowed to run yet. Echoes the
// request's own id, same as any other tools/call response must.
function planLimitResponse(requestId: unknown, gate: { plan: string; used: number; limit: number }): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      result: {
        content: [
          {
            type: "text",
            text:
              `Your company has used ${gate.used} of its ${gate.limit} monthly tool calls on the ` +
              `${gate.plan} plan. Call upgrade_plan to raise this limit, or wait for next month's reset.`,
          },
        ],
        isError: true,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

export default {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/billing/success") {
      return billingSuccessPage();
    }
    if (url.pathname === "/billing/cancel") {
      return billingCancelPage();
    }
    // Outside requireMcpAuth entirely - Stripe authenticates this
    // request with its own signature (verified inside
    // handleStripeWebhook), never an MCP access token, and isn't a
    // signed-in company at all.
    if (url.pathname === "/stripe/webhook" && request.method === "POST") {
      return handleStripeWebhook(request);
    }

    if (url.pathname === "/login") {
      return loginPage(url.search.slice(1));
    }
    if (url.pathname === "/consent") {
      return consentPage(url.searchParams);
    }

    if (url.pathname === "/mcp") {
      const protectedMcp = requireMcpAuth(
        getAuth(),
        async (req, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : undefined;
          if (!userId) {
            return jsonRpcError(403, "This token has no subject.");
          }
          // The OAuth access token carries only the standard claims (sub,
          // aud, client_id, scope, ...) - mcp()/oauth-provider doesn't let
          // a plugin add custom ones to it. So the caller's company and
          // role are both looked up here, fresh on every request, from
          // the verified userId alone - never cached, never baked into
          // the token, and never taken from a tool argument. Every user
          // has exactly one company (their personal one) in this step, so
          // this lookup is unambiguous.
          const member = await env.DB.prepare(
            "select organizationId, role from member where userId = ? limit 1",
          )
            .bind(userId)
            .first<{ organizationId: string; role: string }>();
          if (!member) {
            return jsonRpcError(403, "You are no longer a member of any company.");
          }
          // Tier comes from the shared registry, looked up by the
          // verified orgId alone - the one lookup every tier's request
          // starts with, before we know which binding the rest of this
          // request's queries should even use.
          const tier = await withSharedClient((client) => resolveTier(client, member.organizationId));
          const tenantContext: TenantContext = {
            userId,
            orgId: member.organizationId,
            role: member.role,
            tier,
          };
          return tenantStorage.run(tenantContext, async () => {
            // Logged here, once, rather than inside each of this
            // file's ~30 tool handlers - see src/logging.ts. Reads the
            // tool name (and id) from a CLONE of the request body, so
            // the real MCP handler below still gets its own unread body.
            const toolCall = await extractToolCall(req.clone());
            if (!toolCall) {
              return handler(req as Parameters<typeof handler>[0], env, ctx);
            }
            const { id: requestId, toolName } = toolCall;

            // The plan/usage gate (step 20): checked here, once, for
            // the same reason logging is - a future tool handler can't
            // forget to add this the way it could if every one of
            // this file's ~30 handlers had its own copy. A refused
            // call never reaches the real MCP handler at all, so it
            // never counts twice and never touches Neon for anything
            // but the (cached) plan lookup itself.
            const gate = await checkPlanAndUsage(tenantContext);
            if (!gate.allowed) {
              return planLimitResponse(requestId, gate);
            }

            const start = Date.now();
            try {
              const response = await handler(req as Parameters<typeof handler>[0], env, ctx);
              logToolCall({
                event: "tool_call",
                tool: toolName,
                ...toolCallContext(tenantContext),
                durationMs: Date.now() - start,
                status: response.status,
                outcome: response.ok ? "ok" : "error",
              });
              return response;
            } catch (error) {
              logToolCall({
                event: "tool_call",
                tool: toolName,
                ...toolCallContext(tenantContext),
                durationMs: Date.now() - start,
                outcome: "error",
                errorType: error instanceof Error ? error.constructor.name : "UnknownError",
              });
              throw error;
            }
          });
        },
        // requireMcpAuth's own default resource is just the base URL, not
        // `${baseURL}/mcp` - without this override it rejects every real
        // access token mcp() issues as bound to the wrong audience.
        { resource: getMcpResource() },
      );
      return protectedMcp(request);
    }

    // Everything else (sign-in, sign-up, the OAuth authorize/token/consent
    // endpoints, discovery metadata) is Better Auth's own surface.
    return getAuth().handler(request);
  },

  // One handler, two queues - Cloudflare's own way to multiplex
  // several queue bindings onto a single consumer function is to
  // branch on batch.queue, which names the queue this particular
  // batch came from (see wrangler.jsonc's queues.consumers list).
  async queue(batch) {
    if (batch.queue.endsWith("-events")) {
      for (const message of batch.messages) {
        try {
          await processEventMessage(message.body as EventMessage);
          message.ack();
        } catch (error) {
          console.error("event message failed, retrying:", error);
          message.retry();
        }
      }
      return;
    }

    // The consumer side of bulk_import_orders's producer. Each message
    // is acked or retried on its own - one bad message in a batch never
    // holds up the others - and every row inside a message is processed
    // in one transaction (forTenant), so a message that fails partway
    // through rolls back cleanly and is safe to retry whole.
    for (const message of batch.messages) {
      const { envelope, importId, rows } = message.body as ImportBatchMessage;
      try {
        await processImportBatch(envelope, importId, rows);
        message.ack();
      } catch (error) {
        // A real/transient failure (a dropped connection, Neon briefly
        // unreachable) - not a bad row, which processImportBatch
        // already catches and records as a failed row without
        // throwing. Worth retrying; max_retries and the dead-letter
        // queue (wrangler.jsonc) stop it from retrying forever.
        console.error(`import batch for ${importId} failed, retrying:`, error);
        message.retry();
      }
    }
  },
} satisfies ExportedHandler;

// Builds one order.created message (always) and one
// sales.threshold_reached candidate (only if this month's total has
// reached the company's configured threshold) and enqueues them in a
// single call - create_order's own critical path ends here, before
// either event is actually written to Neon. Whether
// sales.threshold_reached really is a *new* crossing (not already
// notified this month) is decided later, in the consumer
// (claimThresholdMonth), never here - deciding it here would race two
// concurrent orders in the same month into both believing they were
// first.
async function publishOrderEvents(ctx: TenantContext, order: CreatedOrder, orderDate: string): Promise<void> {
  const month = orderDate.slice(0, 7);
  const settings = await forTenant(ctx, (client) => readCompanySettings(client, ctx.orgId));
  const threshold = Number(settings?.salesThreshold ?? "0");

  const envelope = buildEnvelope(ctx);
  const messages: EventMessage[] = [
    {
      envelope,
      eventId: crypto.randomUUID(),
      type: "order.created",
      payload: { orderId: order.orderId, orderTotal: order.orderTotal, customerName: order.customerName },
    },
  ];

  if (threshold > 0) {
    const monthlyTotal = await forTenant(ctx, (client) => getMonthlyTotal(client, ctx.orgId, month));
    if (monthlyTotal >= threshold) {
      messages.push({
        envelope,
        eventId: crypto.randomUUID(),
        type: "sales.threshold_reached",
        payload: { month, total: monthlyTotal.toFixed(2), threshold: threshold.toFixed(2) },
        dedupeKey: month,
      });
    }
  }

  await tracing.startActiveSpan("queue.send events", (span) => {
    span.setAttribute("queue.batch_count", messages.length);
    return env.EVENTS.sendBatch(messages.map((body) => ({ body })));
  });
}

// The only place an event row is ever written to Neon. Re-resolves
// the tier from the envelope rather than trusting a cached one, the
// same principle as every other queue consumer in this course.
async function processEventMessage(message: EventMessage): Promise<void> {
  const tier = await withSharedClient((client) => resolveTier(client, message.envelope.orgId));
  const ctx: TenantContext = { orgId: message.envelope.orgId, userId: message.envelope.userId, role: "member", tier };

  await forTenant(ctx, async (client) => {
    if (message.type === "sales.threshold_reached" && message.dedupeKey) {
      const claimed = await claimThresholdMonth(client, ctx.orgId, message.dedupeKey);
      if (!claimed) return; // already notified this month - not a new crossing
    }
    await recordEvent(client, ctx.orgId, message.eventId, message.type, message.payload);
  });
}

// Re-resolves the tier and re-checks that the import really belongs to
// this company before writing anything - the queued message's
// envelope is data from an earlier request, not something this
// background call re-verifies by trusting it outright, the same
// principle as every tool's "no company ID as input" rule.
async function processImportBatch(
  envelope: { orgId: string; userId: string },
  importId: string,
  rows: ImportCsvRow[],
): Promise<void> {
  const tier = await withSharedClient((client) => resolveTier(client, envelope.orgId));
  const ctx: TenantContext = { orgId: envelope.orgId, userId: envelope.userId, role: "member", tier };

  await forTenant(ctx, async (client) => {
    const belongsToCompany = await importBelongsToOrg(client, ctx.orgId, importId);
    if (!belongsToCompany) {
      // Not transient - retrying can't make a wrong-company import
      // start belonging to this one. Log and drop, rather than
      // throwing (which would retry forever) or silently succeeding.
      console.error(`import ${importId} does not belong to org ${ctx.orgId}; dropping message`);
      return;
    }

    for (const row of rows) {
      if (await rowAlreadyProcessed(client, ctx.orgId, importId, row.rowNumber)) {
        continue; // at-least-once redelivery of a row already recorded
      }
      try {
        const order = await createOrder(client, {
          orgId: ctx.orgId,
          customerName: row.customerName,
          orderDate: row.orderDate,
          items: [{ productName: row.productName, quantity: row.quantity }],
        });
        await recordRowResult(client, ctx.orgId, importId, row.rowNumber, { status: "done", orderId: order.orderId });
      } catch (error) {
        if (error instanceof OrderValidationError) {
          await recordRowResult(client, ctx.orgId, importId, row.rowNumber, {
            status: "failed",
            error: error.message,
          });
        } else {
          throw error; // a real/transient failure - let the whole message retry
        }
      }
    }
  });
}

// Wrangler requires a Durable Object class to be exported from the
// Worker's main module (see wrangler.jsonc's durable_objects binding).
export { UserState } from "./user-state";
export { CompanyUsage } from "./company-usage";

// Wrangler requires a Workflow class to be exported from the Worker's
// main module too (see wrangler.jsonc's workflows binding).
export { GenerateSalesReportWorkflow } from "./reports";

import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { databaseUrlFor } from "./db/router";
import type { TenantContext } from "./tenant";
import { Confirmations } from "./security/confirmations";

/** Step 16: the most array elements and object members one tool call's arguments may hold. */
export const MAX_TOOL_INPUT_ELEMENTS = 500;
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerGetCompanySettings, registerUpdateCompanySettings } from "./tools/company-settings";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetCurrentUser } from "./tools/get-current-user";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerListOrders } from "./tools/list-orders";
import { registerInviteMember, registerRemoveMember } from "./tools/members";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerFindProducts } from "./tools/find-products";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerOpenOrderForm } from "./tools/open-order-form";
import { registerWidgetResources } from "./widgets";
import { registerSkills } from "./skills";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerDraftOrderTools } from "./tools/draft-order";
import { registerBulkImportOrders } from "./tools/bulk-import-orders";
import { registerGetImportStatus } from "./tools/get-import-status";
import { registerStartSalesReport } from "./tools/start-sales-report";
import { registerGetReportStatus } from "./tools/get-report-status";
import { registerApproveReport } from "./tools/approve-report";
import { registerGenerateSalesReport } from "./tools/generate-sales-report";
import { registerReportTasks } from "./tasks/report-tasks";
import { registerEvents } from "./events/protocol";
import { registerListRecentEvents } from "./tools/list-recent-events";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once per request,
 * so no tool state can leak from one request (or one user) to the next.
 * Each tool lives in its own file under src/tools/ and registers itself here.
 *
 * `tenant` is the tenant context for THIS request: company, user, role and
 * tier (see tenant/context.ts). Tools receive it from here, never from their
 * arguments.
 *
 * The business data is in Neon Postgres, reached through Hyperdrive from step
 * 6, and each tool opens its own short connection (db/client.ts). Opening one is
 * cheap now: Hyperdrive hands out an already-open connection from its pool.
 * Sign-in data stays in D1.
 */
export function createServer(tenant: TenantContext): McpServer {
  // Step 16: confirmations for destructive tools (src/security/confirmations.ts).
  // The SDK runs `verify` on every requestState that comes back, before the
  // tool runs, so a changed, expired or someone else's confirmation never reaches it.
  const confirmations = new Confirmations(tenant, env.CONFIRM_STATE_KEY);
  const server = new McpServer({ name: "learn-mcp-step-18", version: "0.18.0" }, {
    requestState: { verify: confirmations.verify },
    // Step 16 (SECURITY.md R13): a tool call's arguments may hold at most this many
    // array elements and object members in all. The largest real call
    // (create_order with 50 lines) has under 200; long text such as a CSV is one string.
    maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
  });

  // Who am I, and who else is in my company (both from D1).
  registerGetCurrentUser(server, tenant);
  registerListCompanyMembers(server, env.DB, tenant);
  // Step 7: my companies, and (admins) adding and removing people.
  registerListMyCompanies(server, env.DB, tenant);
  registerInviteMember(server, env.DB, tenant);
  registerRemoveMember(server, env.DB, tenant, confirmations);

  // The sales data (Neon), always only the tenant's company, through
  // Hyperdrive as the stockroom_app role (see wrangler.jsonc). The tenant
  // router picks the database: the shared one, or the company's own. The tools
  // below get only a connection string, so none of them knows which tier it is.
  const databaseUrl = databaseUrlFor(env, tenant);
  registerDescribeSchema(server, databaseUrl, tenant);
  registerAnswerBusinessQuestion(server, databaseUrl, tenant);
  registerCompareDesigns(server, databaseUrl, tenant);
  // Step 6: paging through orders, and summaries sized for the model's context.
  registerListOrders(server, databaseUrl, tenant);
  registerGetSalesSummary(server, databaseUrl, tenant);
  // The first tool that writes: one order and its lines, in one transaction.
  registerCreateOrder(server, databaseUrl, tenant);
  // Step 7: per-company settings, in the company's database, cached in KV.
  registerGetCompanySettings(server, env.CONFIG, databaseUrl, tenant);
  registerUpdateCompanySettings(server, env.CONFIG, databaseUrl, tenant);
  // Step 8: search by meaning (pgvector), in the same database under the same
  // row-level security: policy rules that cite or abstain, and products by need.
  registerSearchSalesPolicy(server, databaseUrl, tenant);
  registerFindProducts(server, databaseUrl, tenant);
  registerAddPolicyDocument(server, databaseUrl, tenant, confirmations);

  // Step 9: MCP Apps widgets, served as ui:// resources (src/widgets/).
  registerWidgetResources(server);
  // The order form only reads; the widget calls create_order (above) itself.
  registerOpenOrderForm(server, databaseUrl, tenant);

  // Step 10: Skills over MCP. Know-how served next to the tools it uses: the
  // shared monthly-sales-review skill (skills/) for every company, plus a
  // company-playbook skill built from this company's own playbook in Neon,
  // which its admins change with update_company_playbook.
  registerSkills(server, env.CONFIG, databaseUrl, tenant);
  registerUpdateCompanyPlaybook(server, databaseUrl, tenant);

  // Step 11: a draft order built over several messages, kept in the user's own
  // UserState Durable Object (src/state/), then saved once with submit_draft.
  registerDraftOrderTools(server, databaseUrl, tenant, confirmations);

  // Step 12: bulk order imports in the background. The tool puts the rows on
  // the order-imports queue (env.ORDER_IMPORTS) and answers at once; the
  // Worker's queue() handler (src/imports/consumer.ts) writes them.
  registerBulkImportOrders(server, env.ORDER_IMPORTS, databaseUrl, tenant, confirmations);
  // ...and how one is going: rows done, rows failed and why, finished or not.
  registerGetImportStatus(server, databaseUrl, tenant);

  // Step 13: sales reports built by a Cloudflare Workflow (src/reports/). The
  // tool records the report and starts a run (env.SALES_REPORTS) with the
  // tenant envelope as its params, and answers at once...
  registerStartSalesReport(server, env.SALES_REPORTS, databaseUrl, tenant);
  // ...and how one is going, with a short summary once it is built.
  registerGetReportStatus(server, env.SALES_REPORTS, databaseUrl, tenant);
  // ...and (admins) approving a built report, which sends the event its run waits for.
  registerApproveReport(server, env.SALES_REPORTS, databaseUrl, tenant);

  // Step 14: the same report as an MCP task (the Tasks extension), for clients
  // that support it: generate_sales_report answers with a task handle, and
  // tasks/get follows it to the finished report (src/tasks/). The three
  // step 13 tools above stay as the fallback for clients that don't.
  registerGenerateSalesReport(server, env.SALES_REPORTS, databaseUrl, tenant);
  registerReportTasks(server, env.SALES_REPORTS, databaseUrl, tenant);

  // Step 15: business events (the Events extension): order.created and
  // sales.threshold_reached, written to an outbox with the order that causes
  // them, then delivered from a queue (src/events/). Clients poll them
  // (events/poll) or get them by webhook (events/subscribe).
  registerEvents(server, databaseUrl, tenant);
  // ...and the same events as a plain tool, for clients without the extension.
  registerListRecentEvents(server, databaseUrl, tenant);

  return server;
}

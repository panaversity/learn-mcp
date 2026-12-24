import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth, authConfigured, resource } from "./auth";
import { acceptInvitationPageResponse, consentPageResponse, signInPageResponse } from "./auth-pages";
import { registerTenantTools } from "./tenant-tools";
import { resolveTenantDatabase } from "./tenant-db";
import { resolveTenantContext, toToolTenant, type ToolTenantContext } from "./tenant";
import { toAuthInfo } from "./scopes";
import { createConfirmations } from "./confirmations";
import { auditOutcome, auditToolName, recordToolAudit } from "./audit";
import { registerSalesTools } from "./sales-tools";
import { registerWidgets } from "./widgets";
import { attachSkills } from "./skills";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./import-tools";
import { registerReportTools } from "./report-tools";
import { registerTasks } from "./tasks";
import { registerEvents } from "./events-extension";
import { registerEventTools } from "./event-tools";
import { handleQueue } from "./import-consumer";
import { logToolCall, withSpan } from "./telemetry";
import { setDbSpanHook } from "./postgres";
import { registerBillingTools } from "./billing-tools";
import { handleStripeWebhook, stripeSettingsFromEnv } from "./billing";
import { installUsageGate } from "./usage-gate";
import type { ImportQueueMessage } from "./order-imports";
import type { EventQueueMessage } from "./events";
import type { SettingsKv } from "./company-settings";

// Database spans come from the shared postgres module, which also runs in Node
// scripts, so the tracing wrapper is installed here, in the Worker entry only.
setDbSpanHook((operation) => withSpan("db.transaction", { "db.system": "postgres" }, operation));

/** The JSON-RPC method of a request body, for the request span's name. */
function requestMethod(body: unknown): string {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const method = (body as { method?: unknown }).method;
    if (typeof method === "string") return method;
  }
  return "unknown";
}

/** A plain page for the browser after Stripe Checkout. Static text only. */
function billingPageResponse(title: string, message: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5;"><h1>${title}</h1><p>${message}</p></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

// Cloudflare needs the Durable Object class as a named export of the entry module.
export { UserState } from "./user-state";
export { OrgBilling } from "./org-billing";
// The Workflow class is exported by the same Worker that serves /mcp.
export { SalesReportWorkflow } from "./sales-report-workflow";

function createMcpServer(
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  authDb: D1Database,
  settingsKv: SettingsKv,
  userState: DurableObjectNamespace,
  orderImportsQueue: Queue<ImportQueueMessage>,
  salesReportWorkflow: Workflow,
  eventsQueue: Queue<EventQueueMessage>,
  deployEnv: string,
  orgBilling: DurableObjectNamespace,
  usageLimitEnabled: boolean,
  chatgptMode: boolean,
  plansInfoUrl: string
) {
  // One codec per request: HMAC key from the Worker secret, bound to this
  // company, user and method. Destructive tools mint and read state with it,
  // and the server verifies any echoed requestState before a handler runs.
  const confirmations = createConfirmations(tenant);
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "0.1.0" },
    { requestState: { verify: (state, ctx) => confirmations.verify(state, ctx) } }
  );
  installUsageGate(server, { tenant, databaseUrl, orgBilling, enabled: usageLimitEnabled, chatgptMode, plansInfoUrl });
  registerSalesTools(server, tenant, databaseUrl, authDb, settingsKv, userState, confirmations);
  registerTenantTools(server, tenant, databaseUrl, authDb, settingsKv, userState, confirmations);
  registerWidgets(server);
  attachSkills(server, tenant, databaseUrl, settingsKv);
  registerDraftTools(server, tenant, databaseUrl, userState, confirmations);
  registerImportTools(server, tenant, databaseUrl, orderImportsQueue, userState, deployEnv);
  registerReportTools(server, tenant, databaseUrl, salesReportWorkflow, userState, confirmations, usageLimitEnabled);
  registerTasks(server, tenant, databaseUrl, salesReportWorkflow, authDb);
  registerEvents(server, tenant, userState);
  registerEventTools(server, tenant, databaseUrl, eventsQueue, userState, deployEnv);
  registerBillingTools(server, tenant, databaseUrl, userState, orgBilling, confirmations, chatgptMode);
  return server;
}

export default {
  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;

    // Stripe's webhook has no signed-in user: its only trust is the signature
    // over the raw body, so it never goes through the MCP auth path.
    if (pathname === "/stripe/webhook") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
      }
      const stripe = stripeSettingsFromEnv();
      return handleStripeWebhook(request, {
        webhookSecret: stripe.webhookSecret,
        priceIds: stripe.priceIds,
        databaseUrls: [env.HYPERDRIVE?.connectionString, env.HYPERDRIVE_ENTERPRISE?.connectionString]
          .filter((url): url is string => Boolean(url))
      });
    }

    if (!authConfigured) {
      return new Response("Set BETTER_AUTH_URL and BETTER_AUTH_SECRET before using this server.", { status: 503 });
    }

    // Where Stripe Checkout sends the browser back. Both pages are static.
    if (pathname === "/billing/success") {
      return billingPageResponse("Payment received", "Your plan updates as soon as Stripe confirms the payment. You can return to your AI app.");
    }
    if (pathname === "/billing/cancel") {
      return billingPageResponse("Checkout cancelled", "Nothing was charged. You can return to your AI app.");
    }

    if (pathname === "/sign-in") return signInPageResponse(request);
    if (pathname === "/accept-invitation") return acceptInvitationPageResponse(request);
    if (pathname === "/consent") return consentPageResponse(request);

    if (pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
      }
      const protectedHandler = requireMcpAuth(auth, async (authorizedRequest, claims) => {
        const tenant = await resolveTenantContext(claims, env.AUTH_DB);
        if (!tenant) {
          return Response.json(
            { jsonrpc: "2.0", id: null, error: { code: -32003, message: "Forbidden: the access token has no current company membership." } },
            { status: 403 }
          );
        }
        const database = await resolveTenantDatabase(env, tenant);
        if (!database) {
          return Response.json(
            { jsonrpc: "2.0", error: { code: -32003, message: "No database is configured for this company." }, id: null },
            { status: 503 }
          );
        }

        const handler = createMcpHandler(
          () => createMcpServer(toToolTenant(tenant), database.connectionString, env.AUTH_DB, env.SETTINGS_KV, env.USER_STATE, env.ORDER_IMPORTS_QUEUE, env.SALES_REPORT_WORKFLOW, env.EVENTS_QUEUE, env.DEPLOY_ENV, env.ORG_BILLING, env.USAGE_LIMIT_ENABLED !== "false", env.LISTING_MODE === "chatgpt", env.PLANS_INFO_URL),
          { route: "/mcp" }
        );
        // Hand the verified claims to the SDK as AuthInfo so per-tool
        // scope challenges can read the token's granted scopes. The token was
        // already verified by requireMcpAuth; the SDK never checks it itself.
        const authInfo = toAuthInfo(authorizedRequest, claims, resource);

        // Audit only tools/call: who, which tool, how long and the outcome.
        // The body is read from a copy, and no arguments or result text is kept.
        const requestBody = await authorizedRequest.clone().json().catch(() => null);
        const method = requestMethod(requestBody);
        const auditTool = auditToolName(requestBody);
        const startedAt = Date.now();
        const response = await withSpan(
          `mcp.${method}`,
          { "mcp.method": method, ...(auditTool !== null ? { "mcp.tool": auditTool } : {}) },
          () => handler.fetch(authorizedRequest, { authInfo })
        );
        if (auditTool !== null) {
          // Never make the tool wait on the audit write; waitUntil finishes it
          // after the response and logs a safe summary if it fails.
          const durationMs = Date.now() - startedAt;
          const outcome = await auditOutcome(response);
          logToolCall({ tool: auditTool, orgId: tenant.orgId, userId: tenant.userId, durationMs, result: outcome });
          ctx.waitUntil(recordToolAudit({
            connectionString: database.connectionString,
            tenant: toToolTenant(tenant),
            tool: auditTool,
            outcome,
            durationMs
          }));
        }
        return response;
      }, { resource });
      return protectedHandler(request);
    }

    const authResponse = await auth.handler(request);
    if (authResponse.status !== 404) return authResponse;
    return new Response("Not found", { status: 404 });
  },

  // Background work: the same Worker that serves /mcp is the queue consumer.
  async queue(batch, env, ctx) {
    await withSpan(
      "queue.consume",
      { "messaging.system": "cloudflare_queues", "messaging.operation": "process", "messaging.destination.name": batch.queue },
      () => handleQueue(batch, env)
    );
  }
} satisfies ExportedHandler<Env>;

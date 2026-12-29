import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth, authConfigured, resource } from "./auth";
import { acceptInvitationPageResponse, consentPageResponse, signInPageResponse } from "./auth-pages";
import { registerTenantTools } from "./tenant-tools";
import { registerInventoryTools } from "./inventory-tools";
import { registerInventorySearchTool } from "./inventory-search-tool";
import { resolveTenantDatabase } from "./tenant-db";
import { resolveTenantContext, toToolTenant, type ToolTenantContext } from "./tenant";
import { toAuthInfo } from "./scopes";
import { createConfirmations } from "./confirmations";
import { auditOutcome, auditToolName, recordToolAudit } from "./audit";
import { registerWidgets } from "./widgets";
import { logToolCall, observeJob, withSpan } from "./telemetry";
import { setDbSpanHook } from "./postgres";
import type { SettingsKv } from "./company-settings";
import { registerDraftTools } from "./draft-tools";
import { handleInventoryImportQueue, registerImportTools, type InventoryImportMessage } from "./import-tools";
import { registerValuationTools } from "./valuation-tools";
import { registerEventTools } from "./event-tools";
import { registerBillingTools } from "./billing-tools";
import { registerDirectoryTools } from "./directory-tools";
import { directoryPage } from "./directory-pages";
import { attachSkills } from "./skills";
import { handleStripeWebhook, renderBillingResultPage, stripeSettingsFromEnv } from "./billing";
import { dispatchOutboxEvents, handleEventQueue, type EventQueueMessage } from "./event-outbox";
import { installUsageGate } from "./usage-gate";

// Database spans come from the shared postgres module, which also runs in Node
// scripts, so the tracing wrapper is installed here, in the Worker entry only.
setDbSpanHook((operation) => withSpan("db.transaction", { "db.system": "postgres" }, operation));

function requestMethod(body: unknown): string {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const method = (body as { method?: unknown }).method;
    if (typeof method === "string") return method;
  }
  return "unknown";
}

// Membership, sign-in and company-settings administration are account control
// operations. Meter product activity and paid work without charging a tenant
// for access management or charging the plan controls for checking itself.
const NON_METERED_TOOLS = new Set([
  "list_my_companies", "get_my_permissions", "get_company_settings",
  "update_company_settings", "invite_member", "remove_member",
  "get_my_plan", "get_my_usage", "upgrade_plan", "get_directory_listing"
]);

// Cloudflare needs the Durable Object class as a named export of the entry module.
export { UserState } from "./user-state";
export { OrgBilling } from "./org-billing";
export { PoWorkflow } from "./po-workflow";
export { ValuationWorkflow } from "./valuation-workflow";

function createMcpServer(
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  authDb: D1Database,
  settingsKv: SettingsKv,
  userState: DurableObjectNamespace,
  ai: Ai | undefined,
  env: Env
) {
  // One codec per request: HMAC key from the Worker secret, bound to this
  // company, user and method. Destructive tools mint and read state with it,
  // and the server verifies any echoed requestState before a handler runs.
  const confirmations = createConfirmations(tenant);
  const server = new McpServer(
    { name: "learn-mcp-step-21", version: "0.1.0" },
    { requestState: { verify: (state, ctx) => confirmations.verify(state, ctx) } }
  );
  registerTenantTools(server, tenant, databaseUrl, authDb, settingsKv, userState, confirmations);
  registerInventoryTools(server, tenant, databaseUrl, settingsKv, { userState, poWorkflow: env.PO_APPROVAL_WORKFLOW });
  registerInventorySearchTool(server, tenant, databaseUrl, ai);
  registerDraftTools(server, tenant, databaseUrl, settingsKv, userState, confirmations);
  registerImportTools(server, tenant, databaseUrl, env.IMPORTS_QUEUE, userState);
  registerValuationTools(server, tenant, databaseUrl, env.VALUATION_WORKFLOW, userState);
  registerEventTools(server, tenant, databaseUrl);
  registerBillingTools(server, tenant, databaseUrl, userState, env.ORG_BILLING, confirmations);
  registerDirectoryTools(server, tenant, new URL(resource).origin);
  attachSkills(server, tenant, databaseUrl, settingsKv);
  registerWidgets(server);
  return server;
}

export default {
  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;

    if (pathname === "/privacy" || pathname === "/terms") return directoryPage(pathname === "/privacy" ? "privacy" : "terms");

    if (pathname === "/billing/success" || pathname === "/billing/cancel") {
      return new Response(renderBillingResultPage(pathname.endsWith("success") ? "success" : "cancel"), { headers: { "content-type": "text/html; charset=utf-8" } });
    }

    if (pathname === "/stripe/webhook") {
      const settings = stripeSettingsFromEnv(env as unknown as Record<string, string | undefined>);
      return handleStripeWebhook(request, { webhookSecret: settings.webhookSecret, priceIds: settings.priceIds, databaseUrl: env.HYPERDRIVE.connectionString });
    }

    if (!authConfigured) {
      return new Response("Set BETTER_AUTH_URL and BETTER_AUTH_SECRET before using this server.", { status: 503 });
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
          () => createMcpServer(
            toToolTenant(tenant),
            database.connectionString,
            env.AUTH_DB,
            env.SETTINGS_KV,
            env.USER_STATE,
            env.AI,
            env
          ),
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
        if (method === "tools/call" && auditTool) {
          // Check every tool call. Plan and account controls remain available at zero cost,
          // including when the product allowance has been exhausted.
          const gate = await installUsageGate({ tenant: toToolTenant(tenant), databaseUrl: database.connectionString, orgBilling: env.ORG_BILLING, tool: auditTool, cost: NON_METERED_TOOLS.has(auditTool) ? 0 : 1 });
          if (!gate.allowed) {
            return Response.json({ jsonrpc: "2.0", id: (requestBody as { id?: unknown } | null)?.id ?? null, error: { code: -32029, message: `Monthly usage limit reached (${gate.used}/${gate.limit}). Upgrade the company plan or retry next billing period.` } }, { status: 429 });
          }
        }
        const startedAt = Date.now();
        const response = await withSpan(
          `mcp.${method}`,
          { "mcp.method": method, ...(auditTool !== null ? { "mcp.tool": auditTool } : {}) },
          () => handler.fetch(authorizedRequest, { authInfo })
        );
        if (auditTool !== null) {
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
          ctx.waitUntil(dispatchOutboxEvents(toToolTenant(tenant), database.connectionString, env.EVENTS_QUEUE).catch((error) => console.error("event dispatch failed", error instanceof Error ? error.name : "UnknownError")));
        }
        return response;
      }, { resource });
      return protectedHandler(request);
    }

    const authResponse = await auth.handler(request);
    if (authResponse.status !== 404) return authResponse;
    return new Response("Not found", { status: 404 });
  },
  async queue(batch, env) {
    if (batch.queue.endsWith("-imports")) {
      await observeJob("inventory_import", batch.messages.length, () => handleInventoryImportQueue(batch as MessageBatch<InventoryImportMessage>, env));
    } else if (batch.queue.endsWith("-events")) {
      await observeJob("event_delivery", batch.messages.length, () => handleEventQueue(batch as MessageBatch<EventQueueMessage>, env.USER_STATE));
    }
  }
} satisfies ExportedHandler<Env>;

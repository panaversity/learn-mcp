// Step 07: Multi-tenant MCP server. One tenant context per request { orgId, userId, role, tier } from the verified
// token; membership + role re-checked against DB every request. Tenant router: shared Hyperdrive + RLS, OR enterprise
// own Hyperdrive -> own Neon DB. No tool accepts org_id/user_id. All sales inside forTenant. Company tools added.
// No connection string in this Worker; query caching OFF; auth + RLS preserved; nothing weakened.
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, asTenantContext, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerSalesTools } from "./sales/sales.js";
import { registerCompanyTools } from "./tools/company.js";
import { registerVectorTools } from "./sales/pgvector.js";
import { getCurrentMember, isAdminRole } from "./tenant/tenant.js";
import type { AiLike } from "./sales/embed.js";
import { registerWidgets } from "./widgets.js";
import { registerSkills } from "./skills.js";
import { registerUserStateTools } from "./durable-objects.js";
import type { UserState } from "./user-state.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";
import type { HyperdriveLike } from "./sales/db.js";
import type { OrderImportMessage } from "./orders/order-import-message.js";
import { ORDER_IMPORT_MESSAGE_KIND } from "./orders/order-import-message.js";
import { registerOrderImportTools } from "./orders/order-imports.js";
import { CloudflareOrderImportQueue } from "./orders/order-import-queue.js";
import { orderImportRouterFor } from "./orders/order-import-router-postgres.js";
import { PostgresOrderImportStore } from "./orders/order-import-store-postgres.js";
import { PostgresOrderWriter } from "./orders/order-writer.js";
import { orderImportMembershipChecker } from "./orders/order-import-membership.js";
import {
  handleOrderImportDeadLetterBatch,
  handleOrderImportQueueBatch,
  ORDER_IMPORT_QUEUE_DLQ_NAME,
  ORDER_IMPORT_QUEUE_NAME,
  type QueueBatchLike,
} from "./orders/order-import-queue-handler.js";

const SERVER_INFO = { name: "stockroom-inventory-step-12", version: "0.0.0" } as const;
const ROUTE = "/mcp";

export { UserState } from "./user-state.js";

interface Step12Env extends AuthEnv, RouterEnv { HYPERDRIVE: HyperdriveLike; SETTINGS_KV: KVNamespace; AI: AiLike; DURABLE_OBJECT: DurableObjectNamespace<UserState>; ORDER_IMPORT_QUEUE: Queue<OrderImportMessage>; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step12Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step12Env): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } } });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  const connect = async () => { const f = await router.connectFor(tenant); return f(); };
  registerSalesTools(server, { connect }, caller);
  const orderImportRouter = orderImportRouterFor(router);
  registerOrderImportTools(server, {
    authDb: env.AUTH_DB,
    router: orderImportRouter,
    store: new PostgresOrderImportStore(orderImportRouter),
    queue: new CloudflareOrderImportQueue(env.ORDER_IMPORT_QUEUE),
  }, tenant);
  // Step 12: per-user Durable Object draft + exact per-user rate limit; /mcp stays stateless; identity from verified tenant.
  registerUserStateTools(server, env, tenant, connect);

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant);
  // Step 08 pgvector
  registerVectorTools(server, router, tenant, env.AI, async (c) => { const m = await getCurrentMember(env.AUTH_DB, c); return isAdminRole(m.role); });
  // Step 09 MCP Apps
  registerWidgets(server);
  // Step 10
  void registerSkills(server, router, () => tenant, env.AUTH_DB);
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const env = request ? envForRequest.get(request) : undefined;
  if (!env) throw new Error("environment is required.");
  return makeServer(context, env);
}, { route: ROUTE });
const envForRequest = new WeakMap<Request, Step12Env>();

export default {
  async queue(batch: QueueBatchLike<unknown>, env: Step12Env, _execCtx: ExecutionContext): Promise<void> {
    const queueName = batch.queue ?? "";
    if (queueName === ORDER_IMPORT_QUEUE_DLQ_NAME) {
      const router = orderImportRouterFor(createTenantRouter(env));
      await handleOrderImportDeadLetterBatch(batch, {
        membershipChecker: orderImportMembershipChecker(env.AUTH_DB),
        router,
        store: new PostgresOrderImportStore(router),
      });
      return;
    }
    const first = batch.messages[0]?.body as { kind?: unknown } | undefined;
    if (queueName === ORDER_IMPORT_QUEUE_NAME || first?.kind === ORDER_IMPORT_MESSAGE_KIND) {
      const router = orderImportRouterFor(createTenantRouter(env));
      await handleOrderImportQueueBatch(batch, {
        membershipChecker: orderImportMembershipChecker(env.AUTH_DB),
        router,
        store: new PostgresOrderImportStore(router),
        writer: new PostgresOrderWriter(),
      });
      return;
    }
    // Unknown queue/source: ack poison so a misrouted batch cannot retry forever.
    for (const message of batch.messages) message.ack();
  },

  async fetch(request: Request, env: Step12Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env, request);
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      const protectedMcp = requireMcpAuth(auth, async (mcpRequest, claims) => {
        const caller = await resolveCaller(claims as AccessTokenClaims);
        if (!caller) return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null }, { status: 403 });
        const token = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        envForRequest.set(mcpRequest, env);
        try { return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) }); }
        finally { envForRequest.delete(mcpRequest); }
      }, { resource: `${baseURL}${ROUTE}` });
      return protectedMcp(request);
    }

    const p = url.pathname;

    // Browser sign-in page (self-contained HTML). Reuses Better Auth `/api/auth/sign-in/email`; no secret rendered.
    if (p === SIGN_IN_PAGE && request.method === "GET") {
      return new Response(renderSignInPage(rawSignedOauthQuery(url)), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    // Minimal OAuth frontend pages. The signed OAuth query is passed back verbatim; /mcp is untouched.
    if (request.method === "GET" && (p === "/sign-up" || p === "/consent" || p === "/select-company")) {
      const nonce = newNonce();
      const oauthQuery = rawSignedOauthQuery(url);
      if (p === "/sign-up") return htmlResponse(renderSignUpPage({ oauthQuery, nonce }), nonce);
      if (p === "/select-company") return htmlResponse(renderSelectCompanyPage({ oauthQuery, nonce }), nonce);
      // /consent: read validated context server-side; never trust client-supplied scope descriptions.
      const clientId = url.searchParams.get("client_id") ?? "";
      const scopeParam = url.searchParams.get("scope") ?? "";
      const scopes = scopeParam.split(" ").map((s) => s.trim()).filter((s) => s.length > 0);
      const clientName = await lookupClientName(env, clientId);
      return htmlResponse(renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has("scope") }), nonce);
    }

    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/") || p === "/consent" || p === "/select-company" || p === "/sign-up") return auth.handler(request);
    return new Response("Not Found", { status: 404 });
  },
};

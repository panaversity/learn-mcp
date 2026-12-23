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
import { createConfirmationCodec } from "./security/confirm.js";
import { registerVectorTools } from "./sales/pgvector.js";
import { getCurrentMember, isAdminRole, tenantObjectName } from "./tenant/tenant.js";
import type { AiLike } from "./sales/embed.js";
import { registerWidgets } from "./widgets.js";
import { registerSkills } from "./skills.js";
import { registerUserStateTools } from "./durable-objects.js";
import type { UserState } from "./user-state.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import type { HyperdriveLike } from "./sales/db.js";
import { registerOrderImportTools } from "./orders/order-imports.js";
import { CloudflareOrderImportQueue } from "./orders/order-import-queue.js";
import { NeonOrderImportStore } from "./orders/order-import-store-neon.js";
import { NeonOrderWriter } from "./orders/order-writer-neon.js";
import { orderImportMembershipChecker } from "./orders/order-import-membership.js";
import { consumeOrderImportDeadLetter, consumeOrderImportMessage } from "./orders/order-import-consumer.js";
import { consumeEventMessage, d1MembershipChecker, parseEventQueueMessage } from "./events/consumer.js";
import { handleWorkerQueueBatch } from "./queue-handler.js";
import { registerEventsProtocol } from "./events/protocol.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";

const SERVER_INFO = { name: "stockroom-inventory-step-19", version: "0.0.0" } as const;
const ROUTE = "/mcp";

export { UserState } from "./user-state.js";
// Step 13/18: durable sales-report Workflow; class name matches wrangler `workflows[].class_name`.
export { GenerateSalesReport } from "./workflows/generate-sales-report.js";

interface Step11Env extends AuthEnv, RouterEnv { HYPERDRIVE: HyperdriveLike; SETTINGS_KV: KVNamespace; AI: AiLike; DURABLE_OBJECT: DurableObjectNamespace<UserState>; ORDER_IMPORT_QUEUE: Queue; /** Wrangler secret: >=32 bytes; seals confirmation requestState. Falls back to a domain-separated auth secret. */ CONFIRMATION_SECRET?: string; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step11Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step11Env): McpServer {
  const caller: Caller = callerFrom(authInfo);
  // Sealed confirmation requestState: HMAC secret from env, never logged; fail closed if missing/too short.
  const codec = createConfirmationCodec(env.CONFIRMATION_SECRET ?? `confirmation:${env.BETTER_AUTH_SECRET}`);
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } },
    // Verify every echoed multi-round-trip requestState (HMAC + expiry + company/user bind) before any handler runs.
    requestState: { verify: async (state, ctx) => codec.verify(state, ctx) },
  });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  const connect = async () => { const f = await router.connectFor(tenant); return f(); };
  registerSalesTools(server, { connect }, caller);
  const importStore = new NeonOrderImportStore(router);
  registerOrderImportTools(server, { authDb: env.AUTH_DB, router, store: importStore, queue: new CloudflareOrderImportQueue(env.ORDER_IMPORT_QUEUE) }, tenant);
  // Step 15: per-user Durable Object draft + exact per-user rate limit; /mcp stays stateless; identity from verified tenant.
  registerUserStateTools(server, env, tenant, connect);
  const userState = env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(tenantObjectName(tenant)));
  registerEventsProtocol(server, { authDb: env.AUTH_DB, tenant, connect, state: userState });

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant, { codec, nonceStore: env.SETTINGS_KV });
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
const envForRequest = new WeakMap<Request, Step11Env>();

export default {
  async fetch(request: Request, env: Step11Env, execCtx: ExecutionContext): Promise<Response> {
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
    // Without this, /sign-in fell through to the Better Auth API handler, which has no HTML page (404).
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
  async queue(batch: MessageBatch<unknown>, env: Step11Env): Promise<void> {
    const router = createTenantRouter(env);
    const importStore = new NeonOrderImportStore(router);
    const importContext = {
      membershipChecker: orderImportMembershipChecker(env.AUTH_DB),
      router,
      store: importStore,
      writer: new NeonOrderWriter(),
    };
    const eventContext = {
      connectFor: async (orgId: string) => router.connectFor({ orgId, userId: "event-consumer", role: "member" }),
      isStillMember: d1MembershipChecker(env.AUTH_DB),
    };
    await handleWorkerQueueBatch(batch, {
      orderImport: (body, deadLetter) => deadLetter
        ? consumeOrderImportDeadLetter(body, importContext)
        : consumeOrderImportMessage(body, importContext),
      event: async (body) => {
        const event = parseEventQueueMessage(body);
        if (event) await consumeEventMessage(event, eventContext);
      },
    });
  },
};
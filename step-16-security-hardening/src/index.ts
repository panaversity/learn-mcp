// Step 07: Multi-tenant MCP server. One tenant context per request { orgId, userId, role, tier } from the verified
// token; membership + role re-checked against DB every request. Tenant router: shared Hyperdrive + RLS, OR enterprise
// own Hyperdrive -> own Neon DB. No tool accepts org_id/user_id. All sales inside forTenant. Company tools added.
// No connection string in this Worker; query caching OFF; auth + RLS preserved; nothing weakened.
//
// Step 16 SECURITY HARDENING (see SECURITY.md):
//  - Tokens: issuer + audience(this server only) + expiry verified; NO user token is ever passed to another service;
//    clear 401 (auth gate) + 403 (scope/membership/role); per-tool scopes (src/security/scopes.ts).
//  - Confirmation: stateless input_required + form-mode elicitation for every destructive tool; sealed requestState
//    (createRequestStateCodec HMAC-SHA256, CONFIRMATION_SECRET Wrangler secret) bound to company+user+tool+args+expiry;
//    requestState.verify hook rejects tampered/expired/cross-company state; two-call fallback (src/security/confirm*).
//  - Strict Zod input validation everywhere; DB/CSV/event text is DATA (untrusted), never instructions; escaped in widgets.
//  - No secrets in code/logs/errors/results; per-user rate limits; append-only audit log (redacted).
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, asTenantContext, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerSalesTools } from "./sales/sales.js";
import { registerCompanyTools } from "./tools/company.js";
import { registerVectorTools } from "./sales/pgvector.js";
import { getCurrentMember, isAdminRole, tenantObjectName } from "./tenant/tenant.js";
import type { AiLike } from "./sales/embed.js";
import { registerWidgets } from "./widgets.js";
import { registerSkills } from "./skills.js";
import { registerUserStateTools } from "./durable-objects.js";
import type { UserState } from "./user-state.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import type { HyperdriveLike } from "./sales/db.js";
import { GRANTABLE_SCOPES } from "./security/scopes.js";
import { createConfirmationCodec } from "./security/confirm.js";
import { checkOrigin, withSecurityHeaders, localhostAllowedOrigins, DEFAULT_MAX_BODY_BYTES } from "./security/http.js";
import { checkRateLimit, DEFAULT_RATE_LIMIT } from "./security/ratelimit.js";
import { kvAuditSink, recordAudit, summarizeArgs } from "./security/audit.js";
import { applyAuditWrapper } from "./security/audit-wrap.js";
import { actorFromAuthInfo } from "./security/actor.js";
import { redactString } from "./security/redact.js";
import { registerEventsProtocol } from "./events/protocol.js";
import { registerOrderImportTools } from "./orders/order-imports.js";
import { CloudflareOrderImportQueue } from "./orders/order-import-queue.js";
import { NeonOrderImportStore } from "./orders/order-import-store-neon.js";
import { NeonOrderWriter } from "./orders/order-writer-neon.js";
import { orderImportMembershipChecker } from "./orders/order-import-membership.js";
import { consumeOrderImportDeadLetter, consumeOrderImportMessage } from "./orders/order-import-consumer.js";
import { consumeEventMessage, d1MembershipChecker, parseEventQueueMessage } from "./events/consumer.js";
import { CloudflareEventQueue } from "./events/queue.js";
import { handleWorkerQueueBatch } from "./queue-handler.js";


const SERVER_INFO = { name: "learn-mcp-step-16", version: "0.0.0" } as const;
const ROUTE = "/mcp";

export { UserState } from "./user-state.js";

interface Step11Env extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
  SETTINGS_KV: KVNamespace;
  AI: AiLike;
  DURABLE_OBJECT: DurableObjectNamespace<UserState>;
  ORDER_IMPORT_QUEUE: Queue;
  EVENT_QUEUE: Queue;
  /** Wrangler secret: >=32 bytes; seals confirmation requestState. NEVER committed. Fail closed if missing. */
  CONFIRMATION_SECRET: string;
  /** Optional comma-separated extra allowed browser origins/hostnames (Origin checks). */
  ALLOWED_ORIGINS?: string;
}

// --- env helpers (never log secret VALUES) ---------------------------------

function envString(env: Step11Env, name: string): string | undefined {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Confirmation sealing key. Fail closed if missing/too short (never a hard-coded default). */
function confirmationCodec(env: Step11Env) {
  const secret = envString(env, "CONFIRMATION_SECRET");
  if (secret === undefined) throw new Error("CONFIRMATION_SECRET is not configured.");
  return createConfirmationCodec(secret); // checks >=32 bytes; secret value never shown
}

function allowedOrigins(env: Step11Env): string[] {
  const base = [...localhostAllowedOrigins(), "workers.dev"];
  const extra = envString(env, "ALLOWED_ORIGINS");
  if (extra !== undefined) base.push(...extra.split(",").map((s) => s.trim()).filter((s) => s.length > 0));
  return base;
}

// --- server -----------------------------------------------------------------

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step11Env, request: Request): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const codec = confirmationCodec(env); // sealed confirmation requestState; HMAC secret from env, never logged

  // requestState integrity hook: every echoed multi-round-trip `requestState` is verified (HMAC + expiry +
  // company/user bind) BEFORE any handler runs; a failure is answered as invalid requestState. Handlers still
  // re-check tool + args + actor + expiry + single-use nonce (defense in depth).
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } },
    requestState: { verify: async (state, ctx) => codec.verify(state, ctx) },
  });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);
  const audit = kvAuditSink(env.SETTINGS_KV); // append-only, redacted; never blocks the request
  applyAuditWrapper(server, audit); // append-only audit EVERY tool call (wrap registerTool before registrations)

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  const connect = async () => { const f = await router.connectFor(tenant); return f(); };
  const execCtx = execCtxForRequest.get(request);
  const eventQueue = new CloudflareEventQueue(env.EVENT_QUEUE);
  registerSalesTools(server, { connect }, caller, { queue: eventQueue, schedule: (task) => { if (execCtx) execCtx.waitUntil(task); } });
  const importStore = new NeonOrderImportStore(router);
  registerOrderImportTools(server, { authDb: env.AUTH_DB, router, store: importStore, queue: new CloudflareOrderImportQueue(env.ORDER_IMPORT_QUEUE) }, tenant, { codec, audit, nonceStore: env.SETTINGS_KV });
  // Step 15: per-user Durable Object draft + exact per-user rate limit; /mcp stays stateless; identity from verified tenant.
  registerUserStateTools(server, env, tenant, connect, { codec, audit, nonceStore: env.SETTINGS_KV });
  const eventState = env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(tenantObjectName(tenant)));
  registerEventsProtocol(server, { authDb: env.AUTH_DB, tenant, connect, state: eventState });

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant, { codec, audit, nonceStore: env.SETTINGS_KV });
  // Step 08 pgvector
  registerVectorTools(server, router, tenant, env.AI, async (c) => { const m = await getCurrentMember(env.AUTH_DB, c); return isAdminRole(m.role); }, { codec, audit, nonceStore: env.SETTINGS_KV, authDb: env.AUTH_DB });
  // Step 09 MCP Apps
  registerWidgets(server);
  // Step 10
  void registerSkills(server, router, () => tenant, env.AUTH_DB, { codec, audit, nonceStore: env.SETTINGS_KV });
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const env = request ? envForRequest.get(request) : undefined;
  if (!env || !request) throw new Error("environment is required.");
  return makeServer(context, env, request);
}, { route: ROUTE });
const envForRequest = new WeakMap<Request, Step11Env>();
const execCtxForRequest = new WeakMap<Request, ExecutionContext>();

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step11Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

// --- per-user rate limiting + append-only audit on /mcp ---------------------

export default {
  async queue(batch: MessageBatch<unknown>, env: Step11Env): Promise<void> {
    const router = createTenantRouter(env);
    const importStore = new NeonOrderImportStore(router);
    const importContext = { membershipChecker: orderImportMembershipChecker(env.AUTH_DB), router, store: importStore, writer: new NeonOrderWriter(), audit: kvAuditSink(env.SETTINGS_KV) };
    const eventContext = {
      connectFor: async (orgId: string) => router.connectFor({ orgId, userId: "system:events-consumer", role: "member" }),
      isStillMember: d1MembershipChecker(env.AUTH_DB),
    };
    await handleWorkerQueueBatch(batch, {
      orderImport: (body, deadLetter) => deadLetter ? consumeOrderImportDeadLetter(body, importContext) : consumeOrderImportMessage(body, importContext),
      event: async (body) => { const event = parseEventQueueMessage(body); if (event) await consumeEventMessage(event, eventContext); },
    });
  },
  async fetch(request: Request, env: Step11Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env, request);
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      // Origin allowlist + Host validation (DNS-rebinding / cross-site defense). Missing Origin (non-browser) passes.
      const origin = checkOrigin(request.headers.get("Origin"), allowedOrigins(env));
      if (!origin.ok) return withSecurityHeaders(Response.json({ error: "invalid_origin", message: origin.message }, { status: 403 }));

      // Body size cap before parsing (413-equivalent; we return 413).
      if (request.method === "POST") {
        const declared = request.headers.get("content-length");
        if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > DEFAULT_MAX_BODY_BYTES) {
          return withSecurityHeaders(Response.json({ error: "payload_too_large" }, { status: 413 }));
        }
      }

      // Resource server: verify issuer + audience(this server only) + expiry + signature. 401 if not.
      // Audience = `${baseURL}${ROUTE}` (RFC 8707). Issuer = baseURL. Expired/invalid -> 401.
      const protectedMcp = requireMcpAuth(
        auth,
        async (mcpRequest, claims) => {
          const caller = await resolveCaller(claims as AccessTokenClaims);
          // re-check membership against D1 NOW; removed member / no longer member -> clear 403.
          if (!caller) return withSecurityHeaders(Response.json({ jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null }, { status: 403 }));

          // Per-user rate limit (keyed by company+user from VERIFIED token, never a raw token). Best-effort; fail open on limiter error, closed on security checks.
          if (mcpRequest.method === "POST") {
            try {
              const key = `user:${caller.orgId}:${caller.userId}`;
              const rl = await checkRateLimit(env.SETTINGS_KV, key, DEFAULT_RATE_LIMIT);
              if (!rl.allowed) {
                await auditRateLimited(env, caller, rl.retryAfterSeconds);
                return withSecurityHeaders(Response.json({ error: "rate_limited", retryAfterSeconds: rl.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }));
              }
            } catch { /* limiter store failure must not take down the server */ }
          }

          // NO TOKEN PASSTHROUGH: we verify the caller's token and NEVER forward it. The inbound `Authorization`
          // header is not re-sent to any other service; upstream (Neon) uses THIS server's own credentials.
          const inboundToken = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
          // The token is kept in-memory on authInfo only for identity resolution; it is never logged or returned.
          const authInfo = toAuthInfo(inboundToken, claims as AccessTokenClaims, caller);
          envForRequest.set(mcpRequest, env);
          execCtxForRequest.set(mcpRequest, execCtx);
          try { return withSecurityHeaders(await mcp.fetch(mcpRequest, { authInfo })); }
          finally { envForRequest.delete(mcpRequest); execCtxForRequest.delete(mcpRequest); }
        },
        {
          resource: `${baseURL}${ROUTE}`, // audience: THIS server only
          // No `issuer`: requireMcpAuth defaults to Better Auth's own issuer, which is
          // baseURL + /api/auth (the same issuer the tokens carry and the discovery
          // metadata advertises). Passing the bare origin here rejects every token.
          // No `requiredScopes` here; per-tool scopes are enforced per call (scopeChallenge + DB role re-check).
        },
      );
      try { return await protectedMcp(request); }
      catch (err) {
        // Never leak secrets/stacks; clear 401 for auth problems, generic 403 otherwise. redact any string.
        const msg = redactString(err instanceof Error ? err.message : "error");
        if (/401|unauthor|token|expired/i.test(msg)) return withSecurityHeaders(Response.json({ error: "unauthorized" }, { status: 401 }));
        return withSecurityHeaders(Response.json({ error: "forbidden" }, { status: 403 }));
      }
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

    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/") || p === "/sign-in" || p === "/consent" || p === "/select-company" || p === "/sign-up") return auth.handler(request);
    return withSecurityHeaders(new Response("Not Found", { status: 404 }));
  },
};

async function auditRateLimited(env: Step11Env, caller: Caller, retryAfterSeconds: number): Promise<void> {
  try {
    const actor = actorFromAuthInfo({ token: "", clientId: "unknown", scopes: [], extra: { caller } });
    await recordAudit(kvAuditSink(env.SETTINGS_KV), {
      orgId: actor.orgId, userId: actor.userId, authenticated: true, actorKind: "user", clientId: actor.clientId,
      tool: "mcp", argsSummary: summarizeArgs({}), result: "denied", reason: `RATE_LIMITED retryAfter=${retryAfterSeconds}`,
    });
  } catch { /* audit never breaks request */ }
}

// Re-export grantable scopes so deployments can advertise them; NOT a secret.
export { GRANTABLE_SCOPES };

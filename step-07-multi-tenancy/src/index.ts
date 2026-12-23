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
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import type { HyperdriveLike } from "./sales/db.js";
import { handleAcceptInvitation, ACCEPT_INVITATION_PAGE } from "./auth/invitations.js";
import { renderAcceptInvitationPage } from "./auth/invitation-page.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step07Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

const SERVER_INFO = { name: "stockroom-inventory-step-07", version: "0.0.0" } as const;
const ROUTE = "/mcp";

interface Step07Env extends AuthEnv, RouterEnv { HYPERDRIVE: HyperdriveLike; SETTINGS_KV: KVNamespace; }

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step07Env): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } } });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  registerSalesTools(server, { connect: async () => { const f = await router.connectFor(tenant); return f(); } }, caller);

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant);
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const env = request ? envForRequest.get(request) : undefined;
  if (!env) throw new Error("environment is required.");
  return makeServer(context, env);
}, { route: ROUTE });
const envForRequest = new WeakMap<Request, Step07Env>();

/** Read `invitationId` from a JSON or form POST body. Only this field is used; nothing else is trusted. */
async function readInvitationId(request: Request): Promise<string> {
  const ct = request.headers.get("content-type") ?? "";
  try {
    if (ct.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      const v = body["invitationId"] ?? body["invitation_id"] ?? body["id"];
      return typeof v === "string" ? v : "";
    }
    const form = await request.formData();
    const v = form.get("invitationId") ?? form.get("invitation_id") ?? form.get("id");
    return typeof v === "string" ? v : "";
  } catch { return ""; }
}

export default {
  async fetch(request: Request, env: Step07Env, execCtx: ExecutionContext): Promise<Response> {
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

    // Step 07 browser sign-in page (self-contained HTML). Reuses Better Auth `/api/auth/sign-in/email`. Does not
    // weaken auth; unverified users are blocked from protected company functionality. No secret rendered.
    if (p === SIGN_IN_PAGE && request.method === "GET") {
      return new Response(renderSignInPage(rawSignedOauthQuery(url)), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    // Step 07 browser invitation acceptance. A SIGNED-IN page; NOT the connector OAuth token. The only caller input
    // is which invitation id to accept; all checks (session, pending, not expired, email match, verified email) are
    // re-done by Better Auth on the real auth DB. No org/user id can be injected; no secret is rendered. No email.
    if (p === ACCEPT_INVITATION_PAGE) {
      if (request.method === "GET") {
        const id = url.searchParams.get("id") ?? url.searchParams.get("invitationId");
        return new Response(renderAcceptInvitationPage(id), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      }
      if (request.method === "POST") {
        const invitationId = await readInvitationId(request);
        const outcome = await handleAcceptInvitation(auth, { invitationId, headers: request.headers });
        const body = outcome.ok
          ? { ok: true, organizationId: outcome.organizationId, memberId: outcome.memberId }
          : { ok: false, code: outcome.code, message: outcome.message };
        return Response.json(body, { status: outcome.ok ? 200 : outcome.status, headers: { "cache-control": "no-store" } });
      }
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, POST" } });
    }

    // Ported minimal OAuth frontend pages (step 05); /mcp untouched. Signed OAuth query passed back verbatim.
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


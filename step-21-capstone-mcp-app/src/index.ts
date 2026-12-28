import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, asTenantContext, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { registerInventoryTools } from "./inventory-tools.js";
import { registerWidgets } from "./widgets.js";
import { registerReferenceData } from "./reference-data.js";
import { registerSkills } from "./skills.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import { connectHyperdrive, type HyperdriveLike } from "./sales/db.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";

const SERVER_INFO = { name: "stockroom-inventory-step-21", version: "0.0.0" } as const;
const ROUTE = "/mcp";

interface Step21Env extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
}

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step21Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step21Env): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, {
    capabilities: {
      tools: { listChanged: false },
      resources: { listChanged: false, subscribe: false },
      prompts: { listChanged: false },
    },
  });
  const tenant = asTenantContext(caller);
  const router = createTenantRouter(env);
  const connect = async () => {
    const factory = await router.connectFor(tenant);
    return factory();
  };

  // This capstone exposes only the inventory core. Step 20 billing and the earlier sales,
  // skills, queue, event and per-user-state modules remain outside this product runtime
  // until a client requirement justifies selecting them as extras.
  registerInventoryTools(server, { orgId: caller.orgId, connect }, caller);
  registerWidgets(server);
  // Extras: reference data + starter prompts (resources/prompts) and the weekly-reorder-review skill
  // with a per-company playbook. Both are tenant-scoped and need no extra bindings.
  registerReferenceData(server, { orgId: caller.orgId, connect }, caller);
  void registerSkills(server, router, () => tenant, env.AUTH_DB);
  return server;
}

// Created once at module scope; each request gets a fresh MCP server and caller context.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const env = request ? envForRequest.get(request) : undefined;
  if (!env) throw new Error("environment is required.");
  return makeServer(context, env);
}, { route: ROUTE });

const envForRequest = new WeakMap<Request, Step21Env>();

export default {
  async fetch(request: Request, env: Step21Env, _execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env, request);
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      const startedAt = Date.now();
      const traceId = crypto.randomUUID();
      const protectedMcp = requireMcpAuth(auth, async (mcpRequest, claims) => {
        const caller = await resolveCaller(claims as AccessTokenClaims);
        if (!caller) {
          return Response.json(
            { jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null },
            { status: 403 },
          );
        }
        const token = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        envForRequest.set(mcpRequest, env);
        try {
          return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) });
        } finally {
          envForRequest.delete(mcpRequest);
        }
      }, { resource: `${baseURL}${ROUTE}` });
      const response = await protectedMcp(request);
      console.log(JSON.stringify({
        event: "mcp_http_request",
        trace_id: traceId,
        method: request.method,
        status: response.status,
        duration_ms: Date.now() - startedAt,
      }));
      return response;
    }

    const path = url.pathname;

    // Browser sign-in page (self-contained HTML). Reuses Better Auth `/api/auth/sign-in/email`; no secret rendered.
    // Without this, /sign-in fell through to the Better Auth API handler, which has no HTML page (404).
    if (path === SIGN_IN_PAGE && request.method === "GET") {
      return new Response(renderSignInPage(rawSignedOauthQuery(url)), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }

    // Minimal OAuth frontend pages. The signed OAuth query is passed back verbatim; /mcp is untouched.
    if (request.method === "GET" && (path === "/sign-up" || path === "/consent" || path === "/select-company")) {
      const nonce = newNonce();
      const oauthQuery = rawSignedOauthQuery(url);
      if (path === "/sign-up") return htmlResponse(renderSignUpPage({ oauthQuery, nonce }), nonce);
      if (path === "/select-company") return htmlResponse(renderSelectCompanyPage({ oauthQuery, nonce }), nonce);
      // /consent: read validated context server-side; never trust client-supplied scope descriptions.
      const clientId = url.searchParams.get("client_id") ?? "";
      const scopeParam = url.searchParams.get("scope") ?? "";
      const scopes = scopeParam.split(" ").map((s) => s.trim()).filter((s) => s.length > 0);
      const clientName = await lookupClientName(env, clientId);
      return htmlResponse(renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has("scope") }), nonce);
    }

    if (path.startsWith("/api/auth/") || path.startsWith("/.well-known/") || path === "/jwks" || path === "/userinfo" || path.startsWith("/oauth2/") || path.startsWith("/device/") || path === "/consent" || path === "/select-company" || path === "/sign-up") {
      return auth.handler(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};

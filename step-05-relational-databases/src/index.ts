// Step 05: Step 04 auth + tenant isolation PRESERVED; KV-notes tools/resources REPLACED by sales.
// registerSalesTools wired into actual MCP server. org_id comes from VERIFIED caller; no org/user tool inputs.
// DATABASE_URL is server-side only; never a tool input; never logged. No remote in this build.
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerSalesTools, type Queryable } from "./sales/sales.js";
import { withCompanyDb } from "./sales/db.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignInPage } from "./auth/pages.js";

const SERVER_INFO = { name: "stockroom-inventory-step-05", version: "0.0.0" } as const;
const ROUTE = "/mcp";

function makeServer(authInfo: Parameters<typeof callerFrom>[0], authDb: D1Database, databaseUrl: string): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } } });

  // Step 04 KV notes replaced by Step 05 sales. `list_company_members` retained (admin + tenant re-check).
  registerListCompanyMembers(server, authDb, caller);

  // Read-only pg Queryable backed by withCompanyDb + DATABASE_URL; org_id scoping inside fixed SQL.
  // `query` opens a short read-only transaction per call; no writes; no caller-supplied org.
  const db: Queryable = {
    query: async (text: string, params?: unknown[]) =>
      withCompanyDb(databaseUrl, async (d) => d.query(text, params)),
  };
  registerSalesTools(server, db, caller);
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const authDb = request ? authDbForRequest.get(request) : undefined;
  const databaseUrl = request ? databaseUrlForRequest.get(request) : undefined;
  if (!authDb) throw new Error("Auth database is required.");
  if (!databaseUrl) throw new Error("DATABASE_URL is required (value not shown).");
  return makeServer(context, authDb, databaseUrl);
}, { route: ROUTE });
const authDbForRequest = new WeakMap<Request, D1Database>();
const databaseUrlForRequest = new WeakMap<Request, string>();

interface Step05Env extends AuthEnv { DATABASE_URL: string; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied name/scope/redirect).
async function lookupClientName(env: Step05Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

export default {
  async fetch(request: Request, env: Step05Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Lazy: build Better Auth ONLY for /mcp + auth.handler branches (not frontend pages / 404 / unrelated routes).
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      const auth = createAuth(env, request);
      const protectedMcp = requireMcpAuth(auth, async (mcpRequest, claims) => {
        const caller = await resolveCaller(claims as AccessTokenClaims);
        if (!caller) return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null }, { status: 403 });
        const token = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        authDbForRequest.set(mcpRequest, env.AUTH_DB);
        databaseUrlForRequest.set(mcpRequest, env.DATABASE_URL);
        try { return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) }); }
        finally { authDbForRequest.delete(mcpRequest); databaseUrlForRequest.delete(mcpRequest); }
      }, { resource: `${baseURL}${ROUTE}` });
      return protectedMcp(request);
    }

    const p = url.pathname;

    // Minimal OAuth frontend: serve HTML ONLY for these three GET routes.
    // API/page requests are never mixed: /api/auth/* + /oauth2/* still go to Better Auth.
    if (request.method === "GET" && (p === "/sign-in" || p === "/select-company" || p === "/consent")) {
      const nonce = newNonce();
      const oauthQuery = rawSignedOauthQuery(url); // verbatim signed query; provider verifies server-side
      if (p === "/sign-in") return htmlResponse(renderSignInPage({ oauthQuery, nonce }), nonce);
      if (p === "/select-company") return htmlResponse(renderSelectCompanyPage({ oauthQuery, nonce }), nonce);
      // /consent: read validated context server-side; never trust client scope descriptions / redirect URLs.
      const clientId = url.searchParams.get("client_id") ?? "";
      const scopeParam = url.searchParams.get("scope") ?? "";
      const scopes = scopeParam.split(" ").map((s) => s.trim()).filter((s) => s.length > 0);
      const clientName = await lookupClientName(env, clientId);
      return htmlResponse(renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has("scope") }), nonce);
    }

    // Keep Better Auth API routes intact. Frontend page paths are NOT forwarded to auth.handler.
    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/")) return createAuth(env, request).handler(request);
    return new Response("Not Found", { status: 404 });
  },
};

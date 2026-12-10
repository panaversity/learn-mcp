// Step 06: Production data tools - Hyperdrive, paginated lists, transactional writes, row-level security.
// Step 05 read-only tools + list_orders, get_sales_summary, create_order, all inside forTenant(...).
// org_id comes from the VERIFIED caller token; no org/user tool inputs. No tool ever takes a company id.
// Database reached ONLY through Cloudflare Hyperdrive (env.HYPERDRIVE); no connection string in this Worker;
// the connection string is server-side only and never a tool input or logged. Hyperdrive query caching is OFF.
import "zod/v4";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "./auth/caller.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignInPage, renderSignUpPage } from "./auth/pages.js";
import { registerListCompanyMembers } from "./tools/list-company-members.js";
import { registerSalesTools } from "./sales/sales.js";
import { connectHyperdrive, type HyperdriveLike } from "./sales/db.js";

const SERVER_INFO = { name: "stockroom-inventory-step-06", version: "0.0.0" } as const;
const ROUTE = "/mcp";

function makeServer(authInfo: Parameters<typeof callerFrom>[0], authDb: D1Database, hyperdrive: HyperdriveLike): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } } });

  // Step 04 KV notes replaced by Step 05/06 sales. `list_company_members` retained (admin + tenant re-check on D1).
  registerListCompanyMembers(server, authDb, caller);

  // Sales tools: ONE fresh Hyperdrive-backed pg client per tool call, wrapped by forTenant(...); org_id from verified token.
  registerSalesTools(server, { connect: () => connectHyperdrive(hyperdrive) }, caller);
  return server;
}

// Created ONCE at module scope; factory returns fresh McpServer per request.
export const mcp = createMcpHandler((context) => {
  const request = context.requestInfo;
  const authDb = request ? authDbForRequest.get(request) : undefined;
  const hyperdrive = request ? hyperdriveForRequest.get(request) : undefined;
  if (!authDb) throw new Error("Auth database is required.");
  if (!hyperdrive) throw new Error("Hyperdrive binding (HYPERDRIVE) is required.");
  return makeServer(context, authDb, hyperdrive);
}, { route: ROUTE });
const authDbForRequest = new WeakMap<Request, D1Database>();
const hyperdriveForRequest = new WeakMap<Request, HyperdriveLike>();

interface Step06Env extends AuthEnv { HYPERDRIVE: HyperdriveLike; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied name/scope/redirect).
async function lookupClientName(env: Step06Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

export default {
  async fetch(request: Request, env: Step06Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env, request);
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
      const protectedMcp = requireMcpAuth(auth, async (mcpRequest, claims) => {
        const caller = await resolveCaller(claims as AccessTokenClaims);
        if (!caller) return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: "You are no longer a member. Reconnect and choose another company." }, id: null }, { status: 403 });
        const token = mcpRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        authDbForRequest.set(mcpRequest, env.AUTH_DB);
        hyperdriveForRequest.set(mcpRequest, env.HYPERDRIVE);
        try { return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) }); }
        finally { authDbForRequest.delete(mcpRequest); hyperdriveForRequest.delete(mcpRequest); }
      }, { resource: `${baseURL}${ROUTE}` });
      return protectedMcp(request);
    }

    const p = url.pathname;

    // Minimal OAuth frontend: serve HTML ONLY for these GET routes.
    // API/page requests are never mixed: /api/auth/* + /oauth2/* still go to Better Auth.
    if (request.method === "GET" && (p === "/sign-in" || p === "/sign-up" || p === "/select-company" || p === "/consent")) {
      const nonce = newNonce();
      const oauthQuery = rawSignedOauthQuery(url); // verbatim signed query; provider verifies server-side
      if (p === "/sign-in") return htmlResponse(renderSignInPage({ oauthQuery, nonce }), nonce);
      if (p === "/sign-up") return htmlResponse(renderSignUpPage({ oauthQuery, nonce }), nonce);
      if (p === "/select-company") return htmlResponse(renderSelectCompanyPage({ oauthQuery, nonce }), nonce);
      // /consent: read validated context server-side; never trust client scope descriptions / redirect URLs.
      const clientId = url.searchParams.get("client_id") ?? "";
      const scopeParam = url.searchParams.get("scope") ?? "";
      const scopes = scopeParam.split(" ").map((s) => s.trim()).filter((s) => s.length > 0);
      const clientName = await lookupClientName(env, clientId);
      return htmlResponse(renderConsentPage({ oauthQuery, nonce, clientId, clientName, scopes, hasScopeParam: url.searchParams.has("scope") }), nonce);
    }

    // Keep Better Auth API routes intact. Frontend page paths are NOT forwarded to auth.handler.
    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/")) return auth.handler(request);
    return new Response("Not Found", { status: 404 });
  },
};

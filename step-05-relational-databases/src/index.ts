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

export default {
  async fetch(request: Request, env: Step05Env, execCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env, request);
    const baseURL = getBaseURL(env, request);

    if (url.pathname === ROUTE) {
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
    if (p.startsWith("/api/auth/") || p.startsWith("/.well-known/") || p === "/jwks" || p === "/userinfo" || p.startsWith("/oauth2/") || p.startsWith("/device/") || p === "/sign-in" || p === "/consent" || p === "/select-company") return auth.handler(request);
    return new Response("Not Found", { status: 404 });
  },
};

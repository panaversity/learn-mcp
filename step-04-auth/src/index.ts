import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { AUTH_BASE_PATH, AUTH_ISSUER, MCP_RESOURCE, getAuth } from "./auth/auth";
import { callerFromAuthInfo, loadCaller } from "./auth/caller";
import { renderAuthPage } from "./auth/pages";
import { createServer } from "./server";

// Created once, when the Worker starts. We pass a factory (not a server
// instance), so the handler builds a fresh McpServer for every request, for
// the caller verified on that request. Nothing about a request is ever stored
// at module level.
const handler = createMcpHandler(
  (ctx) =>
    createServer(callerFromAuthInfo(ctx.authInfo), {
      // handler.notify publishes notifications/resources/list_changed to every
      // client with an open subscriptions/listen stream on this handler, in this
      // copy of the Worker. It is called long after `handler` is assigned, so
      // referring to it inside this function is safe.
      onNotesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

// OAuth discovery documents. Our issuer is <origin>/api/auth, and clients look
// for its metadata both at the root and with the issuer's path appended
// (RFC 8414), so we answer at both places.
const AUTH_SERVER_METADATA_PATHS = new Set([
  "/.well-known/oauth-authorization-server",
  `/.well-known/oauth-authorization-server${AUTH_BASE_PATH}`,
]);
const OPENID_METADATA_PATHS = new Set([
  "/.well-known/openid-configuration",
  `/.well-known/openid-configuration${AUTH_BASE_PATH}`,
]);

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Where to sign in. The MCP plugin answers /.well-known/oauth-protected-resource
    // (and /.well-known/oauth-protected-resource/mcp) itself.
    if (AUTH_SERVER_METADATA_PATHS.has(pathname)) return oauthProviderAuthServerMetadata(getAuth())(request);
    if (OPENID_METADATA_PATHS.has(pathname)) return oauthProviderOpenIdConfigMetadata(getAuth())(request);

    // Better Auth: sign-in, OAuth (authorize, token, register), companies, keys.
    if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/oauth-protected-resource")) {
      if (pathname === `${AUTH_BASE_PATH}/oauth2/register` && request.method === "POST") {
        // So we can see in the logs which apps use Dynamic Client Registration.
        console.log(JSON.stringify({ event: "oauth_client_registration", via: "dcr" }));
      }
      return getAuth().handler(request);
    }

    // The sign-in, company picker and consent pages.
    if (request.method === "GET") {
      const authPage = renderAuthPage(pathname);
      if (authPage) return authPage;
    }

    if (pathname === "/mcp") {
      // A browser's CORS preflight carries no token by design; the MCP handler answers it.
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return protectedMcp(request, env);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/**
 * Every /mcp request needs a valid access token. requireMcpAuth checks its
 * signature (against our own keys), issuer, expiry and audience (it must have
 * been issued for exactly our /mcp URL). Without a valid token it answers
 * 401 with a WWW-Authenticate header pointing at our protected-resource
 * metadata, which is how Claude and ChatGPT discover where to sign in.
 */
function protectedMcp(request: Request, env: Env): Promise<Response> {
  return requireMcpAuth(getAuth(), (req, claims) => serveMcpFor(req, claims, env), {
    resource: MCP_RESOURCE,
    issuer: AUTH_ISSUER,
  })(request);
}

/** The verified claims requireMcpAuth hands us (sub, azp, scope, exp, and our org_id). */
type TokenClaims = Parameters<Parameters<typeof requireMcpAuth>[1]>[1];

/** Runs for a request whose token is already verified. */
async function serveMcpFor(request: Request, claims: TokenClaims, env: Env): Promise<Response> {
  const userId = claims.sub;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
  if (!userId || !orgId) {
    return forbidden("This connection has no company. Disconnect and connect again, then choose a company.");
  }

  // The role is read from the database on every request, never from the token,
  // so a removal or demotion takes effect on the very next call.
  const caller = await loadCaller(env.DB, userId, orgId);
  if (!caller) {
    return forbidden("You are no longer a member of the company this connection is for. Ask its admin to add you again, or reconnect and choose another company.");
  }

  const authInfo: AuthInfo = {
    token: bearerToken(request),
    clientId: typeof claims.azp === "string" ? claims.azp : "",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: claims.exp,
    resource: new URL(MCP_RESOURCE),
    extra: { caller },
  };
  // handler.fetch runs the same Host, Origin and CORS checks as handler(), and
  // hands authInfo to the server factory above.
  return handler.fetch(request, { authInfo });
}

/** 403: the token is fine, but this user may not use this company. A JSON-RPC error body, as MCP clients expect. */
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, { status: 403 });
}

function bearerToken(request: Request): string {
  return request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
}

import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { AUTH_BASE_PATH, AUTH_ISSUER, MCP_RESOURCE, TOKEN_WITHHELD, getAuth } from "./auth/auth";
import { CONNECT_SCOPES, SCOPE } from "./auth/scopes";
import { resolveTenant, tenantFromAuthInfo } from "./tenant";
import { renderAuthPage } from "./auth/pages";
import { placementOf, TenantDatabaseUnavailable } from "./db/router";
import { createServer } from "./server";
import { handleImportBatch } from "./imports/consumer";
import { handleEventBatch, sweepUnpublishedEvents } from "./events/consumer";
import { EVENTS_QUEUE } from "./events/publish";
import { audit } from "./security/audit";
import { userStateFor } from "./state";
import { REQUEST_LIMIT } from "./state/user-state";

// Step 11: the Durable Object class must be exported from the Worker's main
// module, so Cloudflare can find it by the class_name in wrangler.jsonc.
export { UserState } from "./state";
// Step 13: the same for the Workflow class (class_name in wrangler.jsonc's "workflows").
export { SalesReportWorkflow } from "./reports";
// Step 15: each company's webhook subscriptions (src/events/company-events.ts).
export { CompanyEvents } from "./events/company-events";

// Created once, when the Worker starts. We pass a factory (not a server
// instance), so the handler builds a fresh McpServer for every request, for
// the tenant context resolved on that request. Nothing about a request is
// ever stored at module level.
const handler = createMcpHandler((ctx) => createServer(tenantFromAuthInfo(ctx.authInfo)), { route: "/mcp" });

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

  // Step 12: the queue consumer. Cloudflare calls this with batches from the
  // queues this Worker consumes (wrangler.jsonc): the order imports, and their
  // dead-letter queue. It runs in the background, with no /mcp request and no
  // token: who the work is for comes from each message's tenant envelope, and
  // the consumer re-checks that user's membership and role before writing.
  async queue(batch, env) {
    // Step 15: the same handler also consumes the events queue. batch.queue
    // says which queue a batch came from.
    if (batch.queue === EVENTS_QUEUE) return handleEventBatch(batch, env);
    await handleImportBatch(batch, env);
  },

  // Step 15: the outbox sweep, every 5 minutes (wrangler.jsonc "triggers").
  // It queues any event whose queue send failed after its order committed.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(sweepUnpublishedEvents(env));
  },
} satisfies ExportedHandler<Env>;

/**
 * Every /mcp request needs a valid access token. requireMcpAuth checks:
 *   - its signature, against this server's own keys (JWKS in D1),
 *   - its issuer (`iss`): exactly AUTH_ISSUER, this Worker's /api/auth,
 *   - its audience (`aud`): exactly MCP_RESOURCE, this Worker's /mcp. Every
 *     step shares one sign-in database and so one set of signing keys, so a
 *     token Better Auth issued for learn-mcp-step-15 is correctly signed, and
 *     it is the audience and issuer checks that refuse it here,
 *   - its expiry (`exp`), and that it names the app it was issued to (`azp`).
 * Any failure is 401 with a WWW-Authenticate header pointing at our
 * protected-resource metadata, which is how Claude and ChatGPT discover where
 * to sign in again. A valid token for someone who may not use the company
 * is 403 (serveMcpFor). test/security/tokens.test.ts proves each case.
 */
async function protectedMcp(request: Request, env: Env): Promise<Response> {
  const response = await requireMcpAuth(getAuth(), (req, claims) => serveMcpFor(req, claims, env), {
    resource: MCP_RESOURCE,
    issuer: AUTH_ISSUER,
    // Step 16: every call needs at least stockroom:read. A token without it
    // (for example one asked for before step 16 added scopes) gets 403
    // insufficient_scope naming what to ask for, not a confusing tool error.
    requiredScopes: [SCOPE.read],
    // What the 401 tells an app to ask for when it connects (src/auth/scopes.ts).
    challengeScopes: CONNECT_SCOPES,
  })(request);
  // Step 16 (SECURITY.md R9): a refused token is in the audit log too, with
  // no user (we don't know who it is) and never the token itself.
  if (response.status === 401) audit({ tenant: null, tool: auditName(request), outcome: "unauthenticated" });
  return response;
}

/** What a request is, for the audit log: the tool's name for a tool call, otherwise the method. From headers, cut short. */
function auditName(request: Request): string {
  const method = request.headers.get("mcp-method") ?? request.method;
  const name = request.headers.get("mcp-name");
  return method === "tools/call" && name ? name : method;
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

  // The tenant context, resolved once for this request. Membership and role are
  // read from the database on every request, never from the token, so a
  // removal or demotion takes effect on the very next call.
  // It also asks the tenant router where this company's data lives.
  const requestId = crypto.randomUUID();
  let tenant;
  try {
    tenant = await resolveTenant(env.DB, { userId, orgId }, requestId, (id) => placementOf(env, id));
  } catch (error) {
    // The catalog couldn't be read (the shared database is down) or names a
    // database this deployment can't reach. Fail closed, never fall back to
    // the shared database, and log who and why without any data.
    const reason = error instanceof TenantDatabaseUnavailable ? "database_binding_missing" : "catalog_unavailable";
    console.error(JSON.stringify({ event: "tenant_unavailable", org_id: orgId, user_id: userId, request_id: requestId, reason }));
    return unavailable(
      error instanceof TenantDatabaseUnavailable
        ? "Your company's database isn't set up on this server yet. Tell the server's operator; this isn't something you can fix."
        : "The sales database is unavailable right now. Try again in a minute.",
    );
  }
  if (!tenant) {
    audit({ tenant: { orgId, userId, requestId }, tool: auditName(request), outcome: "forbidden" });
    return forbidden("You are no longer a member of the company this connection is for. Ask its admin to add you again, or reconnect and choose another company.");
  }

  // One line per request saying which company, user and database it used
  // (never any data), so `npx wrangler tail` shows where each company's queries go.
  console.log(JSON.stringify({ event: "tenant_resolved", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, role: tenant.role, tier: tenant.tier, database: tenant.databaseBinding }));

  const authInfo: AuthInfo = {
    // Step 16: no token passthrough. The user's token was issued for this
    // server only (its audience), so it must never be sent on to another
    // service. No tool needs it: who is calling is in `tenant` below. So the
    // raw token never reaches the tools at all, and a later bug that forwards
    // authInfo.token somewhere can only leak this placeholder.
    token: TOKEN_WITHHELD,
    clientId: typeof claims.azp === "string" ? claims.azp : "",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: claims.exp,
    resource: new URL(MCP_RESOURCE),
    extra: { tenant },
  };
  // Step 16 (SECURITY.md R8): every request counts against the user's own
  // limit (REQUEST_LIMIT per minute, in their UserState Durable Object), not
  // only writes: reads, events/poll and tasks/get cost Neon and Workers AI
  // time too. If the object can't be reached, the request is refused (fail
  // closed), as the write limit does.
  let slot;
  try {
    slot = await userStateFor(tenant).takeRequestSlot();
  } catch {
    console.error(JSON.stringify({ event: "rate_limit_unavailable", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId }));
    return unavailable("The server couldn't check your request limit just now. Try again in a few seconds.");
  }
  if (!slot.ok) {
    audit({ tenant, tool: auditName(request), outcome: "rate_limited" });
    return tooManyRequests(slot.retryAfterSeconds);
  }

  // handler.fetch runs the same Host, Origin and CORS checks as handler(), and
  // hands authInfo to the server factory above.
  const response = await handler.fetch(request, { authInfo });
  // A tool refused before it ran (its scope, requireScopes): in the audit log
  // here, because the tool's own wrapper never ran.
  if (response.status === 403) audit({ tenant, tool: auditName(request), outcome: "forbidden" });
  return response;
}

/** 429: this user made too many requests in the last minute. Says when to try again. */
function tooManyRequests(retryAfterSeconds: number): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: `Rate limit reached: each user may make at most ${REQUEST_LIMIT} requests per minute. Try again in ${retryAfterSeconds} seconds; don't retry before then.`,
      },
    },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  );
}

/** 403: the token is fine, but this user may not use this company. A JSON-RPC error body, as MCP clients expect. */
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, { status: 403 });
}

/** 503: we know who you are, but your company's database can't be reached. Retryable. */
function unavailable(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }, { status: 503, headers: { "Retry-After": "30" } });
}

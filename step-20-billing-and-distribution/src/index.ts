// Step 07: Multi-tenant MCP server. One tenant context per request { orgId, userId, role, tier } from the verified
// token; membership + role re-checked against DB every request. Tenant router: shared Hyperdrive + RLS, OR enterprise
// own Hyperdrive -> own Neon DB. No tool accepts org_id/user_id. All sales inside forTenant. Company tools added.
// No connection string in this Worker; query caching OFF; auth + RLS preserved; nothing weakened.
//
// Step 20 (Billing & Distribution):
//   - PLAN CHECK ON EVERY TOOL CALL (src/billing/gate.ts): per-company plan + per-plan monthly limit (Neon),
//     usage metered per company in a Durable Object named `org:<orgId>`; recoverable message + upgrade link.
//   - `get_my_plan` + `upgrade_plan` (+ `ui://my-plan` widget); upgrade = Stripe Checkout server-side, owner/admin;
//     plan changes ONLY on a verified Stripe webhook; sealed requestState; costly-action confirmation;
//     ChatGPT-listing mode (`LISTING_MODE=chatgpt`) keeps limits but drops upgrade link + upgrade_plan.
//   - Stripe test-mode webhook `/webhooks/stripe`: signature verified; narrow org lookup; tenant set before
//     plan change; event id processed once; out-of-order ignored. Secrets = Wrangler secrets; nothing committed.
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, getBaseURL, type AuthEnv } from "./auth/auth.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";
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
import { registerEventsProtocol } from "./events/protocol.js";
import type { UserState } from "./user-state.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import { connectHyperdrive, type HyperdriveLike } from "./sales/db.js";
// Step 20 billing
import { UsageMeter } from "./billing/usage-meter.js";
import { withPlanCheck } from "./billing/gate.js";
import { registerBillingTools } from "./billing/tools.js";
import { listingMode } from "./billing/listing.js";
import { createBillingRequestStateCodec, type RequestStateCodecForBilling } from "./billing/request-state.js";
import { applyStripeEvent, parseStripeEvent, verifyStripeSignature, NeonBillingStore } from "./billing/stripe-webhook.js";

const SERVER_INFO = { name: "stockroom-inventory-step-20", version: "0.0.0" } as const;
const ROUTE = "/mcp";
const STRIPE_WEBHOOK_ROUTE = "/webhooks/stripe";

export { UserState } from "./user-state.js";
export { UsageMeter };

interface Step11Env extends AuthEnv, RouterEnv {
  HYPERDRIVE: HyperdriveLike;
  SETTINGS_KV: KVNamespace;
  AI: AiLike;
  DURABLE_OBJECT: DurableObjectNamespace<UserState>;
  // Step 20
  USAGE_METER: DurableObjectNamespace<UsageMeter>;
  STRIPE_SECRET_KEY?: string;      // Wrangler secret; never committed
  STRIPE_WEBHOOK_SECRET?: string;  // Wrangler secret; never committed
  REQUEST_STATE_SECRET?: string;   // Wrangler secret (>=32 bytes); sealed requestState
  CONFIRMATION_SECRET?: string;    // Wrangler secret (>=32 bytes); seals destructive-tool confirmation
  LISTING_MODE?: string;           // "chatgpt" => keep limits, drop upgrade link + upgrade_plan
}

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
  // Sealed confirmation requestState: dedicated secret, else the billing one, else a domain-separated
  // derivation of the auth secret. Never logged; createConfirmationCodec fails closed if too short.
  const codec = createConfirmationCodec(env.CONFIRMATION_SECRET ?? env.REQUEST_STATE_SECRET ?? `confirmation:${env.BETTER_AUTH_SECRET}`);
  const server = new McpServer(SERVER_INFO, {
    capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } },
    // Verify every echoed multi-round-trip requestState (HMAC + expiry + company/user bind) before any handler runs.
    requestState: { verify: async (state, ctx) => codec.verify(state, ctx) },
  });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);
  const baseURL = getBaseURL(env);
  const mode = listingMode(env);

  // Step 20: sealed requestState codec (step-16 helper). Wrangler secret REQUEST_STATE_SECRET.
  const requestStateCodec: RequestStateCodecForBilling | undefined = env.REQUEST_STATE_SECRET
    ? createBillingRequestStateCodec(env.REQUEST_STATE_SECRET)
    : undefined;

  // Step 20: PLAN CHECK ON EVERY TOOL CALL. Patch registerTool BEFORE registering anything; org from token only.
  withPlanCheck(server, {
    tenant, router, usageMeter: env.USAGE_METER, listingMode: mode, baseUrl: baseURL, requestStateCodec,
  });

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  const connect = async () => { const f = await router.connectFor(tenant); return f(); };
  registerSalesTools(server, { connect }, caller);
  // Step 15: per-user Durable Object draft + exact per-user rate limit; /mcp stays stateless; identity from verified tenant.
  registerUserStateTools(server, env, tenant, connect);
  const eventState = env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(tenantObjectName(tenant)));
  registerEventsProtocol(server, { authDb: env.AUTH_DB, tenant, connect, state: eventState });

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant, { codec, nonceStore: env.SETTINGS_KV });
  // Step 08 pgvector
  registerVectorTools(server, router, tenant, env.AI, async (c) => { const m = await getCurrentMember(env.AUTH_DB, c); return isAdminRole(m.role); });
  // Step 09 MCP Apps
  registerWidgets(server);
  // Step 10
  void registerSkills(server, router, () => tenant, env.AUTH_DB);

  // Step 20: get_my_plan + upgrade_plan (billing-management tools; usage-exempt; re-check auth/admin server-side).
  registerBillingTools(server, {
    tenant, router, usageMeter: env.USAGE_METER, authDb: env.AUTH_DB, listingMode: mode, baseUrl: baseURL,
    stripeSecretKey: env.STRIPE_SECRET_KEY, requestStateCodec,
  });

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

    // Step 20: Stripe webhook. NO MCP auth (Stripe has no token); AUTH = signature verification on RAW body.
    if (url.pathname === STRIPE_WEBHOOK_ROUTE) {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      return handleStripeWebhook(request, env);
    }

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

/** Stripe webhook handler. Raw body -> verify signature -> apply event ONCE. Never trusts org from the event. */
async function handleStripeWebhook(request: Request, env: Step11Env): Promise<Response> {
  const rawBody = await request.text(); // RAW body for signature; not re-serialized
  const signature = request.headers.get("stripe-signature");
  const secret = env.STRIPE_WEBHOOK_SECRET ?? "";
  if (!secret) return new Response("Webhook secret not configured.", { status: 500 }); // fail closed; no secrets in body
  const ok = await verifyStripeSignature(rawBody, signature, secret);
  if (!ok) return new Response("Invalid signature.", { status: 400 }); // nothing is applied; no oracle details

  let raw: unknown;
  try { raw = JSON.parse(rawBody); } catch { return new Response("Invalid JSON.", { status: 400 }); }
  const event = parseStripeEvent(raw);
  if (!event) return new Response("Invalid event.", { status: 400 });

  const router = createTenantRouter(env);
  const store = new NeonBillingStore(router, () => connectHyperdrive(env.HYPERDRIVE));
  try {
    await applyStripeEvent(store, event); // idempotent; tenant set inside; no plan change without verified webhook
    return new Response("ok", { status: 200 }); // ack even for unknown org/type so Stripe stops retrying
  } catch {
    return new Response("Could not process event.", { status: 500 }); // transient -> Stripe retries; safe
  }
}

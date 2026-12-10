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
import { registerVectorTools } from "./sales/pgvector.js";
import { getCurrentMember, isAdminRole, tenantObjectName } from "./tenant/tenant.js";
import type { AiLike } from "./sales/embed.js";
import { registerWidgets } from "./widgets.js";
import { registerSkills } from "./skills.js";
import { registerUserStateTools } from "./durable-objects.js";
import { registerEventTools } from "./events/tools.js";
import { registerEventsProtocol } from "./events/protocol.js";
import type { UserState } from "./user-state.js";
import { createTenantRouter, type RouterEnv } from "./tenant/router.js";
import type { HyperdriveLike } from "./sales/db.js";
import { renderSignInPage, SIGN_IN_PAGE } from "./auth/sign-in-page.js";
import { htmlResponse, newNonce, rawSignedOauthQuery, renderConsentPage, renderSelectCompanyPage, renderSignUpPage } from "./auth/oauth-pages.js";
// Step 15: Cloudflare Queues. EVENT_QUEUE producer + `queue()` consumer; reuse tenant router + run-time membership.
import { CloudflareEventQueue, type EventQueue } from "./events/queue.js";
import { d1MembershipChecker, type EventConsumerContext } from "./events/consumer.js";
import { handleEventDeadLetterBatch, handleEventQueueBatch, type QueueBatchLike } from "./events/queue-handler.js";
import { EVENT_QUEUE_DLQ_NAME } from "./events/queue-handler.js";
import { drainScheduledOutbox, listOrganizations } from "./events/scheduled-drain.js";
import type { EventQueueMessage } from "./events/events.js";
import { resolveTenantRouting } from "./auth/caller.js";
// Step 12 contract, wired here so the self-contained Step-15 copy keeps bulk import working.
import { registerOrderImportTools } from "./orders/order-imports.js";
import { orderImportRouterFor } from "./orders/order-import-router.js";
import { PostgresOrderImportStore } from "./orders/order-import-store-postgres.js";
import { PostgresOrderWriter } from "./orders/order-writer.js";
import { CloudflareOrderImportQueue } from "./orders/order-import-queue.js";
import { orderImportMembershipChecker } from "./orders/order-import-membership.js";
import {
  handleOrderImportDeadLetterBatch,
  handleOrderImportQueueBatch,
  ORDER_IMPORT_QUEUE_DLQ_NAME,
  ORDER_IMPORT_QUEUE_NAME,
} from "./orders/order-import-queue-handler.js";
import type { OrderImportMessage } from "./orders/order-import-message.js";
import { ORDER_IMPORT_MESSAGE_KIND } from "./orders/order-import-message.js";

const SERVER_INFO = { name: "stockroom-inventory-step-15", version: "0.0.0" } as const;
const ROUTE = "/mcp";

export { UserState } from "./user-state.js";

interface Step11Env extends AuthEnv, RouterEnv { HYPERDRIVE: HyperdriveLike; SETTINGS_KV: KVNamespace; AI: AiLike; DURABLE_OBJECT: DurableObjectNamespace<UserState>; EVENT_QUEUE?: Queue<EventQueueMessage>; ORDER_IMPORT_QUEUE?: Queue<OrderImportMessage>; }

// Read-only lookup of a registered OAuth client's display name from D1 (never trusts client-supplied names).
async function lookupClientName(env: Step11Env, clientId: string): Promise<string | null> {
  if (!clientId) return null;
  try {
    const row = await env.AUTH_DB.prepare(`SELECT name FROM oauthClient WHERE clientId = ?`).bind(clientId).first<{ name: string | null }>();
    return row?.name ?? null;
  } catch { return null; }
}

// Step 15: after-COMMIT drain target. `schedule` = execCtx.waitUntil so drain never blocks the tool; queue = EVENT_QUEUE.
function eventPublishFor(env: Step11Env, execCtx?: ExecutionContext): { queue?: EventQueue; schedule?: (task: Promise<unknown>) => void } {
  const queue = env.EVENT_QUEUE ? new CloudflareEventQueue(env.EVENT_QUEUE) : undefined;
  const schedule = execCtx ? (task: Promise<unknown>) => execCtx.waitUntil(task) : undefined;
  return { queue, schedule };
}

function makeServer(authInfo: Parameters<typeof callerFrom>[0], env: Step11Env, execCtx?: ExecutionContext): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } } });

  const router = createTenantRouter(env);
  const tenant = asTenantContext(caller);

  // retained admin list (re-checks membership+admin on D1)
  registerListCompanyMembers(server, env.AUTH_DB, { ...caller });

  // sales tools: routed per tenant (shared vs enterprise); ONE client per call; forTenant; org from verified token.
  const connect = async () => { const f = await router.connectFor(tenant); return f(); };
  // Step 15: publish committed outbox rows to EVENT_QUEUE after COMMIT, off critical path; no-op if EVENT_QUEUE unbound.
  registerSalesTools(server, { connect }, caller, eventPublishFor(env, execCtx));
  // Step 15 MCP Events protocol: advertise and register poll + webhook lifecycle handlers for this authenticated tenant.
  const stateName = tenantObjectName(tenant);
  const userState = env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(stateName));
  registerEventsProtocol(server, { authDb: env.AUTH_DB, tenant, connect, state: userState });
  // Step 15: `list_recent_events` fallback for clients without the MCP Events extension; tenant from verified token.
  registerEventTools(server, { connect, orgId: tenant.orgId });
  // Step 12 bulk import (self-contained copy): register only when the ORDER_IMPORT_QUEUE producer is bound, so the
  // tool is never advertised without a real queue. Store/writer/router are the concrete Postgres implementations.
  if (env.ORDER_IMPORT_QUEUE) {
    const orderImportRouter = orderImportRouterFor(router);
    registerOrderImportTools(server, {
      authDb: env.AUTH_DB,
      router: orderImportRouter,
      store: new PostgresOrderImportStore(orderImportRouter),
      queue: new CloudflareOrderImportQueue(env.ORDER_IMPORT_QUEUE),
    }, tenant);
  }
  // Step 15: per-user Durable Object draft + exact per-user rate limit; /mcp stays stateless; identity from verified tenant.
  registerUserStateTools(server, env, tenant, connect);

  // Step 07 company tools (tenant-scoped; admin re-checked; KV cache tenant-scoped; reconnect to switch company)
  registerCompanyTools(server, env.AUTH_DB, env.SETTINGS_KV, router, tenant);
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
  const execCtx = request ? ctxForRequest.get(request) : undefined;
  return makeServer(context, env, execCtx);
}, { route: ROUTE });
const envForRequest = new WeakMap<Request, Step11Env>();
const ctxForRequest = new WeakMap<Request, ExecutionContext>();

// Step 15: shared per-org connect for events consumer + scheduled drain. org from message/list, NOT tool input;
// tenant routing re-resolved; service identity; RLS per org. Membership re-checked inside consumeEventMessage.
function eventConsumerCtx(env: Step11Env): EventConsumerContext {
  const router = createTenantRouter(env);
  return {
    connectFor: async (orgId: string) => {
      const routing = await resolveTenantRouting(env.HYPERDRIVE, orgId);
      return router.connectFor({ orgId, userId: "system:events-consumer", role: "member", tier: routing.tier, databaseBindingName: routing.databaseBindingName });
    },
    isStillMember: d1MembershipChecker(env.AUTH_DB),
  };
}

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
        ctxForRequest.set(mcpRequest, execCtx);
        try { return await mcp.fetch(mcpRequest, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) }); }
        finally { envForRequest.delete(mcpRequest); ctxForRequest.delete(mcpRequest); }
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

  // Step 15 + Step 12: Cloudflare Queues consumer, routed by source queue. Tenant re-checked inside every handler;
  // no payload trusted; no row data logged. EVENT_QUEUE and its DLQ -> events; ORDER_IMPORT_QUEUE and its DLQ ->
  // bulk import. Unknown queue names fall through to the event consumer (poison is acked, never retried forever).
  async queue(batch: QueueBatchLike<unknown>, env: Step11Env, _execCtx: ExecutionContext): Promise<void> {
    const queueName = (batch as { queue?: string }).queue ?? "";
    const first = batch.messages[0]?.body as { kind?: unknown } | null | undefined;
    // Prefer the source queue name; fall back to the message kind if a runtime omits it, so import messages are
    // never misrouted into the event consumer (which would ack them as poison and drop the batch).
    const orderImport = queueName === ORDER_IMPORT_QUEUE_NAME || queueName === ORDER_IMPORT_QUEUE_DLQ_NAME || first?.kind === ORDER_IMPORT_MESSAGE_KIND;
    if (queueName === EVENT_QUEUE_DLQ_NAME) { await handleEventDeadLetterBatch(batch, eventConsumerCtx(env)); return; }
    if (orderImport) {
      const router = orderImportRouterFor(createTenantRouter(env));
      const ctx = { membershipChecker: orderImportMembershipChecker(env.AUTH_DB), router, store: new PostgresOrderImportStore(router), writer: new PostgresOrderWriter() };
      if (queueName === ORDER_IMPORT_QUEUE_DLQ_NAME) {
        await handleOrderImportDeadLetterBatch(batch, { membershipChecker: ctx.membershipChecker, router: ctx.router, store: ctx.store });
      } else {
        await handleOrderImportQueueBatch(batch, ctx);
      }
      return;
    }
    await handleEventQueueBatch(batch, eventConsumerCtx(env));
  },

  // Step 15: Cloudflare Cron Trigger (`scheduled`, needs a `triggers.crons` entry) -> scheduled outbox re-drain safety net.
  async scheduled(_event: ScheduledEvent, env: Step11Env, execCtx: ExecutionContext): Promise<void> {
    const eventQueue = env.EVENT_QUEUE;
    if (!eventQueue) return; // no EVENT_QUEUE binding -> nothing to drain to; events stay in events_outbox (not lost)
    const queue = new CloudflareEventQueue(eventQueue);
    const router = createTenantRouter(env);
    execCtx.waitUntil((async () => {
      const orgIds = await listOrganizations(env.AUTH_DB);
      await drainScheduledOutbox({
        orgIds, queue,
        connectForOrg: async (orgId) => {
          const routing = await resolveTenantRouting(env.HYPERDRIVE, orgId);
          return router.connectFor({ orgId, userId: "system:events-drain", role: "member", tier: routing.tier, databaseBindingName: routing.databaseBindingName });
        },
      });
    })());
  },
};

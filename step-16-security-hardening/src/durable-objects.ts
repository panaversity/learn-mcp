// Step 15 tools. Identity comes ONLY from verified TenantContext; no org/user input. Membership re-checked.
// Step 16: per-tool scopes; membership re-checked before each consequential action; per-user rate limit; append-only audit;
// clear_draft + submit_draft are DESTRUCTIVE -> sealed confirmation (input_required + form-mode elicitation; two-call fallback).
import { z } from "zod";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { forTenant, type ConnectionFactory } from "./sales/db.js";
import { createOrder, CreateOrderOutput, type CreateOrderParams } from "./sales/sales.js";
import { getCurrentMember, tenantObjectName, type TenantContext } from "./tenant/tenant.js";
import type { UserState, DraftOrder } from "./user-state.js";
import { scopeChallengeFor } from "./security/scopes.js";
import { requireConfirmation, ConfirmationInputFields, type ConfirmationDeps } from "./security/confirm-tool.js";
import { actorFromContext } from "./security/actor.js";
import { recordAudit, summarizeArgs } from "./security/audit.js";

export interface UserStateEnv { DURABLE_OBJECT: DurableObjectNamespace<UserState>; AUTH_DB: D1Database; }

const DraftItemOut = z.object({ productId: z.string(), quantity: z.number().int() }).strict();
const DraftOut = z.object({ customerId: z.string().nullable(), items: z.array(DraftItemOut), updatedAt: z.number().int() }).strict();
const AddToDraftInput = z.object({ customer_id: z.string().min(1).max(200).nullable().optional(), product_id: z.string().min(1).max(200), quantity: z.number().int().positive().max(1000) }).strict();
const NoInput = z.object({}).strict();
const ClearDraftInput = z.object({ ...ConfirmationInputFields }).strict();
const SubmitDraftInput = z.object({ ...ConfirmationInputFields }).strict();
const RateMeta = z.object({ rateLimited: z.boolean(), retryAfterMs: z.number().int() }).strict();

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function userState(env: UserStateEnv, tenant: TenantContext): DurableObjectStub<UserState> {
  const name = tenantObjectName(tenant); // org:<orgId>:user:<userId>; verified, sanitized; never tool input.
  return env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(name));
}

function text(value: unknown): string { return JSON.stringify(value); }

function rateLimited(retryAfterMs: number) {
  const message = `Rate limit exceeded: at most 20 write-tool calls per user per minute. Retry after ${retryAfterMs}ms.`;
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function registerUserStateTools(server: McpServer, env: UserStateEnv, tenant: TenantContext, connect: ConnectionFactory, sec: ConfirmationDeps): void {
  const state = () => userState(env, tenant);

  async function recheckMember(): Promise<void> { await getCurrentMember(env.AUTH_DB, tenant); }

  async function checkRateLimit(): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> {
    const r = await state().consumeRateLimit(Date.now());
    if (!r.allowed) return { ok: false, retryAfterMs: r.retryAfterMs };
    return { ok: true };
  }

  async function audit(callCtx: ServerContext, tool: string, result: "ok" | "error" | "denied" | "input_required", args: unknown, reason?: string): Promise<void> {
    try {
      const actor = actorFromContext(callCtx);
      await recordAudit(sec.audit ?? { write: async () => {} }, {
        orgId: actor.orgId, userId: actor.userId, authenticated: actor.authenticated, actorKind: "user", clientId: actor.clientId,
        tool, argsSummary: summarizeArgs(args), result, ...(reason !== undefined ? { reason } : {}),
      });
    } catch { /* audit never breaks request */ }
  }

  server.registerTool("add_to_draft", {
    title: "Add to draft order",
    description: "Add one product to the signed-in user's draft order. No company/user IDs are accepted. Write tool: per-user rate limit checked first; membership re-checked. Untrusted data stored as data.",
    inputSchema: AddToDraftInput,
    outputSchema: z.object({ draft: DraftOut, rateLimited: z.boolean() }).strict(),
    annotations: { ...WRITE },
    scopeChallenge: scopeChallengeFor("add_to_draft"),
  }, async (input) => {
    await recheckMember(); // authority at run time
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    const draft = await state().addToDraft({ customerId: input.customer_id ?? null, productId: input.product_id, quantity: input.quantity });
    const structuredContent = { draft: toDraft(draft), rateLimited: false };
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("view_draft", {
    title: "View draft order",
    description: "View the signed-in user's own draft order. Read-only; no company/user IDs are accepted. Untrusted data.",
    inputSchema: NoInput,
    outputSchema: z.object({ draft: DraftOut.nullable() }).strict(),
    annotations: { ...READ },
    scopeChallenge: scopeChallengeFor("view_draft"),
  }, async () => {
    await recheckMember();
    const draft = await state().getDraft();
    const structuredContent = { draft: draft ? toDraft(draft) : null };
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("clear_draft", {
    title: "Clear draft order",
    description:
      "Clear the signed-in user's draft order. No company/user IDs are accepted. DESTRUCTIVE: requires sealed confirmation (input_required + form-mode elicitation; two-call fallback). Per-user rate limit + membership re-check.",
    inputSchema: ClearDraftInput,
    outputSchema: z.object({ cleared: z.boolean(), rateLimited: z.boolean() }).strict(),
    annotations: { ...WRITE, destructiveHint: true },
    scopeChallenge: scopeChallengeFor("clear_draft"),
  }, async (input, callCtx: ServerContext) => {
    await recheckMember(); // authority at run time
    const gate = await requireConfirmation({
      server, ctx: callCtx, codec: sec.codec, actor: actorFromContext(callCtx), tool: "clear_draft",
      bindingArgs: {}, requiredPhrase: "clear draft",
      message: "Discard your current draft order? This cannot be undone. Type exactly: clear draft",
      fallbackState: input.confirmation, fallbackPhrase: input.confirm, nonceStore: sec.nonceStore ?? null,
    });
    if (!gate.proceed) return gate.result;
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    await recheckMember(); // re-check again right before the consequential action
    await state().clearDraft();
    const structuredContent = { cleared: true, rateLimited: false };
    await audit(callCtx, "clear_draft", "ok", {});
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("submit_draft", {
    title: "Submit draft order",
    description:
      "Validate and submit the signed-in user's draft order through existing create_order in one Neon transaction; clear draft only after order is saved. No company/user IDs are accepted. IRREVERSIBLE (creates an order + events; clears draft): requires sealed confirmation bound to the exact draft; membership re-checked; per-user rate limit.",
    inputSchema: SubmitDraftInput,
    outputSchema: CreateOrderOutput,
    annotations: { ...WRITE, destructiveHint: true },
    scopeChallenge: scopeChallengeFor("submit_draft"),
  }, async (input, callCtx: ServerContext) => {
    await recheckMember(); // authority at run time
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    const draft = await state().getDraft();
    if (!draft || draft.items.length === 0) return { content: [{ type: "text" as const, text: "Draft is empty." }], isError: true };
    if (!draft.customerId) return { content: [{ type: "text" as const, text: "Draft requires customer_id before submit_draft." }], isError: true };

    const bindingArgs = { customerId: draft.customerId, items: [...draft.items].sort((a, b) => a.productId.localeCompare(b.productId)) };
    // IRREVERSIBLE order creation + draft clearing: sealed confirmation bound to THIS exact draft. Nothing happens before this passes.
    const gate = await requireConfirmation({
      server, ctx: callCtx, codec: sec.codec, actor: actorFromContext(callCtx), tool: "submit_draft",
      bindingArgs, requiredPhrase: "submit draft",
      message: `Submit draft order for customer ${draft.customerId} with ${draft.items.length} line(s)? This creates an order that cannot be undone and clears your draft. Type exactly: submit draft`,
      fallbackState: input.confirmation, fallbackPhrase: input.confirm, nonceStore: sec.nonceStore ?? null,
    });
    if (!gate.proceed) return gate.result;

    // Re-check membership + re-read draft right before the consequential action; refuse if draft changed since confirmation.
    await recheckMember();
    const fresh = await state().getDraft();
    if (!fresh || fresh.items.length === 0 || !fresh.customerId) return { content: [{ type: "text" as const, text: "Draft changed since confirmation; nothing was submitted." }], isError: true };
    const freshBinding = { customerId: fresh.customerId, items: [...fresh.items].sort((a, b) => a.productId.localeCompare(b.productId)) };
    if (JSON.stringify(freshBinding) !== JSON.stringify(bindingArgs)) return { content: [{ type: "text" as const, text: "Draft changed since confirmation; nothing was submitted." }], isError: true };

    const orgId = tenant.orgId;
    const orderInput: CreateOrderParams = { customerId: fresh.customerId, items: fresh.items.map((i) => ({ productId: i.productId, quantity: i.quantity })) };
    const order = await forTenant({ orgId, connect }, async (db) => createOrder(db, orgId, orderInput));
    await state().clearDraft(); // clear only after Neon order saved.
    await audit(callCtx, "submit_draft", "ok", { customerId: fresh.customerId, lines: fresh.items.length });
    return { content: [{ type: "text" as const, text: text(order) }], structuredContent: order };
  });
}

function toDraft(d: DraftOrder): { customerId: string | null; items: Array<{ productId: string; quantity: number }>; updatedAt: number } {
  return { customerId: d.customerId, items: d.items.map((i) => ({ productId: i.productId, quantity: i.quantity })), updatedAt: d.updatedAt };
}

// exported for tests: rate-limit constants visible; no secrets.
export { RATE_MAX_WRITES, RATE_WINDOW_MS } from "./user-state.js";
export const RATE_META = RateMeta;

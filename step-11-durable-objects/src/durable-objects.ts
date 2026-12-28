// Step 11 tools. Identity comes ONLY from verified TenantContext; no org/user input. Membership re-checked.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { forTenant, type ConnectionFactory } from "./sales/db.js";
import { createOrder, CreateOrderOutput, type CreateOrderParams } from "./sales/sales.js";
import { getCurrentMember, tenantObjectName, type TenantContext } from "./tenant/tenant.js";
import type { UserState, DraftOrder } from "./user-state.js";
import { RATE_MAX_WRITES } from "./rate-limit.js";

export interface UserStateEnv { DURABLE_OBJECT: DurableObjectNamespace<UserState>; AUTH_DB: D1Database; }

const DraftItemOut = z.object({ productId: z.string(), quantity: z.number().int() }).strict();
const DraftOut = z.object({ customerId: z.string().nullable(), items: z.array(DraftItemOut), updatedAt: z.number().int() }).strict();
const AddToDraftInput = z.object({ customer_id: z.string().min(1).max(200).nullable().optional(), product_id: z.string().min(1).max(200), quantity: z.number().int().positive().max(1000) }).strict();
const NoInput = z.object({}).strict();
const RateMeta = z.object({ rateLimited: z.boolean(), retryAfterMs: z.number().int() }).strict();

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function userState(env: UserStateEnv, tenant: TenantContext): DurableObjectStub<UserState> {
  const name = tenantObjectName(tenant); // org:<orgId>:user:<userId>; verified, sanitized; never tool input.
  return env.DURABLE_OBJECT.get(env.DURABLE_OBJECT.idFromName(name));
}

/**
 * A draft may only hold ids that exist in the caller's company. RLS hides other tenants,
 * so a missing id and another company's id give the same answer here and later in submit_draft.
 */
async function draftRefsError(connect: ConnectionFactory, orgId: string, productId: string, customerId: string | null): Promise<string | null> {
  return forTenant({ orgId, connect }, async (db) => {
    const product = await db.query(`SELECT 1 FROM products WHERE org_id=$1 AND product_id=$2`, [orgId, productId]);
    if (product.rows.length === 0) return "product not found";
    if (customerId !== null) {
      const customer = await db.query(`SELECT 1 FROM customers WHERE org_id=$1 AND customer_id=$2`, [orgId, customerId]);
      if (customer.rows.length === 0) return "customer not found";
    }
    return null;
  });
}

function text(value: unknown): string { return JSON.stringify(value); }

function rateLimited(retryAfterMs: number) {
  const message = `Rate limit exceeded: at most ${RATE_MAX_WRITES} write-tool calls per user per minute. Retry after ${retryAfterMs}ms.`;
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function registerUserStateTools(server: McpServer, env: UserStateEnv, tenant: TenantContext, connect: ConnectionFactory): void {
  const state = () => userState(env, tenant);

  async function recheckMember(): Promise<void> { await getCurrentMember(env.AUTH_DB, tenant); }

  async function checkRateLimit(): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> {
    const r = await state().consumeRateLimit(Date.now());
    if (!r.allowed) return { ok: false, retryAfterMs: r.retryAfterMs };
    return { ok: true };
  }

  server.registerTool("add_to_draft", {
    title: "Add to draft order",
    description: "Add one product to the signed-in user's draft order. No company/user IDs are accepted. Write tool: per-user rate limit checked first.",
    inputSchema: AddToDraftInput,
    outputSchema: z.object({ draft: DraftOut, rateLimited: z.boolean() }).strict(),
    annotations: { ...WRITE },
  }, async (input) => {
    await recheckMember();
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    const refError = await draftRefsError(connect, tenant.orgId, input.product_id, input.customer_id ?? null);
    if (refError) return { content: [{ type: "text" as const, text: `Cannot add to draft: ${refError}.` }], isError: true };
    const draft = await state().addToDraft({ customerId: input.customer_id ?? null, productId: input.product_id, quantity: input.quantity });
    const structuredContent = { draft: toDraft(draft), rateLimited: false };
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("view_draft", {
    title: "View draft order",
    description: "View the signed-in user's own draft order. Read-only; no company/user IDs are accepted.",
    inputSchema: NoInput,
    outputSchema: z.object({ draft: DraftOut.nullable() }).strict(),
    annotations: { ...READ },
  }, async () => {
    await recheckMember();
    const draft = await state().getDraft();
    const structuredContent = { draft: draft ? toDraft(draft) : null };
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("clear_draft", {
    title: "Clear draft order",
    description: "Clear the signed-in user's draft order. No company/user IDs are accepted. Write tool: per-user rate limit checked first.",
    inputSchema: NoInput,
    outputSchema: z.object({ cleared: z.boolean(), rateLimited: z.boolean() }).strict(),
    annotations: { ...WRITE, destructiveHint: true },
  }, async () => {
    await recheckMember();
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    await state().clearDraft();
    const structuredContent = { cleared: true, rateLimited: false };
    return { content: [{ type: "text" as const, text: text(structuredContent) }], structuredContent };
  });

  server.registerTool("submit_draft", {
    title: "Submit draft order",
    description: "Validate and submit the signed-in user's draft order through existing create_order in one Neon transaction; clear draft only after order is saved. No company/user IDs are accepted. Write tool: per-user rate limit checked first.",
    inputSchema: NoInput,
    outputSchema: CreateOrderOutput,
    annotations: { ...WRITE, destructiveHint: true },
  }, async () => {
    await recheckMember();
    const rl = await checkRateLimit();
    if (!rl.ok) return rateLimited(rl.retryAfterMs);
    const draft = await state().getDraft();
    if (!draft || draft.items.length === 0) return { content: [{ type: "text" as const, text: "Draft is empty." }], isError: true };
    if (!draft.customerId) return { content: [{ type: "text" as const, text: "Draft requires customer_id before submit_draft." }], isError: true };
    const orgId = tenant.orgId;
    const input: CreateOrderParams = { customerId: draft.customerId, items: draft.items.map((i) => ({ productId: i.productId, quantity: i.quantity })) };
    const order = await forTenant({ orgId, connect }, async (db) => createOrder(db, orgId, input));
    await state().clearDraft(); // clear only after Neon order saved.
    return { content: [{ type: "text" as const, text: text(order) }], structuredContent: order };
  });
}

function toDraft(d: DraftOrder): { customerId: string | null; items: Array<{ productId: string; quantity: number }>; updatedAt: number } {
  return { customerId: d.customerId, items: d.items.map((i) => ({ productId: i.productId, quantity: i.quantity })), updatedAt: d.updatedAt };
}

// exported for tests: rate-limit constants visible; no secrets.
export { RATE_MAX_WRITES, RATE_WINDOW_MS } from "./user-state.js";
export const RATE_META = RateMeta;

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  createOrderForTenant,
  createOrderInput,
  createdOrderSchema,
  orderIdForDraft,
  OrderValidationError,
  type CreatedOrder
} from "./sales-tools";
import { checkWriteLimit, userStateFor, type DraftOrder } from "./user-state";
import { readScope, writeScope } from "./scopes";
import { safePostgresErrorSummary } from "./postgres";
import { confirmDestructiveAction, type ConfirmationCodec } from "./confirmations";
import { dispatchOutboxEvents } from "./event-outbox";
import { makeTenantEnvelope, type ToolTenantContext } from "./tenant";

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const draftSchema = z.object({
  scope: z.literal("verified signed-in user"),
  draftId: z.string().nullable(),
  customerId: z.string().nullable(),
  items: z.array(z.object({ productId: z.string(), quantity: z.number() })),
  totalUnits: z.number(),
  updatedAt: z.string().nullable()
});

function draftSummary(draft: DraftOrder | null): string {
  if (!draft) return "The draft is empty. Add items with add_to_draft.";
  const lines = draft.items.map((item, index) => `${index + 1}. ${item.productId} x ${item.quantity}`);
  return [
    `Draft ${draft.draftId} (${draft.items.length} line(s), ${draft.items.reduce((sum, item) => sum + item.quantity, 0)} unit(s))`,
    `Customer: ${draft.customerId ?? "not set"}`,
    lines.join("\n") || "No items yet.",
    `Last updated: ${new Date(draft.updatedAt).toISOString()}`
  ].join("\n");
}

function draftResult(draft: DraftOrder | null) {
  const structured = {
    scope: "verified signed-in user" as const,
    draftId: draft?.draftId ?? null,
    customerId: draft?.customerId ?? null,
    items: draft?.items ?? [],
    totalUnits: draft?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0,
    updatedAt: draft ? new Date(draft.updatedAt).toISOString() : null
  };
  return { content: [{ type: "text" as const, text: draftSummary(draft) }], structuredContent: structured };
}

function orderResult(summary: string, order: CreatedOrder) {
  const text = `${summary} Order ${order.orderId} for ${order.customerName} on ${order.orderedAt}: ${order.lineCount} line(s), ${order.totalUnits} unit(s), total ${order.totalAmount}.`;
  return { content: [{ type: "text" as const, text }], structuredContent: order };
}

export function registerDraftTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  userState: DurableObjectNamespace,
  confirmations: ConfirmationCodec
): void {
  const stateFor = () => userStateFor(tenant, userState);

  server.registerTool("add_to_draft", {
    title: "Add to draft order",
    description: "Add a product to the signed-in user's draft order, merging quantities for the same product, and optionally set the draft's customer. Use when the user builds an order over several messages before submitting it. The draft is kept per user and survives between messages. User and company come from the verified token; no user or company IDs are accepted as input.",
    inputSchema: z.object({
      productId: z.string().trim().min(1).max(128).describe("Product ID from this company's products table."),
      quantity: z.number().int().min(1).max(10000).describe("Positive integer quantity (1 to 10,000)."),
      customerId: z.string().trim().min(1).max(128).optional().describe("Set or replace the draft's customer ID.")
    }).strict(),
    outputSchema: draftSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    scopeChallenge: writeScope
  }, async ({ productId, quantity, customerId }) => {
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    const draft = await stateFor().addToDraft({ productId, quantity }, { customerId });
    return draftResult(draft);
  });

  server.registerTool("view_draft", {
    title: "View draft order",
    description: "Show the signed-in user's draft order: its items, customer and when it was last changed. Use before submitting or when the user asks what is in the draft.",
    inputSchema: z.object({}).strict(),
    outputSchema: draftSchema,
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope
  }, async () => {
    const draft = await stateFor().viewDraft();
    return draftResult(draft);
  });

  server.registerTool("clear_draft", {
    title: "Clear draft order",
    description: "Discard the signed-in user's draft order. Use when the user wants to start over. This cannot be undone, so it asks for confirmation first.",
    inputSchema: z.object({
      confirmationToken: z.string().max(4096).optional().describe("Only for clients without elicitation: the token returned by the first call, sent back unchanged to confirm.")
    }).strict(),
    outputSchema: z.object({ cleared: z.boolean(), message: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    scopeChallenge: writeScope
  }, async ({ confirmationToken }, ctx) => {
    // Discarding the draft deletes it, so it needs an explicit confirmation.
    const confirmation = await confirmDestructiveAction({
      ctx,
      codec: confirmations,
      supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation),
      tool: "clear_draft",
      action: "Clearing your draft order deletes every item in it.",
      expected: "CLEAR",
      args: {},
      token: confirmationToken
    });
    if (!confirmation.proceed) return confirmation.result;

    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);
    const cleared = await stateFor().clearDraft();
    const message = cleared ? "The draft was cleared." : "There was no draft to clear.";
    return {
      content: [{ type: "text" as const, text: message }],
      structuredContent: { cleared, message }
    };
  });

  server.registerTool("submit_draft", {
    title: "Submit draft order",
    description: "Validate the signed-in user's draft and create it as a real order in the sales database, then clear the draft. Use when the user confirms the draft is complete. Safe to retry: resubmitting the same draft returns the order it already saved instead of creating a second one. The draft is kept if the order could not be saved.",
    inputSchema: z.object({}).strict(),
    outputSchema: createdOrderSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    scopeChallenge: writeScope
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");

    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    const state = stateFor();
    const begun = await state.beginSubmit();
    if (begun.status === "empty") return toolError("There is no draft to submit. Add items with add_to_draft first.");
    if (begun.status === "in_progress") {
      return toolError("A submit for this draft is already running. Wait a moment, then check view_draft before retrying.");
    }
    if (begun.status === "already_submitted") {
      return orderResult("This draft was already submitted; here is the saved order.", begun.order);
    }

    const draft = begun.draft;
    if (!draft.customerId) {
      await state.abortSubmit();
      return toolError("The draft has no customer. Set one with add_to_draft (customerId), then submit again. The draft was kept.");
    }
    const validation = createOrderInput.safeParse({ customerId: draft.customerId, items: draft.items });
    if (!validation.success) {
      await state.abortSubmit();
      const issues = validation.error.issues
        .map((issue: { path: PropertyKey[]; message: string }) => `${issue.path.join(".") || "draft"}: ${issue.message}`)
        .join("; ");
      return toolError(`The draft is not valid yet: ${issues}. Fix it with add_to_draft, then submit again. The draft was kept.`);
    }

    try {
      const created = await createOrderForTenant(tenant, databaseUrl, validation.data, {
        orderId: orderIdForDraft(draft.draftId),
        eventEnvelope: makeTenantEnvelope(tenant, crypto.randomUUID())
      });
      await state.completeSubmit(created);
      try {
        await dispatchOutboxEvents({ tenant, databaseUrl, queue: env.EVENTS_QUEUE, deployEnv: env.DEPLOY_ENV });
      } catch (error) {
        console.error("Dispatching events failed; they stay in the outbox", error instanceof Error ? error.name : "UnknownError");
      }
      return orderResult("Submitted the draft.", created);
    } catch (error) {
      await state.abortSubmit();
      if (error instanceof OrderValidationError) {
        return toolError(`${error.message} The draft was kept.`);
      }
      console.error("submit_draft failed:", safePostgresErrorSummary(error));
      return toolError("Could not submit the draft right now. The draft was kept; try again shortly.");
    }
  });
}

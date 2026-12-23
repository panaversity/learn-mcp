import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { userStateFor } from "../state";
import { MAX_DRAFT_LINES, type Draft } from "../state/user-state";
import { confirmationInput, splitConfirmation, type Confirmations } from "../security/confirmations";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { recordOrderEvents, type PendingEvent } from "../events/outbox";
import { publishEvents } from "../events/publish";
import { checkOrderDate, describeOrder, findCustomer, findProducts, insertOrder, orderSchema } from "./create-order";
import { InputProblem, toolError, withErrorHandling } from "./errors";

/**
 * Step 11: a draft order built over several messages ("add 10 widgets",
 * "make that 12", "and the customer is Acme"), then submitted once.
 *
 * The draft lives in the user's own UserState Durable Object, never in the
 * Worker's memory (another copy of the Worker may answer the next message)
 * and never in Neon (it isn't a business record until it is submitted).
 * Names are checked against Neon as they are added, so a typo shows up at
 * once, not at submit time; prices are taken only when the order is saved.
 */

const draftView = z.object({
  has_draft: z.boolean(),
  customer: z.string().nullable().describe("The customer's email, or null if not chosen yet."),
  order_date: z.string().nullable().describe("YYYY-MM-DD, or null for the day it is submitted."),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  updated_at: z.string().nullable(),
});
type DraftView = z.infer<typeof draftView>;

function toView(draft: Draft | null): DraftView {
  if (!draft) return { has_draft: false, customer: null, order_date: null, items: [], updated_at: null };
  return {
    has_draft: true,
    customer: draft.customer,
    order_date: draft.orderDate,
    items: draft.lines.map((l) => ({ ...l })),
    updated_at: new Date(draft.updatedAt).toISOString(),
  };
}

function describeDraft(view: DraftView): string {
  if (!view.has_draft) return "There is no draft order. Start one with add_to_draft.";
  return [
    `Draft order for ${view.customer ?? "(no customer yet)"}, dated ${view.order_date ?? "the day it is submitted"}:`,
    ...(view.items.length ? view.items.map((i) => `  ${i.quantity} x ${i.product}`) : ["  (no items yet)"]),
    "Prices are the list prices at the moment it is submitted.",
  ].join("\n");
}

const BUSY =
  "This draft is being submitted right now, so it can't change. Wait a few seconds, then call view_draft: if the draft is gone, the order was saved (list_orders shows it).";

const addInput = z
  .object({
    customer: z
      .string()
      .trim()
      .min(3, "customer needs at least 3 characters.")
      .max(254, "customer can be at most 254 characters.")
      .optional()
      .describe("Set or change the customer: exact email, or exact name if unique (case doesn't matter). Leave out to keep the current one."),
    items: z
      .array(
        z.object({
          product: z
            .string()
            .trim()
            .min(2, "Each product name needs at least 2 characters.")
            .max(100, "A product name can be at most 100 characters.")
            .describe("The product's exact catalog name (case doesn't matter)."),
          quantity: z
            .number()
            .int("quantity must be a whole number of units.")
            .min(0, "quantity can't be negative. Use 0 to remove the product.")
            .max(10_000, "quantity can be at most 10,000 units per product.")
            .describe("The product's TOTAL quantity in the draft, 0 to 10,000. It replaces any earlier quantity for that product; 0 removes it."),
        }),
      )
      .min(1, "items, if given, needs at least one product.")
      .max(MAX_DRAFT_LINES, `At most ${MAX_DRAFT_LINES} products per call.`)
      .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, {
        message: "Each product may appear only once per call.",
      })
      .optional()
      .describe("Products to add, change or remove. Each sets that product's total quantity."),
    order_date: z
      .iso.date("order_date must be a date like 2026-12-01.")
      .optional()
      .describe("Set the order's date (YYYY-MM-DD). Leave out to keep the current one; a new draft uses the day it is submitted."),
  })
  .refine((v) => v.customer !== undefined || v.items !== undefined || v.order_date !== undefined, {
    message: "Give at least one of customer, items or order_date.",
  });
type AddInput = z.infer<typeof addInput>;

export function registerDraftOrderTools(server: McpServer, databaseUrl: string, tenant: TenantContext, confirmations: Confirmations): void {
  // Every call reaches the same object for this user in this company, from
  // whichever copy of the Worker answers it, in Claude or in ChatGPT.
  const state = () => userStateFor(tenant);

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Build an order over several messages without saving it yet. Sets the customer, the order date, and products with their quantities on the signed-in user's draft order (creating it if there is none). Each product's quantity is its new TOTAL in the draft, not an amount to add: if the draft has 10 and the user says 'add 2 more', send 12; send 0 to remove a product. Names are checked against the company's catalog and customers right away. Nothing is saved as an order until submit_draft; view_draft shows the draft. Use create_order or open_order_form instead when the user gives the whole order at once.",
      inputSchema: addInput,
      outputSchema: draftView,
      // Changes only the user's own draft, and sending the same call twice
      // gives the same draft (quantities are set, not added).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.write),
    },
    withErrorHandling(
      "add_to_draft",
      async ({ customer, items, order_date }: AddInput): Promise<CallToolResult> => {
        const orderDate = order_date === undefined ? undefined : checkOrderDate(order_date);

        // Check the names against this company's data (read-only, under row-level
        // security), and keep the catalog's own spelling and the customer's email.
        const checked = await forTenant(
          { tenant, databaseUrl },
          async (db) => ({
            customer: customer === undefined ? undefined : (await findCustomer(db, tenant.orgId, customer)).email,
            products: items === undefined ? [] : await findProducts(db, tenant.orgId, items.map((i) => i.product)),
          }),
          { readOnly: true },
        );
        const lines = items?.map((i) => ({
          product: checked.products.find((p) => p.key === i.product.toLowerCase())!.name,
          quantity: i.quantity,
        }));

        const result = await state().updateDraft({ customer: checked.customer, orderDate, lines });
        if (!result.ok) {
          return toolError(
            result.reason === "busy"
              ? BUSY
              : `A draft can hold at most ${MAX_DRAFT_LINES} different products. Nothing was changed. Submit this draft first, or remove some products (quantity 0).`,
          );
        }
        const view = toView(result.draft);
        return { content: [{ type: "text", text: `Draft updated.\n${describeDraft(view)}` }], structuredContent: view };
      },
      { writes: true, scope: SCOPE.write, tenant, checkWith: "view_draft" },
    ),
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show the signed-in user's draft order: customer, date, and products with quantities. Use it before submit_draft to confirm the draft with the user, or when the user asks what is in their draft. Prices are not shown: they are the list prices when the draft is submitted.",
      inputSchema: z.object({}),
      outputSchema: draftView,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("view_draft", async (): Promise<CallToolResult> => {
      const view = toView(await state().getDraft());
      return { content: [{ type: "text", text: describeDraft(view) }], structuredContent: view };
    }, { tenant }),
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Throw away the signed-in user's draft order without saving it. Only call this when the user asks to discard, cancel or start over on their draft; it can't be undone. Saved orders are never affected. " +
        "The user is asked to confirm by typing DISCARD; if this answers \"Confirmation needed\", follow its instructions.",
      // Step 16: only the two-call confirmation fields (src/security/confirmations.ts).
      inputSchema: z.object(confirmationInput),
      outputSchema: z.object({ cleared: z.boolean() }),
      // Destructive: the draft is gone for good. Idempotent: clearing twice is the same as once.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.write),
    },
    withErrorHandling(
      "clear_draft",
      async (input: z.infer<z.ZodObject<typeof confirmationInput>>, ctx?: ServerContext) => {
        const { answer } = splitConfirmation(input);
        // Nothing to lose, nothing to confirm.
        const draft = await state().getDraft();
        if (!draft) return { content: [{ type: "text", text: "There was no draft order to discard." }], structuredContent: { cleared: false } };
        // Step 16 (SECURITY.md R2): the user confirms THIS draft. Its id and last
        // change are what is sealed, so a draft changed after they confirmed
        // (another item added) needs a new confirmation.
        const gate = await confirmations.confirm(ctx, {
          tool: "clear_draft",
          args: { draft_id: draft.draftId, updated_at: draft.updatedAt },
          summary: `This discards your draft order for ${draft.customer ?? "(no customer yet)"} with ${draft.lines.length} ${draft.lines.length === 1 ? "item" : "items"} (${draft.lines.map((l) => `${l.quantity} x ${l.product}`).join(", ") || "none"}) without saving it.`,
          expect: "DISCARD",
          expectLabel: "the word DISCARD",
          answer,
        });
        if (gate) return gate;
        const result = await state().clearDraft();
        if (!result.ok) return toolError(BUSY);
        const text = result.cleared ? "The draft order was discarded." : "There was no draft order to discard.";
        return { content: [{ type: "text", text }], structuredContent: { cleared: result.cleared } };
      },
      { writes: true, scope: SCOPE.write, tenant, checkWith: "view_draft" },
    ),
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Save the signed-in user's draft order as a real order, at each product's current list price, and clear the draft. Call it only when the user clearly asks to submit, place or save the draft, after showing them the draft (view_draft) if they haven't seen it. The draft needs a customer and at least one product. Safe to retry: a draft is never saved twice, and a retry after a lost reply returns the order already saved.",
      inputSchema: z.object({}),
      outputSchema: orderSchema.extend({ already_submitted: z.boolean() }),
      // Adds an order and never changes existing data, so not destructive. And
      // idempotent: the draft's draft_id is saved with the order (migration 0012).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.write),
    },
    withErrorHandling(
      "submit_draft",
      async (): Promise<CallToolResult> => {
        const stub = state();
        const begun = await stub.beginSubmit();
        if (!begun.ok) {
          return begun.reason === "busy"
            ? toolError(BUSY)
            : toolError("There is no draft order to submit (or it has no products). Add products with add_to_draft first, or check list_orders if you think it was already submitted.");
        }

        const { draft, token } = begun;
        let order;
        let events: PendingEvent[] = [];
        const envelope = tenantEnvelope(tenant);
        try {
          if (!draft.customer) throw new InputProblem("The draft has no customer yet. Ask the user who the order is for, set it with add_to_draft, then submit again.");
          const orderDate = checkOrderDate(draft.orderDate);
          // The same insert as create_order, with the draft's id so a second
          // submit of this draft finds the saved order instead of adding one.
          // Step 15: a NEW order writes its events in the same transaction. A
          // draft that was already saved (already_submitted) writes none, so a
          // second submit never sends order.created twice.
          ({ order, events } = await forTenant({ tenant, databaseUrl }, async (db) => {
            const saved = await insertOrder(db, tenant.orgId, draft.customer!, draft.lines, orderDate, draft.draftId);
            return { order: saved, events: saved.already_submitted ? [] : await recordOrderEvents(db, envelope, saved) };
          }));
        } catch (error) {
          // Not saved: unlock the draft and keep it, so the user can fix it.
          await stub.abortSubmit(token);
          throw error;
        }

        await publishEvents(envelope, events);

        // Saved in Neon: only now clear the draft. If this step fails, the draft
        // stays, and the next submit returns this same order (draft_id).
        try {
          await stub.finishSubmit(token);
        } catch {
          console.error(JSON.stringify({ event: "draft_not_cleared", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId }));
        }

        const result = { ...order, already_submitted: order.already_submitted === true };
        const verb = result.already_submitted ? "This draft was already saved as" : "Submitted the draft as";
        return { content: [{ type: "text", text: describeOrder(verb, order) }], structuredContent: result };
      },
      { writes: true, scope: SCOPE.write, tenant, checkWith: "list_orders and view_draft" },
    ),
  );
}

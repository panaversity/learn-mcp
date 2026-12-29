import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmDestructiveAction, createConfirmations, type ConfirmationCodec } from "./confirmations";
import { createPurchaseOrder, getPurchaseOrder } from "./inventory-queries";
import { getCompanySettings } from "./company-settings";
import { checkWriteLimit, userStateFor } from "./user-state";
import type { ToolTenantContext } from "./tenant";

export function registerDraftTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  settingsKv: import("./company-settings").SettingsKv,
  userState: DurableObjectNamespace,
  confirmations?: ConfirmationCodec
): void {
  const state = userStateFor(tenant, userState);
  const codec = confirmations ?? createConfirmations(tenant);
  const error = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  const output = z.object({ draftId: z.string().nullable(), supplierId: z.string().nullable(), lines: z.array(z.object({ productId: z.string(), quantity: z.number() })), updatedAt: z.string().nullable() });

  server.registerTool("add_to_draft", {
    title: "Add to purchase order draft",
    description: "Keep a purchase order draft across messages for the signed-in user. Adds or increases a product quantity and can set the supplier. Company and user identity come from the verified token.",
    inputSchema: z.object({ productId: z.string().trim().min(1).max(120), quantity: z.number().int().min(1).max(100000), supplierId: z.string().trim().min(1).max(120).optional() }).strict(),
    outputSchema: output,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }, async ({ productId, quantity, supplierId }) => {
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return error(limited.message);
    const draft = await state.addToDraft({ productId, quantity }, { supplierId });
    return { content: [{ type: "text" as const, text: `Draft has ${draft.lines.length} line(s).` }], structuredContent: { draftId: draft.draftId, supplierId: draft.supplierId, lines: draft.lines, updatedAt: new Date(draft.updatedAt).toISOString() } };
  });

  server.registerTool("view_draft", {
    title: "View purchase order draft",
    description: "Show the signed-in user's current multi-message purchase order draft.",
    inputSchema: z.object({}).strict(), outputSchema: output,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
  }, async () => {
    const draft = await state.viewDraft();
    const result = { draftId: draft?.draftId ?? null, supplierId: draft?.supplierId ?? null, lines: draft?.lines ?? [], updatedAt: draft ? new Date(draft.updatedAt).toISOString() : null };
    return { content: [{ type: "text" as const, text: draft ? `Draft has ${draft.lines.length} line(s).` : "The draft is empty." }], structuredContent: result };
  });

  server.registerTool("clear_draft", {
    title: "Clear purchase order draft",
    description: "Discard the signed-in user's current purchase order draft. This cannot be undone.",
    inputSchema: z.object({ confirmationToken: z.string().max(4096).optional() }).strict(),
    outputSchema: z.object({ cleared: z.boolean() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
  }, async ({ confirmationToken }, ctx) => {
    const confirmation = await confirmDestructiveAction({ ctx, codec, supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation), tool: "clear_draft", action: "Discard the signed-in user's current purchase order draft.", expected: "CLEAR", args: {}, token: confirmationToken });
    if (!confirmation.proceed) return confirmation.result;
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return error(limited.message);
    const cleared = await state.clearDraft();
    return { content: [{ type: "text" as const, text: cleared ? "Draft cleared." : "There was no draft." }], structuredContent: { cleared } };
  });

  server.registerTool("submit_draft", {
    title: "Submit purchase order draft",
    description: "Create a purchase order from the signed-in user's saved draft. Requires a sealed confirmation; a retry of an already submitted draft returns the existing PO.",
    inputSchema: z.object({ confirmationToken: z.string().max(4096).optional() }).strict(),
    outputSchema: z.object({ po_id: z.string(), status: z.string(), total_amount: z.string(), po_number: z.string() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  }, async ({ confirmationToken }, ctx) => {
    if (!databaseUrl) return error("Inventory database is not configured.");
    const draft = await state.viewDraft();
    if (!draft) return error("There is no draft to submit.");
    const confirmation = await confirmDestructiveAction({ ctx, codec, supportsElicitation: Boolean(server.server.getClientCapabilities()?.elicitation), tool: "submit_draft", action: `Submit ${draft.lines.length} purchase order line(s) to supplier ${draft.supplierId ?? "not selected"}.`, expected: draft.draftId, args: { draftId: draft.draftId, supplierId: draft.supplierId, lines: draft.lines }, token: confirmationToken });
    if (!confirmation.proceed) return confirmation.result;
    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return error(limited.message);
    if (!draft.supplierId) return error("Set a supplier by calling add_to_draft with supplierId, then retry.");
    const settings = await getCompanySettings(tenant, databaseUrl, settingsKv);
    const begun = await state.beginSubmit();
    if (begun.status === "already_submitted") {
      const existing = await getPurchaseOrder(tenant, databaseUrl, begun.order.poId);
      return existing ? { content: [{ type: "text" as const, text: "This draft was already submitted." }], structuredContent: { po_id: existing.po_id, status: existing.status, total_amount: existing.total_amount, po_number: existing.po_number ?? existing.po_id } } : error("The saved purchase order could not be found.");
    }
    if (begun.status !== "ready") return error(begun.status === "empty" ? "The draft is empty." : "Draft submission is already in progress.");
    try {
      const created = await createPurchaseOrder(tenant, databaseUrl, { supplierId: draft.supplierId, createdBy: tenant.userId, lines: draft.lines, approvalThreshold: settings.approvalThreshold });
      await state.completeSubmit({ poId: created.po_id, supplierId: draft.supplierId, lineCount: draft.lines.length, totalAmount: Number(created.total_amount), createdAt: new Date().toISOString() });
      return { content: [{ type: "text" as const, text: `Created ${created.po_number}.` }], structuredContent: created };
    } catch (cause) {
      await state.abortSubmit();
      return error(cause instanceof Error ? cause.message : "Could not create the purchase order; the draft was kept.");
    }
  });
}

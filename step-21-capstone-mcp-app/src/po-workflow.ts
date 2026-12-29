import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forTenant } from "./postgres";
import { currentMemberRole } from "./tenant";
import { planStillAllowsWork } from "./plan-check";
import { approvePurchaseOrder } from "./inventory-queries";
import { recordServiceAudit } from "./audit";

export const PO_WORKFLOW_EVENT_TYPE = "delivery-received";
export const PO_WORKFLOW_MINIMUM_PLAN = "free";

const DEFAULT_REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DELIVERY_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;

export const poWorkflowParamsSchema = z.object({
  v: z.literal(1).optional(),
  tenant: z.object({
    orgId: z.string().min(1),
    userId: z.string().min(1),
    requestId: z.string().min(1)
  }),
  poId: z.string().min(1).max(120),
  approverId: z.string().min(1).max(120),
  mode: z.enum(["approve", "post_approval"]).default("post_approval"),
  reminderIntervalMs: z.number().int().min(1000).max(30 * 24 * 60 * 60 * 1000).default(DEFAULT_REMINDER_INTERVAL_MS),
  deliveryTimeoutMs: z.number().int().min(1000).max(60 * 24 * 60 * 60 * 1000).default(DEFAULT_DELIVERY_TIMEOUT_MS)
});

export type PoWorkflowParams = z.infer<typeof poWorkflowParamsSchema>;

export interface PoWorkflowResult {
  poId: string;
  runId: string;
  status: string;
  remindersSent: number;
  reason?: string;
}



interface HistoryEntry {
  status: string;
  at: string;
  by?: string;
  reason?: string;
}

function appendStatusHistory(raw: unknown, entry: HistoryEntry): string {
  const existing = Array.isArray(raw)
    ? raw.filter((item): item is HistoryEntry =>
      Boolean(
        item && typeof item === "object" &&
        typeof (item as { status?: unknown }).status === "string" &&
        typeof (item as { at?: unknown }).at === "string"
      )
    )
    : [];
  return JSON.stringify([...existing, entry].slice(-200));
}

function secondsDuration(ms: number): string {
  return `${Math.max(1, Math.ceil(ms / 1000))} seconds`;
}

function deliveryEventPoId(event: { payload?: unknown } | null): string | null {
  if (!event || typeof event.payload !== "object" || event.payload === null) return null;
  const poId = (event.payload as { poId?: unknown }).poId;
  return typeof poId === "string" ? poId : null;
}

async function readPoStatus(databaseUrl: string, orgId: string, poId: string): Promise<string | null> {
  return forTenant({ orgId }, databaseUrl, async (client) => {
    const res = await client.query<{ status: string }>(
      "SELECT status FROM public.purchase_orders WHERE org_id = $1 AND po_id = $2",
      [orgId, poId]
    );
    return res.rows[0]?.status ?? null;
  });
}

async function checkApproverGate(
  authDb: D1Database,
  databaseUrl: string,
  orgId: string,
  approverId: string
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  // D1 or Neon errors intentionally propagate so the Workflow step retries them;
  // only a verified role or plan refusal returns allowed: false.
  const role = await currentMemberRole(authDb, orgId, approverId);
  if (role !== "manager" && role !== "owner") {
    return { allowed: false, reason: "The approver is no longer a manager or owner of this company." };
  }
  const planOk = await planStillAllowsWork({ orgId, databaseUrl, minimumPlan: PO_WORKFLOW_MINIMUM_PLAN });
  if (!planOk) {
    return { allowed: false, reason: "The company's plan no longer allows this purchase order step." };
  }
  return { allowed: true };
}

async function markPoApprovalError(
  databaseUrl: string,
  orgId: string,
  poId: string,
  reason: string
): Promise<void> {
  await forTenant({ orgId }, databaseUrl, async (client) => {
    await client.query(
      `UPDATE public.purchase_orders
       SET approval_error = $3, updated_at = now()
       WHERE org_id = $1 AND po_id = $2 AND status NOT IN ('received', 'cancelled')`,
      [orgId, poId, reason.slice(0, 500)]
    );
  });
}

async function ensurePoApproved(
  databaseUrl: string,
  orgId: string,
  poId: string,
  approverId: string,
  runId: string
): Promise<{ ok: true; status: string } | { ok: false; status: string; reason: string }> {
  const current = await readPoStatus(databaseUrl, orgId, poId);
  if (!current) return { ok: false, status: "missing", reason: "Purchase order not found in this company." };
  if (current === "approved" || current === "sent" || current === "received" || current === "cancelled") {
    return { ok: true, status: current };
  }
  try {
    await approvePurchaseOrder({ orgId }, databaseUrl, { poId, approvedBy: approverId, approvalRunId: runId });
    return { ok: true, status: "approved" };
  } catch (error) {
    // Another delivery or concurrent retry may have approved it after our read.
    const after = await readPoStatus(databaseUrl, orgId, poId).catch(() => null);
    if (after === "approved" || after === "sent") return { ok: true, status: after };
    throw error;
  }
}

async function sendApprovedPo(
  databaseUrl: string,
  orgId: string,
  poId: string,
  approverId: string
): Promise<{ status: string; terminal: boolean }> {
  return forTenant({ orgId }, databaseUrl, async (client) => {
    const res = await client.query<{
      status: string;
      supplier_id: string;
      status_history: unknown;
    }>(
      "SELECT status, supplier_id, status_history FROM public.purchase_orders WHERE org_id = $1 AND po_id = $2 FOR UPDATE",
      [orgId, poId]
    );
    const row = res.rows[0];
    if (!row) return { status: "missing", terminal: true };
    if (row.status === "received" || row.status === "cancelled") return { status: row.status, terminal: true };
    if (row.status === "sent") return { status: "sent", terminal: false };
    if (row.status !== "approved") {
      throw new NonRetryableError(`Purchase order cannot be sent from status ${row.status}.`);
    }

    const supplier = await client.query<{ lead_time_days: number }>(
      "SELECT lead_time_days FROM public.suppliers WHERE org_id = $1 AND supplier_id = $2",
      [orgId, row.supplier_id]
    );
    const leadDays = supplier.rows[0]?.lead_time_days ?? 7;
    const nowIso = new Date().toISOString();
    const expectedAt = new Date(Date.now() + leadDays * 24 * 60 * 60 * 1000).toISOString();
    await client.query(
      `UPDATE public.purchase_orders
       SET status = 'sent', sent_at = COALESCE(sent_at, now()), expected_at = $3::timestamptz,
           approval_error = NULL, status_history = $4::jsonb, updated_at = now()
       WHERE org_id = $1 AND po_id = $2 AND status = 'approved'`,
      [
        orgId,
        poId,
        expectedAt,
        appendStatusHistory(row.status_history, { status: "sent", at: nowIso, by: approverId, reason: "sent to supplier" })
      ]
    );
    return { status: "sent", terminal: false };
  });
}

export class PoWorkflow extends WorkflowEntrypoint<Env, PoWorkflowParams> {
  private runtimeBindings(): { authDb: D1Database; databaseUrl: string } {
    const env = this.env as unknown as { AUTH_DB?: D1Database; HYPERDRIVE?: { connectionString: string } };
    const databaseUrl = env.HYPERDRIVE?.connectionString;
    if (!env.AUTH_DB || !databaseUrl) {
      throw new NonRetryableError("PO approval Workflow is missing AUTH_DB or HYPERDRIVE bindings.");
    }
    return { authDb: env.AUTH_DB, databaseUrl };
  }

  async run(event: WorkflowEvent<PoWorkflowParams>, step: WorkflowStep): Promise<PoWorkflowResult> {
    const parsed = poWorkflowParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new NonRetryableError("Invalid purchase order workflow parameters.");
    }
    const params = parsed.data;
    const { orgId } = params.tenant;
    const { authDb, databaseUrl } = this.runtimeBindings();
    const runId = event.instanceId;

    if (params.mode === "approve") {
      const approvalGate = await step.do("recheck-approver-authority", async () => {
        return checkApproverGate(authDb, databaseUrl, orgId, params.approverId);
      });
      if (!approvalGate.allowed) {
        await step.do("record-approval-refusal", async () => {
          await markPoApprovalError(databaseUrl, orgId, params.poId, approvalGate.reason);
          await recordServiceAudit({
            connectionString: databaseUrl,
            orgId,
            userId: params.approverId,
            tool: "service:po-workflow",
            outcome: "tool_error",
            action: "po_approval_refused",
            targetType: "purchase_order",
            targetId: params.poId,
            detail: { mode: params.mode }
          });
          return { recorded: true };
        });
        return { poId: params.poId, runId, status: "refused", remindersSent: 0, reason: approvalGate.reason };
      }

      const approved = await step.do("approve-purchase-order", async () => {
        return ensurePoApproved(databaseUrl, orgId, params.poId, params.approverId, runId);
      });
      if (!approved.ok) {
        await step.do("record-approval-error", async () => {
          await markPoApprovalError(databaseUrl, orgId, params.poId, approved.reason);
          await recordServiceAudit({
            connectionString: databaseUrl,
            orgId,
            userId: params.approverId,
            tool: "service:po-workflow",
            outcome: "tool_error",
            action: "po_approval_refused",
            targetType: "purchase_order",
            targetId: params.poId,
            detail: { reason: approved.status }
          });
          return { recorded: true };
        });
        return { poId: params.poId, runId, status: approved.status, remindersSent: 0, reason: approved.reason };
      }
    }

    // Re-check authority and plan immediately before sending the order to the supplier,
    // which is also a consequential action for the company.
    const sendGate = await step.do("recheck-authority-before-send", async () => {
      return checkApproverGate(authDb, databaseUrl, orgId, params.approverId);
    });
    if (!sendGate.allowed) {
      await step.do("record-send-refusal", async () => {
        await markPoApprovalError(databaseUrl, orgId, params.poId, sendGate.reason);
        await recordServiceAudit({
          connectionString: databaseUrl,
          orgId,
          userId: params.approverId,
          tool: "service:po-workflow",
          outcome: "tool_error",
          action: "po_send_refused",
          targetType: "purchase_order",
          targetId: params.poId,
          detail: { mode: params.mode }
        });
        return { recorded: true };
      });
      return { poId: params.poId, runId, status: "refused", remindersSent: 0, reason: sendGate.reason };
    }

    const sent = await step.do("send-purchase-order", async () => {
      return sendApprovedPo(databaseUrl, orgId, params.poId, params.approverId);
    });
    if (sent.terminal) {
      return { poId: params.poId, runId, status: sent.status, remindersSent: 0 };
    }

    let remindersSent = 0;
    let waitedMs = 0;
    for (let round = 0; round < 200; round++) {
      const remainingBudgetMs = Math.max(0, params.deliveryTimeoutMs - waitedMs);
      const windowMs = Math.min(params.reminderIntervalMs, remainingBudgetMs);
      const delivery = windowMs > 0
        ? await step
          .waitForEvent(`delivery-confirmation-${round}`, {
            type: PO_WORKFLOW_EVENT_TYPE,
            timeout: Math.max(1, Math.ceil(windowMs / 1000))
          })
          .catch(() => null)
        : null;
      waitedMs += windowMs;

      if (delivery !== null) {
        // A delivery signal arrived: pause briefly so the receiving transaction is visible,
        // then check the database (never trust event payload for order state).
        await step.sleep(`delivery-event-settle-${round}`, 1000);
      }

      const isFullReminderWindow = delivery === null && windowMs >= params.reminderIntervalMs && windowMs > 0;
      const check = await step.do(`delivery-check-${round}`, async () => {
        return forTenant({ orgId }, databaseUrl, async (client) => {
          const res = await client.query<{ status: string; reminder_count: number; status_history: unknown }>(
            "SELECT status, reminder_count, status_history FROM public.purchase_orders WHERE org_id = $1 AND po_id = $2 FOR UPDATE",
            [orgId, params.poId]
          );
          const row = res.rows[0];
          if (!row) {
            return { done: true, timedOut: false, status: "missing", reminderCount: 0, remindersSent: 0 };
          }
          if (row.status === "received" || row.status === "cancelled") {
            return { done: true, timedOut: false, status: row.status, reminderCount: row.reminder_count, remindersSent: remindersSent };
          }

          const eventPoId = deliveryEventPoId(delivery);
          const relevantDelivery = delivery !== null && (eventPoId === null || eventPoId === params.poId);
          if (relevantDelivery) {
            return { done: false, timedOut: false, status: row.status, reminderCount: row.reminder_count, remindersSent: remindersSent };
          }

          if (!isFullReminderWindow) {
            return { done: true, timedOut: true, status: row.status, reminderCount: row.reminder_count, remindersSent: remindersSent };
          }

          const nextReminderCount = row.reminder_count + 1;
          const nowIso = new Date().toISOString();
          await client.query(
            `UPDATE public.purchase_orders
             SET reminder_count = $3, last_reminder_at = now(), status_history = $4::jsonb, updated_at = now()
             WHERE org_id = $1 AND po_id = $2`,
            [
              orgId,
              params.poId,
              nextReminderCount,
              appendStatusHistory(row.status_history, {
                status: row.status,
                at: nowIso,
                by: params.approverId,
                reason: "delivery reminder"
              })
            ]
          );
          return {
            done: false,
            timedOut: false,
            status: row.status,
            reminderCount: nextReminderCount,
            remindersSent: remindersSent + 1
          };
        });
      });

      remindersSent = check.remindersSent;

      if (isFullReminderWindow && !check.done) {
        await step.do(`audit-delivery-reminder-${round}`, async () => {
          await recordServiceAudit({
            connectionString: databaseUrl,
            orgId,
            userId: params.approverId,
            tool: "service:po-workflow",
            outcome: "ok",
            action: "delivery_reminder",
            targetType: "purchase_order",
            targetId: params.poId,
            detail: { reminder_count: check.reminderCount, round }
          });
          return { logged: true };
        });
      }

      if (check.done) {
        if (check.timedOut) {
          await step.do("record-delivery-timeout", async () => {
            await recordServiceAudit({
              connectionString: databaseUrl,
              orgId,
              userId: params.approverId,
              tool: "service:po-workflow",
              outcome: "ok",
              action: "po_delivery_timeout",
              targetType: "purchase_order",
              targetId: params.poId,
              detail: { reminders_sent: remindersSent, timeout_status: check.status }
            });
            return { logged: true };
          });
        }
        return { poId: params.poId, runId, status: check.status, remindersSent };
      }
    }

    const finalStatus = (await readPoStatus(databaseUrl, orgId, params.poId)) ?? "unknown";
    return { poId: params.poId, runId, status: finalStatus, remindersSent };
  }
}

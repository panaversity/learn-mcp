import type { TenantContext } from "../tenant/tenant.js";
import { makeIdempotencyKey, parseOrderImportMessage, type OrderImportRow } from "./order-import-message.js";
import { requireOrderImportMembership, type OrderImportMembershipChecker, OrderImportAuthorizationError } from "./order-import-membership.js";
import type { OrderImportRouter, OrderImportStore, OrderWriter } from "./order-import-store.js";
import { checkQueuedWorkPlan, type QueuedWorkGate } from "../billing/queued-work.js";

export const MAX_SAFE_FAILURE_REASON_CHARS = 300;

export class PermanentOrderImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentOrderImportError";
  }
}

export class TransientOrderImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientOrderImportError";
  }
}

export type OrderImportConsumerAction = "ack" | "retry";

export interface OrderImportConsumerResult {
  action: OrderImportConsumerAction;
  reason?: string;
  processedRows: number;
  failedRows: number;
}

export interface OrderImportConsumerContext {
  membershipChecker: OrderImportMembershipChecker;
  router: OrderImportRouter;
  store: OrderImportStore;
  writer: OrderWriter;
  /** Step 20: run-time plan/cancellation gate for queued work. Defaults: stop if company cancelled. */
  planGate?: QueuedWorkGate;
  /** Allow tests to inject a plan check; default reads fresh Neon inside forTenant. */
  planChecker?: (tenant: TenantContext) => Promise<{ ok: boolean; reason?: string }>;
}

/** Convert internal errors into bounded, non-sensitive status text. */
export function safeOrderImportFailureReason(reason: string): string {
  const cleaned = reason.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned.length > MAX_SAFE_FAILURE_REASON_CHARS ? cleaned.slice(0, MAX_SAFE_FAILURE_REASON_CHARS - 3) + "..." : cleaned) || "Unknown import failure.";
}

function isPermanent(error: unknown): boolean {
  return error instanceof PermanentOrderImportError || error instanceof OrderImportAuthorizationError;
}

/**
 * Consumer foundation. Schema-invalid and authorization/validation errors are permanent; transient store/writer errors retry.
 * Membership is checked before writes. Each row uses tenant router + RLS-compatible org scoping and idempotent `writeOnce`.
 */
export async function consumeOrderImportMessage(
  value: unknown,
  context: OrderImportConsumerContext,
): Promise<OrderImportConsumerResult> {
  const message = parseOrderImportMessage(value);
  if (!message) return { action: "ack", reason: "INVALID_MESSAGE", processedRows: 0, failedRows: 0 };

  const tenant: TenantContext = { orgId: message.orgId, userId: message.userId, role: "member" };
  let processedRows = 0;
  let failedRows = 0;

  try {
    // Queue data is not an authenticated token. Re-read membership and role before any write.
    await requireOrderImportMembership(tenant, context.membershipChecker);
    await context.store.assertImportBelongsToTenant(tenant, message.importId);
  } catch (error) {
    const permanent = isPermanent(error);
    return {
      action: permanent ? "ack" : "retry",
      reason: safeOrderImportFailureReason(error instanceof Error ? error.message : "Unable to verify import."),
      processedRows,
      failedRows,
    };
  }

  // Step 20: RUN-TIME plan/cancellation check at start (a cancellation while queued stops work here).
  if (!(await queuedPlanOk(context, tenant))) {
    return { action: "ack", reason: "PLAN_CANCELLED_AT_RUN_TIME", processedRows, failedRows };
  }

  for (const row of message.rows) {
    // Step 20: re-check plan/cancellation before EACH row; a cancellation stops remaining queued work.
    if (!(await queuedPlanOk(context, tenant))) {
      return { action: "ack", reason: "PLAN_CANCELLED_AT_RUN_TIME", processedRows, failedRows };
    }
    try {
      await processOneRow(tenant, message.importId, row, context);
      processedRows++;
    } catch (error) {
      const permanent = isPermanent(error);
      failedRows++;
      await context.store.recordRowFailed(
        tenant,
        message.importId,
        { rowNumber: row.rowNumber, reason: safeOrderImportFailureReason(error instanceof Error ? error.message : "Row processing failed.") },
        !permanent,
      );

      if (!permanent) {
        return {
          action: "retry",
          reason: safeOrderImportFailureReason(error instanceof Error ? error.message : "Transient row processing failure."),
          processedRows,
          failedRows,
        };
      }
      // Permanent row errors are recorded but never retried.
    }
  }

  return { action: "ack", processedRows, failedRows };
}

/** Step 20 run-time gate: default reads fresh plan inside forTenant; tests may inject `planChecker`. */
async function queuedPlanOk(context: OrderImportConsumerContext, tenant: TenantContext): Promise<boolean> {
  if (context.planChecker) { try { return (await context.planChecker(tenant)).ok; } catch { return false; } }
  const err = await checkQueuedWorkPlan(context.router, tenant, context.planGate ?? {});
  return err === null;
}

async function processOneRow(
  tenant: TenantContext,
  importId: string,
  row: OrderImportRow,
  context: OrderImportConsumerContext,
): Promise<void> {
  // Recheck immediately before each consequential write.
  await requireOrderImportMembership(tenant, context.membershipChecker);

  const idempotencyKey = makeIdempotencyKey(tenant.orgId, importId, row.rowNumber);
  await context.router.forTenant(tenant, async (db) => {
    await context.writer.writeOnce(db, tenant, row, idempotencyKey, importId);
    await context.store.recordRowSucceeded(tenant, importId, row.rowNumber);
  });
}

/** Dead-letter handling. Schema-invalid messages are safely acked; valid messages are marked failed once. */
export async function consumeOrderImportDeadLetter(
  value: unknown,
  context: Omit<OrderImportConsumerContext, "writer">,
): Promise<OrderImportConsumerResult> {
  const message = parseOrderImportMessage(value);
  if (!message) return { action: "ack", reason: "INVALID_MESSAGE", processedRows: 0, failedRows: 0 };

  const tenant: TenantContext = { orgId: message.orgId, userId: message.userId, role: "member" };
  let failedRows = 0;

  try {
    await requireOrderImportMembership(tenant, context.membershipChecker);
    await context.store.assertImportBelongsToTenant(tenant, message.importId);
    for (const row of message.rows) {
      await context.store.recordRowFailed(
        tenant,
        message.importId,
        { rowNumber: row.rowNumber, reason: "dead-letter-queue: retries exhausted" },
        false,
      );
      failedRows++;
    }
    return { action: "ack", processedRows: 0, failedRows };
  } catch (error) {
    const permanent = isPermanent(error);
    return {
      action: permanent ? "ack" : "retry",
      reason: safeOrderImportFailureReason(error instanceof Error ? error.message : "Unable to record dead-letter failure."),
      processedRows: 0,
      failedRows,
    };
  }
}

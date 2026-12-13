// Step 20: cancellation stops QUEUED WORK at its next run-time check (authority at run time, book 20.14).
// Queued work (order imports, events, reports) re-checks CURRENT company billing right before acting; a queued
// snapshot is NEVER trusted. If the company cancelled / lost the plan it had when queued, work stops; nothing
// finishes "on a plan the company no longer has". Run-time check uses fresh Neon read inside forTenant + RLS.
import type { TenantContext } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import type { OrderImportRouter } from "../orders/order-import-store.js";
import { readCompanyBilling, readPlan } from "./company-billing.js";
import type { BillingStatus, PlanName } from "./plans.js";

export class PlanInactiveError extends Error {
  constructor(public orgId: string, public reason: string) { super(`PLAN_INACTIVE: ${reason}`); this.name = "PlanInactiveError"; }
}

export interface PlanSnapshot { plan: PlanName; billingStatus: BillingStatus; }

/** Read current plan snapshot (fresh). `router` shapes differ between call sites; both expose forTenant. */
async function snapshot(router: Pick<TenantRouter, "forTenant"> | OrderImportRouter, ctx: TenantContext): Promise<PlanSnapshot> {
  return router.forTenant(ctx, async (db) => {
    const billing = await readCompanyBilling(db, ctx.orgId);
    const plan = await readPlan(db, billing.plan);
    return { plan: plan.plan, billingStatus: billing.billingStatus };
  });
}

export interface QueuedWorkGate {
  /** What plan(s) the queued work requires; default any non-cancelled. */
  requireNotCancelled?: boolean;     // default true
  requirePaidPlan?: boolean;         // stop if company no longer paid
  minimumPlan?: PlanName;            // e.g. 'pro'/'team' queued work
}

function planRank(p: PlanName): number { return p === "team" ? 2 : p === "pro" ? 1 : 0; }

/**
 * Run-time check for queued work. Returns null if OK, else a PlanInactiveError describing why to stop.
 * CANCELLATION stops queued work at next run-time check.
 */
export async function checkQueuedWorkPlan(
  router: Pick<TenantRouter, "forTenant"> | OrderImportRouter,
  ctx: TenantContext,
  gate: QueuedWorkGate = {},
): Promise<PlanInactiveError | null> {
  let snap: PlanSnapshot;
  try { snap = await snapshot(router, ctx); }
  catch { return new PlanInactiveError(ctx.orgId, "could not re-read current plan; stopping (fail closed)"); }
  if ((gate.requireNotCancelled ?? true) && snap.billingStatus === "canceled") {
    return new PlanInactiveError(ctx.orgId, "company cancellation is active; queued work stopped at run-time check");
  }
  if (gate.requirePaidPlan && snap.plan === "free") {
    return new PlanInactiveError(ctx.orgId, "company no longer has a paid plan; queued work stopped at run-time check");
  }
  if (gate.minimumPlan && planRank(snap.plan) < planRank(gate.minimumPlan)) {
    return new PlanInactiveError(ctx.orgId, `company plan ${snap.plan} no longer meets minimum ${gate.minimumPlan}; queued work stopped`);
  }
  return null;
}

/** Throwing variant. */
export async function assertQueuedWorkPlan(router: Pick<TenantRouter, "forTenant"> | OrderImportRouter, ctx: TenantContext, gate: QueuedWorkGate = {}): Promise<void> {
  const err = await checkQueuedWorkPlan(router, ctx, gate);
  if (err) throw err;
}

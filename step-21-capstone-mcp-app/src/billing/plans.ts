// Step 20: plans. Three plans (free/pro/team) with per-plan MONTHLY LIMITS stored in Neon (`plans` table,
// migration 0011). The source of truth is Neon; FALLBACK_PLANS mirrors the seed for tests / fail-closed
// behaviour when the row is missing. Per company, `company_billing.plan` says which plan; default 'free'.
// Plan check runs on EVERY tool call server-side; usage is metered per company in the UsageMeter Durable
// Object named `org:<orgId>`. Usage period = UTC calendar month; limit unit = "usage unit" (1 per tool call
// + extra weight for heavy tools, see usageUnits()). monthly_limit NULL = unlimited.

export const PLAN_NAMES = ["free", "pro", "team"] as const;
export type PlanName = (typeof PLAN_NAMES)[number];
export const DEFAULT_PLAN: PlanName = "free";

export const BILLING_STATUSES = ["active", "past_due", "canceled"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];
export const DEFAULT_BILLING_STATUS: BillingStatus = "active";

export interface Plan {
  plan: PlanName;
  name: string;
  /** Monthly usage-unit limit per company; null = unlimited. */
  monthlyLimit: number | null;
  priceMonthlyCents: number;
  /** Stripe test-mode price id; NOT a secret; null for free. */
  stripePriceId: string | null;
}

/** Mirrors the migration seed. Used when Neon has no row AND as a safe default in tests. */
export const FALLBACK_PLANS: Record<PlanName, Plan> = {
  free: { plan: "free", name: "Free", monthlyLimit: 100, priceMonthlyCents: 0, stripePriceId: null },
  pro: { plan: "pro", name: "Pro", monthlyLimit: 10000, priceMonthlyCents: 2000, stripePriceId: null },
  team: { plan: "team", name: "Team", monthlyLimit: 100000, priceMonthlyCents: 9900, stripePriceId: null },
};

export function isPlanName(v: unknown): v is PlanName {
  return typeof v === "string" && (PLAN_NAMES as readonly string[]).includes(v);
}

/** Unknown / missing plan -> fail closed to free. */
export function normalizePlan(v: unknown): PlanName {
  return isPlanName(v) ? v : DEFAULT_PLAN;
}

export function isBillingStatus(v: unknown): v is BillingStatus {
  return typeof v === "string" && (BILLING_STATUSES as readonly string[]).includes(v);
}

/** Tool-call gate uses PLAN + USAGE; cancellation drops a company to `free`, which still allows calls.
 *  (Queued/paid work additionally re-checks `billing_status`; see queued-work.ts.) */
export function planAllowsToolCalls(_status: BillingStatus): boolean {
  return true;
}

/** Owner/admin only for billing actions. Better Auth stores roles as trimmed comma-separated string. */
export function isOwnerOrAdmin(role: string): boolean {
  return role.split(",").map((r) => r.trim().toLowerCase()).some((r) => r === "owner" || r === "admin");
}

export function isPaidPlan(plan: PlanName): boolean {
  return plan !== "free";
}

// ------------------------------------------------------------ usage periods ----
/** UTC calendar month key `YYYY-MM`. */
export function usagePeriod(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/** First instant of next UTC month (when usage resets). */
export function usageResetAtMs(nowMs: number = Date.now()): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
}

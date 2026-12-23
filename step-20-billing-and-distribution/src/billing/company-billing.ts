// Step 20: per-company billing state in Neon. Reads/writes run inside forTenant (RLS + app.tenant_id per
// transaction, set with the step-6 helper). org_id ALWAYS comes from the verified tenant (or from our own
// stored record + narrow lookup in the Stripe webhook), NEVER from tool input or event metadata.
import type { TxQueryable } from "../sales/db.js";
import type { TenantContext } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import {
  DEFAULT_BILLING_STATUS, DEFAULT_PLAN, FALLBACK_PLANS, isBillingStatus, normalizePlan,
  type BillingStatus, type Plan, type PlanName,
} from "./plans.js";

export interface CompanyBilling {
  orgId: string;
  plan: PlanName;
  billingStatus: BillingStatus;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripeCheckoutSessionId: string | null;
  lastStripeEventCreated: number;    // unix seconds; out-of-order guard
  lastStripeEventId: string | null;
  planChangedAt: string | null;
}

export const DEFAULT_COMPANY_BILLING = (orgId: string): CompanyBilling => ({
  orgId,
  plan: DEFAULT_PLAN,
  billingStatus: DEFAULT_BILLING_STATUS,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  stripeCheckoutSessionId: null,
  lastStripeEventCreated: 0,
  lastStripeEventId: null,
  planChangedAt: null,
});

function num(v: unknown): number { const n = Number(v); return Number.isFinite(n) ? n : 0; }

function rowToCompanyBilling(orgId: string, r: Record<string, unknown> | undefined): CompanyBilling {
  if (!r) return DEFAULT_COMPANY_BILLING(orgId);
  return {
    orgId,
    plan: normalizePlan(r.plan),
    billingStatus: isBillingStatus(r.billing_status) ? r.billing_status : DEFAULT_BILLING_STATUS,
    stripeCustomerId: r.stripe_customer_id == null ? null : String(r.stripe_customer_id),
    stripeSubscriptionId: r.stripe_subscription_id == null ? null : String(r.stripe_subscription_id),
    stripeCheckoutSessionId: r.stripe_checkout_session_id == null ? null : String(r.stripe_checkout_session_id),
    lastStripeEventCreated: num(r.last_stripe_event_created),
    lastStripeEventId: r.last_stripe_event_id == null ? null : String(r.last_stripe_event_id),
    planChangedAt: r.plan_changed_at == null ? null : String(r.plan_changed_at),
  };
}

/** Read a `plans` row. Unknown/missing plan -> fallback (fail closed to free). Never throws on unknown name. */
export async function readPlan(db: TxQueryable, planName: string): Promise<Plan> {
  const name = normalizePlan(planName);
  try {
    const res = await db.query(`SELECT plan, name, monthly_limit, price_monthly_cents, stripe_price_id FROM plans WHERE plan=$1`, [name]);
    const r = res.rows[0] as Record<string, unknown> | undefined;
    if (!r) return FALLBACK_PLANS[name];
    return {
      plan: name,
      name: r.name == null ? FALLBACK_PLANS[name].name : String(r.name),
      monthlyLimit: r.monthly_limit == null ? null : num(r.monthly_limit),
      priceMonthlyCents: num(r.price_monthly_cents),
      stripePriceId: r.stripe_price_id == null ? null : String(r.stripe_price_id),
    };
  } catch {
    return FALLBACK_PLANS[name]; // table missing / read error -> safe fallback, never leaks row data
  }
}

/** Read per-company billing inside an open tenant transaction. */
export async function readCompanyBilling(db: TxQueryable, orgId: string): Promise<CompanyBilling> {
  try {
    const res = await db.query(
      `SELECT org_id, plan, billing_status, stripe_customer_id, stripe_subscription_id, stripe_checkout_session_id,
              last_stripe_event_created, last_stripe_event_id, plan_changed_at
         FROM company_billing WHERE org_id=$1`,
      [orgId],
    );
    return rowToCompanyBilling(orgId, res.rows[0] as Record<string, unknown> | undefined);
  } catch {
    return DEFAULT_COMPANY_BILLING(orgId); // no table / no row -> free + active; still plan-checked
  }
}

/** Convenience: read billing + plan together in ONE tenant transaction. */
export async function readCompanyPlan(router: TenantRouter, ctx: Pick<TenantContext, "orgId" | "userId" | "role">): Promise<{ billing: CompanyBilling; plan: Plan }> {
  return router.forTenant(ctx, async (db) => {
    const billing = await readCompanyBilling(db, ctx.orgId);
    const plan = await readPlan(db, billing.plan);
    return { billing, plan };
  });
}

/** Narrow read for queued work / run-time re-checks. Never trusts queued snapshot. */
export async function readCompanyPlanFresh(router: TenantRouter, ctx: Pick<TenantContext, "orgId" | "userId" | "role">): Promise<{ billing: CompanyBilling; plan: Plan }> {
  return readCompanyPlan(router, ctx);
}

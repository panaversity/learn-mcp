import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { getCompanyUsageStub } from "./company-usage";
import { forTenant } from "./db";
import type { TenantContext } from "./tenant";

export const PLANS = ["free", "pro", "team"] as const;
export type Plan = (typeof PLANS)[number];

// Each plan's monthly tool-call allowance - every tool call counts
// toward it, not just writes, since the load this limit protects
// against (Cloudflare/Neon costs) is the same for a read as a write.
// Priced and sized to comfortably cover this server's own costs at
// each tier, not just picked round numbers.
export const PLAN_LIMITS: Record<Plan, number> = { free: 100, pro: 2000, team: 10000 };
export const PLAN_PRICE_USD: Record<Plan, number> = { free: 0, pro: 29, team: 99 };

export interface BillingInfo {
  plan: Plan;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}

const DEFAULT_BILLING: BillingInfo = { plan: "free", stripeCustomerId: null, stripeSubscriptionId: null };

function billingCacheKey(orgId: string): string {
  return `org:${orgId}:billing`;
}

// Called inside forTenant, so app.tenant_id is already set and row-level
// security backstops it, same as readCompanySettings - a company with
// no row yet reads back as the free plan without needing a
// provisioning step.
export async function readBillingInfo(client: Client, orgId: string): Promise<BillingInfo> {
  const result = await client.query<{
    plan: Plan;
    stripe_customer_id: string | null;
    stripe_subscription_id: string | null;
  }>("select plan, stripe_customer_id, stripe_subscription_id from company_settings where org_id = $1", [orgId]);
  const row = result.rows[0];
  return row
    ? { plan: row.plan, stripeCustomerId: row.stripe_customer_id, stripeSubscriptionId: row.stripe_subscription_id }
    : DEFAULT_BILLING;
}

// Called by the Stripe webhook's checkout.session.completed /
// customer.subscription.updated handlers - always a full, explicit
// state (never a partial patch), since a plan change is never "change
// just this one field" in practice: it's "this company is now on this
// plan, through this subscription."
export async function upgradeCompanyPlan(
  client: Client,
  orgId: string,
  plan: Plan,
  stripeCustomerId: string,
  stripeSubscriptionId: string,
): Promise<void> {
  await client.query(
    `insert into company_settings (org_id, plan, stripe_customer_id, stripe_subscription_id, updated_at)
     values ($1, $2, $3, $4, now())
     on conflict (org_id) do update set
       plan = $2, stripe_customer_id = $3, stripe_subscription_id = $4, updated_at = now()`,
    [orgId, plan, stripeCustomerId, stripeSubscriptionId],
  );
}

// Called by the webhook's customer.subscription.deleted handler. Keeps
// stripe_customer_id (so a later re-subscribe reuses the same Stripe
// customer instead of creating a duplicate) but clears the
// subscription id, since there's no active one any more.
export async function downgradeToFree(client: Client, orgId: string): Promise<void> {
  await client.query(
    "update company_settings set plan = 'free', stripe_subscription_id = null, updated_at = now() where org_id = $1",
    [orgId],
  );
}

export function clearBillingCache(orgId: string): Promise<void> {
  return env.SETTINGS_CACHE.delete(billingCacheKey(orgId));
}

export interface PlanGateResult {
  allowed: boolean;
  plan: Plan;
  used: number;
  limit: number;
}

// The one place every tool call's plan and usage are checked - called
// once per request from fetch() (src/index.ts), before any tool
// handler runs, so a future tool can't accidentally skip this the way
// it could if every handler had to remember its own copy of this
// check. Usage is recorded (not just read) here too: a call that's
// about to be refused still counts against the period it was attempted
// in, so a company can't dodge metering by retrying a call the limit
// already caught.
export async function checkPlanAndUsage(ctx: TenantContext): Promise<PlanGateResult> {
  const cacheKey = billingCacheKey(ctx.orgId);
  const cached = await env.SETTINGS_CACHE.get(cacheKey);
  const billing = cached
    ? (JSON.parse(cached) as BillingInfo)
    : await forTenant(ctx, async (client) => {
        const fresh = await readBillingInfo(client, ctx.orgId);
        await env.SETTINGS_CACHE.put(cacheKey, JSON.stringify(fresh), { expirationTtl: 300 });
        return fresh;
      });
  const usage = await getCompanyUsageStub(ctx).recordCall();
  const limit = PLAN_LIMITS[billing.plan];
  return { allowed: usage.count <= limit, plan: billing.plan, used: usage.count, limit };
}

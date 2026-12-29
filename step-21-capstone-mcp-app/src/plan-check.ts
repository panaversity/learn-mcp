import { forTenant } from "./postgres";

export type PlanTier = "free" | "pro" | "team";

export const PLAN_RANK: Record<PlanTier, number> = { free: 0, pro: 1, team: 2 };

export function isPlanTier(value: string): value is PlanTier {
  return value === "free" || value === "pro" || value === "team";
}

export async function getEffectivePlanId(orgId: string, databaseUrl: string | undefined): Promise<PlanTier> {
  if (!databaseUrl) return "free";
  return forTenant({ orgId }, databaseUrl, async (client) => {
    const result = await client.query<{ plan_id: string }>(
      "SELECT plan_id FROM public.company_plans WHERE org_id = $1",
      [orgId]
    );
    const planId = result.rows[0]?.plan_id ?? "free";
    return isPlanTier(planId) ? planId : "free";
  });
}

/**
 * Workflows and queue consumers call this immediately before consequential
 * work. Database errors propagate so a transient outage retries instead of
 * looking like a plan downgrade; an absent row is the free plan.
 */
export async function planStillAllowsWork(input: {
  orgId: string;
  databaseUrl: string | undefined;
  minimumPlan: string;
}): Promise<boolean> {
  if (!isPlanTier(input.minimumPlan)) return false;
  const current = await getEffectivePlanId(input.orgId, input.databaseUrl);
  return PLAN_RANK[current] >= PLAN_RANK[input.minimumPlan];
}

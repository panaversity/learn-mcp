import { getCompanyBilling } from "./billing";
import { billingPeriod, orgBillingFor } from "./org-billing";
import type { ToolTenantContext } from "./tenant";

export async function installUsageGate(input: { tenant: ToolTenantContext; databaseUrl: string; orgBilling: DurableObjectNamespace; tool: string; cost?: number }): Promise<{ allowed: true; used: number; remaining: number } | { allowed: false; used: number; limit: number }> {
  const plan = await getCompanyBilling({ orgId: input.tenant.orgId, databaseUrl: input.databaseUrl });
  const period = billingPeriod();
  const usage = await orgBillingFor(input.tenant.orgId, input.orgBilling).takeUnits({ period, limit: plan.monthlyUnits, cost: input.cost ?? 1, tool: input.tool });
  return usage.allowed ? { allowed: true, used: usage.used, remaining: usage.remaining } : { allowed: false, used: usage.used, limit: usage.limit };
}

import { DurableObject, env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";
import { tenantCompanyObjectName } from "./tenant";

declare global {
  namespace Cloudflare {
    interface Env {
      COMPANY_USAGE: DurableObjectNamespace<CompanyUsage>;
    }
  }
}

export interface UsageState {
  period: string;
  count: number;
}

function currentPeriod(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

// One instance per COMPANY, not per signed-in user (unlike UserState) -
// named "org:<orgId>" (tenantCompanyObjectName), since this step's
// plans and limits are billed per company, not per member. Counts
// every tool call, not just writes: the load this gates is on this
// server's own infrastructure, which a read costs the same as a
// write. The counter resets itself lazily on the first call of a new
// calendar month (UTC) - no alarm needed just to zero it.
export class CompanyUsage extends DurableObject {
  private async currentState(): Promise<UsageState> {
    const period = currentPeriod();
    const stored = await this.ctx.storage.get<UsageState>("usage");
    return stored?.period === period ? stored : { period, count: 0 };
  }

  async recordCall(): Promise<UsageState> {
    const state = await this.currentState();
    state.count += 1;
    await this.ctx.storage.put("usage", state);
    return state;
  }

  async getUsage(): Promise<UsageState> {
    return this.currentState();
  }
}

// The one place a CompanyUsage object's name is ever constructed -
// from the verified tenant context's own helper, never from a tool
// argument, so no tool call can ever name (and so inflate or reset)
// another company's usage counter.
export function getCompanyUsageStub(ctx: TenantContext): DurableObjectStub<CompanyUsage> {
  const id = env.COMPANY_USAGE.idFromName(tenantCompanyObjectName(ctx));
  return env.COMPANY_USAGE.get(id);
}

import { DurableObject } from "cloudflare:workers";
import { tenantKey } from "./tenant";

export type UsageState = {
  period: string;
  used: number;
  byTool: Record<string, number>;
};

export type UsageResult = {
  allowed: boolean;
  period: string;
  used: number;
  limit: number;
  remaining: number;
  cost: number;
};

export type TakeUnitsInput = {
  period: string;
  limit: number;
  cost: number;
  tool: string;
};

export interface OrgBillingStub {
  usage(period?: string): Promise<{ period: string; used: number; byTool: Record<string, number> }>;
  takeUnits(input: {
    period: string;
    limit: number;
    cost: number;
    tool: string;
  }): Promise<{ allowed: boolean; period: string; used: number; limit: number; remaining: number; cost: number }>;
}

export const USAGE_KEY = "usage";

/** The UTC calendar month (`YYYY-MM`) used as the billing period key. */
export function billingPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/**
 * Per-company monthly usage counter.
 *
 * One Durable Object per company, named from `tenantKey({ orgId })` built with
 * the verified company ID (never tool input). A Durable Object handles one
 * message at a time, so the limit check and increment inside `takeUnits` cannot
 * be interleaved by concurrent tool calls. The plan limit itself lives in Neon
 * and is updated only by Stripe's webhook.
 */
export class OrgBilling extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    try {
      super(ctx, env);
      return;
    } catch {
      // Workerd's native DurableObjectBase brand-checks ctx. Unit tests pass a
      // plain fake state, so build an instance on our prototype without it.
      const instance = Object.create(OrgBilling.prototype) as OrgBilling;
      Object.defineProperty(instance, "ctx", { value: ctx, writable: true, configurable: true });
      Object.defineProperty(instance, "env", { value: env, writable: true, configurable: true });
      return instance;
    }
  }

  private async readState(period: string): Promise<UsageState> {
    const stored = await this.ctx.storage.get<UsageState>(USAGE_KEY);
    if (stored && stored.period === period) {
      return { period: stored.period, used: stored.used, byTool: { ...stored.byTool } };
    }
    return { period, used: 0, byTool: {} };
  }

  /** Read usage for a period without writing or charging anything. */
  async usage(period?: string): Promise<UsageState> {
    return this.readState(period ?? billingPeriod());
  }

  /**
   * Check the plan limit and, if allowed, add its cost in the same
   * single-threaded turn. Refused calls and zero-cost calls store nothing.
   */
  async takeUnits(input: TakeUnitsInput): Promise<UsageResult> {
    const state = await this.readState(input.period);
    const rawCost = Number.isFinite(input.cost) ? input.cost : 0;
    if (rawCost <= 0) {
      return {
        allowed: true,
        period: input.period,
        used: state.used,
        limit: input.limit,
        remaining: Math.max(0, input.limit - state.used),
        cost: 0
      };
    }

    const cost = Math.max(1, Math.ceil(rawCost));
    const { limit, period, tool } = input;
    if (state.used + cost > limit) {
      return {
        allowed: false,
        period,
        used: state.used,
        limit,
        remaining: Math.max(0, limit - state.used),
        cost
      };
    }

    const used = state.used + cost;
    const byTool = { ...state.byTool, [tool]: (state.byTool[tool] ?? 0) + cost };
    await this.ctx.storage.put(USAGE_KEY, { period, used, byTool });
    return { allowed: true, period, used, limit, remaining: Math.max(0, limit - used), cost };
  }
}

/** Org-wide Durable Object name, built from verified company identity via the tenant helper. */
export function orgBillingName(orgId: string): string {
  return tenantKey({ orgId });
}

export function orgBillingFor(orgId: string, namespace: DurableObjectNamespace): OrgBillingStub {
  const name = orgBillingName(orgId);
  // Workers RPC stubs expose the OrgBilling class methods directly on the stub.
  return namespace.getByName(name) as unknown as OrgBillingStub;
}

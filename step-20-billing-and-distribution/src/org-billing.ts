import { DurableObject } from "cloudflare:workers";
import { tenantKey } from "./tenant";

/**
 * Per-company monthly usage counter.
 *
 * One Durable Object per company, named `org:<orgId>` from the verified token
 * (never from tool input). A Durable Object handles one message at a time, so
 * concurrent tool calls cannot overrun the monthly unit allowance: the check
 * and the increment happen together inside `takeUnits`.
 *
 * Usage is a rolling calendar month in UTC, stored in the object's SQLite
 * storage; it is not the business source of truth (the company's plan lives in
 * Neon and is set only by Stripe's webhook).
 */

export type UsageState = {
  period: string;
  used: number;
  byTool: Record<string, number>;
};

export type UsageResult =
  | { allowed: true; period: string; used: number; limit: number; remaining: number; cost: number }
  | { allowed: false; period: string; used: number; limit: number; remaining: 0; cost: number };

const USAGE_KEY = "usage";

/** The UTC calendar month, `YYYY-MM`, used as the billing period key. */
export function billingPeriod(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * Unit cost of one tool call. Billing tools are free so a company at its limit
 * can still inspect its plan and open checkout. Heavy actions cost more:
 * AI search 2, a sales report 25, and an import 1 plus 1 per 1,000 rows.
 */
export function toolUnitCost(name: string, args: unknown): number {
  if (name === "get_my_plan" || name === "upgrade_plan") return 0;
  if (name === "answer_business_question" || name === "search_sales_policy" || name === "compare_designs") return 2;
  if (name === "start_sales_report" || name === "generate_sales_report") return 25;
  if (name === "bulk_import_orders") {
    const rows = (args as { rows?: unknown } | undefined)?.rows;
    const count = Array.isArray(rows) ? rows.length : 0;
    return 1 + Math.ceil(count / 1000);
  }
  return 1;
}

export class OrgBilling extends DurableObject<Env> {
  private async readState(period: string): Promise<UsageState> {
    const stored = await this.ctx.storage.get<UsageState>(USAGE_KEY);
    if (stored && stored.period === period) return stored;
    return { period, used: 0, byTool: {} };
  }

  /** Read this company's usage for a period without changing it. */
  async usage(period: string): Promise<UsageState> {
    return this.readState(period);
  }

  /**
   * Check the plan limit and, if it allows the call, add its cost in the same
   * single-threaded turn. Refused calls do not consume units.
   */
  async takeUnits(options: {
    period: string;
    limit: number;
    cost: number;
    tool: string;
  }): Promise<UsageResult> {
    const { period, limit, cost, tool } = options;
    const state = await this.readState(period);
    const remaining = Math.max(0, limit - state.used);
    if (state.used + cost > limit) {
      return { allowed: false, period, used: state.used, limit, remaining: 0, cost };
    }
    const next: UsageState = {
      period,
      used: state.used + cost,
      byTool: { ...state.byTool, [tool]: (state.byTool[tool] ?? 0) + cost }
    };
    await this.ctx.storage.put(USAGE_KEY, next);
    return { allowed: true, period, used: next.used, limit, remaining: Math.max(0, limit - next.used), cost };
  }
}

/** Org-wide Durable Object name, built from verified identity via the tenant helper. */
export function orgBillingName(orgId: string): string {
  return tenantKey({ orgId });
}

export function orgBillingFor(
  orgId: string,
  namespace: DurableObjectNamespace
): DurableObjectStub<OrgBilling> {
  return namespace.getByName(orgBillingName(orgId)) as DurableObjectStub<OrgBilling>;
}

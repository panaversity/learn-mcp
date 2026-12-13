// Step 20: per-company usage metering in a Durable Object NAMED `org:<orgId>` (company only; NOT per user).
// Strongly consistent + single-threaded per object: concurrent calls are serialized, and the check + increment
// happen inside blockConcurrencyWhile in ONE method, so N concurrent calls can never both pass a limit of k.
// Nothing here is a business database; Neon holds the plan + limits; this object holds only a counter per month.
// Names are built from the VERIFIED company id by tenantOrgObjectName(); never from tool input.
import { DurableObject } from "cloudflare:workers";

const USAGE_PREFIX = "usage:";   // key: usage:<YYYY-MM> -> number (units used this month)

/** Decision returned by consume(); `period`,`used`,`limit`,`units`,`remaining` let callers build clear messages. */
export interface UsageDecision {
  allowed: boolean;
  period: string;
  units: number;
  used: number;           // count AFTER this call's units were added (when allowed); current count when rejected
  remaining: number;      // units left in this period after this decision; Infinity-safe -> large number when unlimited
  limit: number | null;   // null = unlimited
  reason?: "over_limit";
}

export interface UsageSnapshot {
  period: string;
  used: number;
  limit: number | null;
  remaining: number;
}

/** Validate + clamp units: integer >= 0; a call always reserves at least its base units when checked. */
function cleanUnits(units: number): number {
  if (!Number.isFinite(units)) return 1;
  return Math.max(0, Math.floor(units));
}

export function remainingFor(used: number, limit: number | null): number {
  if (limit === null) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, limit - used);
}

export class UsageMeter extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
  }

  /**
   * ATOMIC check + reserve. Inside blockConcurrencyWhile, so one-at-a-time per `org:<orgId>` object.
   * If `used + units > limit` -> NOT allowed, count UNCHANGED (nothing reserved); else used += units.
   * `limit === null` -> always allowed (unlimited). period = UTC calendar month key, caller-provided (`usagePeriod()`).
   */
  async consume(period: string, units: number, limit: number | null, _nowMs?: number): Promise<UsageDecision> {
    const u = cleanUnits(units);
    const key = USAGE_PREFIX + period;
    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<number>(key)) ?? 0;
      const cap = limit === null ? null : Math.max(0, Math.floor(limit));
      const wouldBe = prev + u;
      const allowed = cap === null || wouldBe <= cap;
      if (!allowed) {
        return { allowed: false, period, units: u, used: prev, remaining: remainingFor(prev, cap), limit: cap, reason: "over_limit" as const };
      }
      await this.ctx.storage.put(key, wouldBe);
      return { allowed: true, period, units: u, used: wouldBe, remaining: remainingFor(wouldBe, cap), limit: cap };
    });
  }

  /** Release previously reserved units (e.g. a tool failed, or a confirmation was re-issued). Never below 0. */
  async release(period: string, units: number): Promise<number> {
    const u = cleanUnits(units);
    const key = USAGE_PREFIX + period;
    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<number>(key)) ?? 0;
      const next = Math.max(0, prev - u);
      await this.ctx.storage.put(key, next);
      return next;
    });
  }

  /** Read-only snapshot for `get_my_plan`. */
  async peek(period: string, limit: number | null): Promise<UsageSnapshot> {
    const used = (await this.ctx.storage.get<number>(USAGE_PREFIX + period)) ?? 0;
    const cap = limit === null ? null : Math.max(0, Math.floor(limit));
    return { period, used, limit: cap, remaining: remainingFor(used, cap) };
  }
}

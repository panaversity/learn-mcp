/**
 * Step 20: usage metering, per company, in a Durable Object.
 *
 * A plan's monthly allowance is a number the server must never overshoot, which
 * makes it a counting problem: two tool calls that arrive at the same moment must
 * not both read "99 used" and both continue. Cloudflare gives that exactness with
 * a Durable Object: every request for the name `org:<orgId>` reaches the same
 * single instance, so its read-and-increment is serialised by construction.
 *
 * Two rules keep it tenant-safe:
 *
 * 1. The object's name is built from the verified company id only (`org:<orgId>`),
 *    never from tool input, so one company's usage can never be counted against
 *    another.
 * 2. The object stores a counter, not a business record. The plan itself lives in
 *    Neon (`public.org_plans`), and the counter carries the period it belongs to,
 *    so a new month starts at zero without a cron job.
 */

/** Which month a counter belongs to. `2026-12`, in UTC, like a billing period. */
export function usagePeriod(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

/** What the object stores: one month's count. */
export type UsageCounter = { period: string; used: number };

export type UsageDecision = {
  /** May this call run? */
  allowed: boolean;
  period: string;
  /** Calls used in this period, counting this one when `allowed`. */
  used: number;
  limit: number;
  remaining: number;
};

/**
 * The whole allowance rule, as one pure function.
 *
 * `limit` comes from the plan, which is read from Neon by the caller; the
 * object itself never decides what a plan allows, it only counts. A counter
 * from another month is ignored rather than carried over.
 */
export function decideUsage(
  counter: UsageCounter | null,
  period: string,
  limit: number,
): { next: UsageCounter; decision: UsageDecision } {
  const used = counter && counter.period === period ? counter.used : 0;

  if (used >= limit) {
    return {
      next: { period, used },
      decision: { allowed: false, period, used, limit, remaining: 0 },
    };
  }

  const next = { period, used: used + 1 };
  return {
    next,
    decision: { allowed: true, period, used: next.used, limit, remaining: limit - next.used },
  };
}

/** A reading made without spending a call, for `get_my_plan`. */
export function readUsage(
  counter: UsageCounter | null,
  period: string,
  limit: number,
): UsageDecision {
  const used = counter && counter.period === period ? counter.used : 0;
  return {
    allowed: used < limit,
    period,
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
}

/** The name of a company's meter. The company comes from the verified token. */
export function companyObjectName(orgId: string): string {
  return `org:${orgId}`;
}

export class UsageMeterSetupError extends Error {}

// ---------------------------------------------------------------------------
// The object itself
// ---------------------------------------------------------------------------

const USAGE_KEY = "usage";

type RequestBody =
  | { op: "take"; period: string; limit: number }
  | { op: "read"; period: string; limit: number };

/**
 * One object per company. All of a company's tool calls reach this instance, so
 * the read-then-write in `decideUsage` cannot interleave with another call.
 */
export class UsageMeter implements DurableObject {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    let body: RequestBody;
    try {
      body = (await request.json()) as RequestBody;
    } catch {
      return Response.json({ error: "Expected a JSON request body." }, { status: 400 });
    }

    if (!body || typeof body.period !== "string" || typeof body.limit !== "number") {
      return Response.json({ error: "Expected a period and a limit." }, { status: 400 });
    }

    const counter = (await this.ctx.storage.get<UsageCounter>(USAGE_KEY)) ?? null;

    if (body.op === "take") {
      const { next, decision } = decideUsage(counter, body.period, body.limit);
      // Only a call that ran is counted, so a refusal does not push the company
      // further over its limit.
      if (decision.allowed) await this.ctx.storage.put(USAGE_KEY, next);
      return Response.json(decision);
    }

    if (body.op === "read") {
      return Response.json(readUsage(counter, body.period, body.limit));
    }

    return Response.json({ error: "Unknown operation." }, { status: 400 });
  }
}

// ---------------------------------------------------------------------------
// The client the server uses
// ---------------------------------------------------------------------------

/** What the plan check needs from the meter. Tests use an in-memory version. */
export type UsageMeterClient = {
  take(period: string, limit: number): Promise<UsageDecision>;
  read(period: string, limit: number): Promise<UsageDecision>;
};

async function call(stub: DurableObjectStub, body: RequestBody): Promise<UsageDecision> {
  const response = await stub.fetch("https://usage-meter.internal/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `The usage meter answered ${response.status}.`);
  }

  return (await response.json()) as UsageDecision;
}

/**
 * This company's meter, for this request only. The name is derived here from the
 * verified company id; no tool passes a name.
 */
export function getUsageMeter(
  env: { USAGE_METER?: DurableObjectNamespace },
  orgId: string,
): UsageMeterClient {
  const namespace = env.USAGE_METER;

  if (!namespace) {
    throw new UsageMeterSetupError(
      "USAGE_METER is not bound. Add the `USAGE_METER` durable object binding and a `v2` migration (`new_sqlite_classes: [\"UsageMeter\"]`) to wrangler.jsonc and deploy again.",
    );
  }

  const stub = namespace.get(namespace.idFromName(companyObjectName(orgId)));

  return {
    take: (period, limit) => call(stub, { op: "take", period, limit }),
    read: (period, limit) => call(stub, { op: "read", period, limit }),
  };
}

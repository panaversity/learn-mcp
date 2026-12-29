import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export type DraftLine = { productId: string; quantity: number };

export type DraftPurchaseOrder = {
  draftId: string;
  supplierId: string | null;
  lines: DraftLine[];
  updatedAt: number;
};

export type CreatedPurchaseOrder = {
  poId: string;
  supplierId: string;
  lineCount: number;
  totalAmount: number;
  createdAt: string;
};

export type UserEvent = { eventId: string; name: string; payload: Record<string, unknown>; createdAt: string };

export type BeginSubmitResult =
  | { status: "empty" }
  | { status: "already_submitted"; order: CreatedPurchaseOrder }
  | { status: "in_progress" }
  | { status: "ready"; draft: DraftPurchaseOrder };

export type RateLimitState = { windowStart: number; count: number };

export type RateLimitResult =
  | { allowed: true; remaining: number; resetAt: number }
  | { allowed: false; remaining: 0; retryAfterSeconds: number; resetAt: number };

export type WriteLimit = { allowed: true } | { allowed: false; message: string };

const DRAFT_KEY = "draft";
const SUBMITTING_KEY = "submitting";
const SUBMITTED_PREFIX = "submitted:";
const RATE_KEY = "rate";
const EVENT_KEY = "events";
export const WRITE_LIMIT_PER_MINUTE = 20;
export const AI_LIMIT_PER_MINUTE = 20;
const RATE_WINDOW_MS = 60_000;
// A draft nobody touched for a day is abandoned; the alarm deletes it.
const DRAFT_IDLE_MS = 24 * 60 * 60 * 1000;
// A submit marker older than this is treated as abandoned (the tool crashed
// mid-submit). Retrying is safe because the PO ID comes from the draft.
const STALE_SUBMIT_MS = 5 * 60 * 1000;

/**
 * Per-user state that must be strongly consistent: the purchase-order draft a
 * user builds over several tool calls, and their write-tool rate limit.
 *
 * One object per signed-in user. All requests for the same name reach the same
 * object, so two parallel calls cannot both read a stale draft or counter.
 */
export class UserState extends DurableObject<Env> {
  /** The name this object was reached by, for diagnostics and tests. */
  async objectName(): Promise<string | null> {
    return this.ctx.id.name ?? null;
  }

  /** Add a product to the draft PO, merging quantities for the same product. */
  async addToDraft(line: DraftLine, header: { supplierId?: string } = {}): Promise<DraftPurchaseOrder> {
    const current: DraftPurchaseOrder = (await this.viewDraft()) ?? {
      draftId: crypto.randomUUID(),
      supplierId: null,
      lines: [],
      updatedAt: 0
    };
    const lines = current.lines.map((item) => ({ ...item }));
    const existing = lines.findIndex((item) => item.productId === line.productId);
    if (existing === -1) {
      lines.push({ ...line });
    } else {
      lines[existing]!.quantity += line.quantity;
    }
    const next: DraftPurchaseOrder = {
      ...current,
      supplierId: header.supplierId ?? current.supplierId,
      lines,
      updatedAt: Date.now()
    };
    await this.ctx.storage.put(DRAFT_KEY, next);
    await this.ctx.storage.setAlarm(next.updatedAt + DRAFT_IDLE_MS);
    return next;
  }

  async viewDraft(): Promise<DraftPurchaseOrder | null> {
    return (await this.ctx.storage.get<DraftPurchaseOrder>(DRAFT_KEY)) ?? null;
  }

  async pushEvent(event: UserEvent): Promise<void> {
    const events = (await this.ctx.storage.get<UserEvent[]>(EVENT_KEY)) ?? [];
    if (!events.some((item) => item.eventId === event.eventId)) {
      events.unshift(event);
      await this.ctx.storage.put(EVENT_KEY, events.slice(0, 100));
    }
  }

  async recentEvents(limit = 25, after?: string): Promise<UserEvent[]> {
    const events = (await this.ctx.storage.get<UserEvent[]>(EVENT_KEY)) ?? [];
    return events.filter((item) => !after || item.createdAt > after).slice(0, Math.min(100, Math.max(1, limit)));
  }

  /** Discard the draft. Returns whether there was one. */
  async clearDraft(): Promise<boolean> {
    const had = (await this.ctx.storage.get(DRAFT_KEY)) !== undefined;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return had;
  }

  /**
   * Claim the draft for submission. The caller creates the PO and then calls
   * completeSubmit; if it fails it calls abortSubmit and the draft is kept.
   */
  async beginSubmit(): Promise<BeginSubmitResult> {
    const draft = await this.viewDraft();
    if (!draft) return { status: "empty" };

    const submitted = await this.ctx.storage.get<CreatedPurchaseOrder>(SUBMITTED_PREFIX + draft.draftId);
    if (submitted) return { status: "already_submitted", order: submitted };

    const submitting = await this.ctx.storage.get<number>(SUBMITTING_KEY);
    if (submitting !== undefined && Date.now() - submitting < STALE_SUBMIT_MS) {
      return { status: "in_progress" };
    }
    await this.ctx.storage.put(SUBMITTING_KEY, Date.now());
    return { status: "ready", draft };
  }

  /** Record the saved PO and drop the draft. Only call after Neon accepted it. */
  async completeSubmit(order: CreatedPurchaseOrder): Promise<void> {
    const draft = await this.viewDraft();
    if (draft) await this.ctx.storage.put(SUBMITTED_PREFIX + draft.draftId, order);
    await this.ctx.storage.delete([SUBMITTING_KEY, DRAFT_KEY]);
    await this.ctx.storage.deleteAlarm();
  }

  /** Release the submission claim after a failure, keeping the draft. */
  async abortSubmit(): Promise<void> {
    await this.ctx.storage.delete(SUBMITTING_KEY);
  }

  /**
   * Called by the runtime when the alarm fires, even if no request arrived and
   * the object had been evicted. Deletes a draft untouched for 24 hours, or
   * reschedules for the remaining time. Alarms run at least once, so this is
   * written to be safe to repeat.
   *
   * No person is behind an alarm: it runs under the object's own service
   * identity, and its least scope is this one object's storage - it can only
   * touch this user's expired draft, never another user's or the database.
   */
  async alarm(): Promise<void> {
    const draft = await this.viewDraft();
    if (!draft) return;
    const expiresAt = draft.updatedAt + DRAFT_IDLE_MS;
    if (Date.now() < expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }
    await this.ctx.storage.delete(DRAFT_KEY);
  }

  /**
   * Count one write against the per-minute limit and say whether it may run.
   * Calls for one object are handled one at a time, so two parallel writes
   * cannot both read the same count and slip past the limit.
   */
  async takeRateToken(bucket: "write" | "ai" = "write", now: number = Date.now()): Promise<RateLimitResult> {
    const limit = bucket === "ai" ? AI_LIMIT_PER_MINUTE : WRITE_LIMIT_PER_MINUTE;
    const storageKey = `${RATE_KEY}:${bucket}`;
    const stored = await this.ctx.storage.get<RateLimitState>(storageKey);
    const window: RateLimitState =
      !stored || now - stored.windowStart >= RATE_WINDOW_MS
        ? { windowStart: now, count: 0 }
        : stored;
    const resetAt = window.windowStart + RATE_WINDOW_MS;
    if (window.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        resetAt,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000))
      };
    }
    const next = { windowStart: window.windowStart, count: window.count + 1 };
    await this.ctx.storage.put(storageKey, next);
    return { allowed: true, remaining: limit - next.count, resetAt };
  }
}

/**
 * Get the signed-in user's object. The name comes only from the verified
 * tenant context (`org:<orgId>:user:<userId>:state`), never from tool input:
 * the model must not be able to address another user's object.
 */
export function userStateFor(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  namespace: DurableObjectNamespace
): DurableObjectStub<UserState> {
  return namespace.getByName(tenantObjectName(tenant)) as DurableObjectStub<UserState>;
}

/**
 * Take one token from the signed-in user's write limit. Write tools call this
 * first: on refusal they return the message, which tells the model what
 * happened and when a retry can succeed.
 */
export async function checkWriteLimit(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  namespace: DurableObjectNamespace
): Promise<WriteLimit> {
  const limit = await userStateFor(tenant, namespace).takeRateToken("write");
  if (limit.allowed) return { allowed: true };
  return {
    allowed: false,
    message: `RATE_LIMITED: this user has used all ${WRITE_LIMIT_PER_MINUTE} write-tool calls allowed in one minute. Try again in ${limit.retryAfterSeconds} second(s), after ${new Date(limit.resetAt).toISOString()}. Retrying sooner will not work; read-only tools still work.`
  };
}

/**
 * The limit for tools that call Workers AI (embeddings), in their own bucket so
 * a burst of searches cannot use up a user's write allowance or vice versa.
 */
export async function checkAiLimit(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  namespace: DurableObjectNamespace
): Promise<WriteLimit> {
  const limit = await userStateFor(tenant, namespace).takeRateToken("ai");
  if (limit.allowed) return { allowed: true };
  return {
    allowed: false,
    message: `RATE_LIMITED: this user has used all ${AI_LIMIT_PER_MINUTE} embedding-backed calls allowed in one minute. Try again in ${limit.retryAfterSeconds} second(s), after ${new Date(limit.resetAt).toISOString()}. Other tools still work.`
  };
}

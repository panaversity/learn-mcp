import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";
import type { CreatedOrder } from "./sales-tools";

export type DraftItem = { productId: string; quantity: number };

export type DraftOrder = {
  draftId: string;
  customerId: string | null;
  items: DraftItem[];
  updatedAt: number;
};

export type BeginSubmitResult =
  | { status: "empty" }
  | { status: "already_submitted"; order: CreatedOrder }
  | { status: "in_progress" }
  | { status: "ready"; draft: DraftOrder };

export type RateLimitState = { windowStart: number; count: number };

export type RateLimitResult =
  | { allowed: true; remaining: number; resetAt: number }
  | { allowed: false; remaining: 0; retryAfterSeconds: number; resetAt: number };

export type WriteLimit = { allowed: true } | { allowed: false; message: string };

const DRAFT_KEY = "draft";
const SUBMITTING_KEY = "submitting";
const SUBMITTED_PREFIX = "submitted:";
const RATE_KEY = "rate";
export const WRITE_LIMIT_PER_MINUTE = 20;
const RATE_WINDOW_MS = 60_000;
// A draft nobody touched for a day is abandoned; the alarm deletes it.
const DRAFT_IDLE_MS = 24 * 60 * 60 * 1000;
// A submit marker older than this is treated as abandoned (the tool crashed
// mid-submit). Retrying is safe because the order ID comes from the draft.
const STALE_SUBMIT_MS = 5 * 60 * 1000;

/**
 * Per-user state that must be strongly consistent: the draft order a user
 * builds over several tool calls, and their write-tool rate limit.
 *
 * One object per signed-in user. All requests for the same name reach the same
 * object, so two parallel calls cannot both read a stale draft or counter.
 */
export class UserState extends DurableObject<Env> {
  /** The name this object was reached by, for diagnostics and tests. */
  async objectName(): Promise<string | null> {
    return this.ctx.id.name ?? null;
  }

  /** Add a product to the draft, merging quantities for the same product. */
  async addToDraft(item: DraftItem, header: { customerId?: string } = {}): Promise<DraftOrder> {
    const current: DraftOrder = (await this.viewDraft()) ?? {
      draftId: crypto.randomUUID(),
      customerId: null,
      items: [],
      updatedAt: 0
    };
    const items = current.items.map((line) => ({ ...line }));
    const existing = items.findIndex((line) => line.productId === item.productId);
    if (existing === -1) {
      items.push({ ...item });
    } else {
      items[existing]!.quantity += item.quantity;
    }
    const next: DraftOrder = {
      ...current,
      customerId: header.customerId ?? current.customerId,
      items,
      updatedAt: Date.now()
    };
    await this.ctx.storage.put(DRAFT_KEY, next);
    // Push the clean-up alarm to a day after the last change.
    await this.ctx.storage.setAlarm(next.updatedAt + DRAFT_IDLE_MS);
    return next;
  }

  async viewDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  /** Discard the draft. Returns whether there was one. */
  async clearDraft(): Promise<boolean> {
    const had = (await this.ctx.storage.get(DRAFT_KEY)) !== undefined;
    await this.ctx.storage.delete(DRAFT_KEY);
    // The draft's clean-up alarm is the only alarm this object sets.
    await this.ctx.storage.deleteAlarm();
    return had;
  }

  /**
   * Claim the draft for submission. The caller creates the order and then calls
   * completeSubmit; if it fails it calls abortSubmit and the draft is kept.
   */
  async beginSubmit(): Promise<BeginSubmitResult> {
    const draft = await this.viewDraft();
    if (!draft) return { status: "empty" };

    const submitted = await this.ctx.storage.get<CreatedOrder>(SUBMITTED_PREFIX + draft.draftId);
    if (submitted) return { status: "already_submitted", order: submitted };

    const submitting = await this.ctx.storage.get<number>(SUBMITTING_KEY);
    if (submitting !== undefined && Date.now() - submitting < STALE_SUBMIT_MS) {
      return { status: "in_progress" };
    }
    await this.ctx.storage.put(SUBMITTING_KEY, Date.now());
    return { status: "ready", draft };
  }

  /** Record the saved order and drop the draft. Only call after Neon accepted it. */
  async completeSubmit(order: CreatedOrder): Promise<void> {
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
  async takeRateToken(now: number = Date.now()): Promise<RateLimitResult> {
    const stored = await this.ctx.storage.get<RateLimitState>(RATE_KEY);
    const window: RateLimitState =
      !stored || now - stored.windowStart >= RATE_WINDOW_MS
        ? { windowStart: now, count: 0 }
        : stored;
    const resetAt = window.windowStart + RATE_WINDOW_MS;
    if (window.count >= WRITE_LIMIT_PER_MINUTE) {
      return {
        allowed: false,
        remaining: 0,
        resetAt,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000))
      };
    }
    const next = { windowStart: window.windowStart, count: window.count + 1 };
    await this.ctx.storage.put(RATE_KEY, next);
    return { allowed: true, remaining: WRITE_LIMIT_PER_MINUTE - next.count, resetAt };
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
  // The binding is declared with this Worker's UserState export, so the stub
  // is a UserState even though a by-name binding is untyped.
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
  const limit = await userStateFor(tenant, namespace).takeRateToken();
  if (limit.allowed) return { allowed: true };
  return {
    allowed: false,
    message: `RATE_LIMITED: this user has used all ${WRITE_LIMIT_PER_MINUTE} write-tool calls allowed in one minute. Try again in ${limit.retryAfterSeconds} second(s), after ${new Date(limit.resetAt).toISOString()}. Retrying sooner will not work; read-only tools still work.`
  };
}

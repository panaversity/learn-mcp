// Step 15: one Durable Object per org:<orgId>:user:<userId>. Strong consistency per key.
// Draft + rate-limit state are NOT in Neon/KV; submit_draft writes Neon via create_order AFTER this object returns.
import { DurableObject } from "cloudflare:workers";
import type { EventSubscription, LastThresholdSent } from "./events/subscriptions.js";

export interface DraftItem { productId: string; quantity: number; }
export interface DraftOrder { customerId: string | null; items: DraftItem[]; updatedAt: number; }
export interface AddDraftInput { customerId?: string | null; productId: string; quantity: number; }
export interface RateLimitResult { allowed: boolean; remaining: number; retryAfterMs: number; resetAt: number; windowMs: number; max: number; }

const DRAFT_KEY = "draft";
const RATE_KEY = "rate-limit";
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
// RATE_WINDOW_MS / RATE_MAX_WRITES live in ./rate-limit.js (pure module, importable from Node tests); re-exported.
import { RATE_WINDOW_MS, RATE_MAX_WRITES } from "./rate-limit.js";
export { RATE_WINDOW_MS, RATE_MAX_WRITES } from "./rate-limit.js";

interface RateState { windowStart: number; count: number; }

export class UserState extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
  }

  async getDraft(): Promise<DraftOrder | null> {
    const draft = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
    return draft ?? null;
  }

  async addToDraft(input: AddDraftInput): Promise<DraftOrder> {
    if (!input || typeof input.productId !== "string" || input.productId.length === 0 || input.productId.length > 128) throw new Error("productId required");
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 1000) throw new Error("quantity must be integer 1..1000");
    const customerId = input.customerId == null ? null : String(input.customerId);
    if (customerId !== null && customerId.length === 0) throw new Error("customerId must be non-empty or null");
    if (customerId !== null && customerId.length > 128) throw new Error("customerId too long");

    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? { customerId, items: [], updatedAt: Date.now() };
      const items = [...prev.items];
      const productId = input.productId;
      const existing = items.find((i) => i.productId === productId);
      if (existing) existing.quantity = Math.min(1000, existing.quantity + input.quantity);
      else items.push({ productId, quantity: input.quantity });
      const draft: DraftOrder = { customerId: customerId ?? prev.customerId, items, updatedAt: Date.now() };
      await this.ctx.storage.put(DRAFT_KEY, draft);
      await this.scheduleDraftAlarm(draft.updatedAt);
      return draft;
    });
  }

  async clearDraft(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      await this.ctx.storage.delete(DRAFT_KEY);
      await this.ctx.storage.deleteAlarm();
    });
  }

  // Concurrency-safe exact rate limit. blockConcurrencyWhile prevents read/write races inside one Durable Object.
  async consumeRateLimit(now: number = Date.now()): Promise<RateLimitResult> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<RateState>(RATE_KEY)) ?? { windowStart: now, count: 0 };
      const freshWindow = now - prev.windowStart >= RATE_WINDOW_MS;
      const windowStart = freshWindow ? now : prev.windowStart;
      const count = freshWindow ? 0 : prev.count;
      const allowed = count < RATE_MAX_WRITES;
      const nextCount = allowed ? count + 1 : count;
      const state: RateState = { windowStart, count: nextCount };
      await this.ctx.storage.put(RATE_KEY, state);
      const resetAt = windowStart + RATE_WINDOW_MS;
      return { allowed, remaining: Math.max(0, RATE_MAX_WRITES - nextCount), retryAfterMs: allowed ? 0 : Math.max(0, resetAt - now), resetAt, windowMs: RATE_WINDOW_MS, max: RATE_MAX_WRITES };
    });
  }

  async alarm(): Promise<void> {
    const draft = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
    if (!draft) return;
    const elapsed = Date.now() - draft.updatedAt;
    if (elapsed >= DRAFT_TTL_MS) {
      await this.ctx.storage.delete(DRAFT_KEY);
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.scheduleDraftAlarm(draft.updatedAt);
    }
  }

  private async scheduleDraftAlarm(updatedAt: number): Promise<void> {
    await this.ctx.storage.setAlarm(updatedAt + DRAFT_TTL_MS);
  }

  // -------------------------------------------------- Step 15: Events ----
  // Per-user event subscriptions + last threshold sent. Strongly consistent per org:<orgId>:user:<userId> object.
  // No identity from tool input; callers pass verified tenant. Secrets (webhook) are stored here, never returned/logged.
  private static readonly EVENT_SUBS_KEY = "event-subscriptions";
  private static readonly LAST_THRESHOLD_KEY = "last-threshold-sent";

  async listEventSubscriptions(): Promise<EventSubscription[]> {
    return (await this.ctx.storage.get<EventSubscription[]>(UserState.EVENT_SUBS_KEY)) ?? [];
  }

  async addEventSubscription(sub: EventSubscription): Promise<EventSubscription[]> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<EventSubscription[]>(UserState.EVENT_SUBS_KEY)) ?? [];
      const next = [...prev.filter((s) => s.id !== sub.id), sub];
      await this.ctx.storage.put(UserState.EVENT_SUBS_KEY, next);
      return next;
    });
  }

  async removeEventSubscription(id: string): Promise<EventSubscription[]> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const prev = (await this.ctx.storage.get<EventSubscription[]>(UserState.EVENT_SUBS_KEY)) ?? [];
      const next = prev.filter((s) => s.id !== id);
      await this.ctx.storage.put(UserState.EVENT_SUBS_KEY, next);
      return next;
    });
  }

  async getLastThresholdSent(): Promise<LastThresholdSent | null> {
    return (await this.ctx.storage.get<LastThresholdSent>(UserState.LAST_THRESHOLD_KEY)) ?? null;
  }

  async setLastThresholdSent(value: LastThresholdSent): Promise<void> {
    await this.ctx.storage.put(UserState.LAST_THRESHOLD_KEY, value);
  }
}

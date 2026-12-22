import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";
import type { CreatedOrder } from "./sales-tools";
import type { EventPayload } from "./events";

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

/** How a client receives an event: it polls, or we POST it to its webhook. */
export type EventSubscriptionMode = "poll" | "webhook";

/**
 * One client subscription. The key is (event, arguments, mode, webhook URL),
 * so two subscriptions with different filters never share delivery state.
 * Webhook secrets live here, in the user's own object, never in the database.
 */
export type EventSubscription = {
  key: string;
  id: string;
  name: string;
  argsJson: string;
  mode: EventSubscriptionMode;
  url?: string;
  secret?: string;
  createdAt: number;
  refreshBefore: number | null;
  lastSeenAt: number;
};

/** An event as kept for poll replay. `seq` is the subscription-local cursor. */
export type StoredEvent = {
  seq: number;
  eventId: string;
  name: string;
  timestamp: string;
  data: EventPayload;
};

/** An event as it comes in from the outbox, before a cursor is assigned. */
export type IncomingEvent = {
  eventId: string;
  name: string;
  timestamp: string;
  data: EventPayload;
};

type EventRing = { seq: number; events: StoredEvent[] };

/** A webhook the consumer must POST (the secret never leaves the Worker's trust boundary). */
export type WebhookTarget = {
  subscriptionKey: string;
  subscriptionId: string;
  url: string;
  secret: string;
};

export type EventDeliveryResult = { pollStored: number; webhooks: WebhookTarget[] };

export type EventPollResult = {
  events: IncomingEvent[];
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
};

const DRAFT_KEY = "draft";
const SUBMITTING_KEY = "submitting";
const SUBMITTED_PREFIX = "submitted:";
const RATE_KEY = "rate";
const EVENT_SUBSCRIPTIONS_KEY = "event:subscriptions";
const EVENT_RING_PREFIX = "event:ring:";
const EVENT_DELIVERED_PREFIX = "event:delivered:";
/** A poll subscription keeps the last 100 events; an older cursor is "truncated". */
const EVENT_RING_LIMIT = 100;
/** Delivered IDs kept per subscription, so a redelivery is ignored. */
const EVENT_DELIVERED_LIMIT = 100;
const EVENT_SUBSCRIPTION_LIMIT = 20;
/** A poll subscription nobody refreshed for a week is abandoned and can be reclaimed. */
const EVENT_POLL_LEASE_MS = 7 * 24 * 60 * 60 * 1000;
export const WRITE_LIMIT_PER_MINUTE = 20;
/** Embedding-backed tools cost Workers AI allowance, so they get their own bucket. */
export const AI_LIMIT_PER_MINUTE = 20;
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

  private async eventSubscriptions(): Promise<Record<string, EventSubscription>> {
    return (await this.ctx.storage.get<Record<string, EventSubscription>>(EVENT_SUBSCRIPTIONS_KEY)) ?? {};
  }

  /**
   * Add or refresh one subscription. Poll calls refresh on every poll, and
   * webhook refreshes carry a new TTL, so the same key is upserted, not added twice.
   */
  async upsertEventSubscription(
    subscription: Omit<EventSubscription, "createdAt" | "lastSeenAt">
  ): Promise<EventSubscription> {
    const subscriptions = await this.eventSubscriptions();
    const existing = subscriptions[subscription.key];
    const now = Date.now();

    // Reclaim abandoned entries first: an expired webhook or a poll nobody
    // refreshed for a week should not keep a slot forever.
    for (const [key, current] of Object.entries(subscriptions)) {
      const expiredWebhook = current.mode === "webhook" && current.refreshBefore !== null && current.refreshBefore < now;
      const stalePoll = current.mode === "poll" && now - current.lastSeenAt > EVENT_POLL_LEASE_MS;
      if (expiredWebhook || stalePoll) delete subscriptions[key];
    }

    if (!existing && Object.keys(subscriptions).length >= EVENT_SUBSCRIPTION_LIMIT) {
      throw new Error(`At most ${EVENT_SUBSCRIPTION_LIMIT} event subscriptions are allowed per user.`);
    }
    const record: EventSubscription = {
      ...subscription,
      createdAt: existing?.createdAt ?? now,
      lastSeenAt: now
    };
    subscriptions[record.key] = record;
    await this.ctx.storage.put(EVENT_SUBSCRIPTIONS_KEY, subscriptions);
    return record;
  }

  async removeEventSubscription(key: string): Promise<boolean> {
    const subscriptions = await this.eventSubscriptions();
    if (!subscriptions[key]) return false;
    delete subscriptions[key];
    await this.ctx.storage.put(EVENT_SUBSCRIPTIONS_KEY, subscriptions);
    return true;
  }

  async listEventSubscriptions(): Promise<EventSubscription[]> {
    const subscriptions = await this.eventSubscriptions();
    return Object.values(subscriptions).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Record a webhook delivery only after its POST succeeded, so failures retry. */
  async markWebhookDelivered(subscriptionKey: string, eventId: string): Promise<void> {
    const storageKey = EVENT_DELIVERED_PREFIX + subscriptionKey;
    const delivered = (await this.ctx.storage.get<string[]>(storageKey)) ?? [];
    if (delivered.includes(eventId)) return;
    await this.ctx.storage.put(storageKey, [...delivered, eventId].slice(-EVENT_DELIVERED_LIMIT));
  }

  /**
   * Hand one event to this user's subscriptions. Poll subscribers get it in
   * their replay ring right away; webhook targets are returned for the
   * consumer to POST, and are only recorded as delivered after a 2xx.
   *
   * The object is single-threaded, so the duplicate check and the write cannot
   * interleave with another delivery of the same event.
   */
  async deliverEvent(event: IncomingEvent): Promise<EventDeliveryResult> {
    const subscriptions = await this.eventSubscriptions();
    const webhooks: WebhookTarget[] = [];
    let pollStored = 0;
    let subscriptionsChanged = false;

    for (const subscription of Object.values(subscriptions)) {
      if (subscription.name !== event.name) continue;
      // An expired webhook subscription is dropped instead of delivered.
      if (subscription.mode === "webhook" && subscription.refreshBefore !== null && subscription.refreshBefore < Date.now()) {
        delete subscriptions[subscription.key];
        subscriptionsChanged = true;
        continue;
      }

      const deliveredKey = EVENT_DELIVERED_PREFIX + subscription.key;
      const delivered = (await this.ctx.storage.get<string[]>(deliveredKey)) ?? [];
      if (delivered.includes(event.eventId)) continue;

      if (subscription.mode === "webhook" && subscription.url && subscription.secret) {
        webhooks.push({
          subscriptionKey: subscription.key,
          subscriptionId: subscription.id,
          url: subscription.url,
          secret: subscription.secret
        });
        continue;
      }

      const ringKey = EVENT_RING_PREFIX + subscription.key;
      const ring = (await this.ctx.storage.get<EventRing>(ringKey)) ?? { seq: 0, events: [] };
      ring.seq += 1;
      ring.events.push({ seq: ring.seq, ...event });
      if (ring.events.length > EVENT_RING_LIMIT) ring.events = ring.events.slice(-EVENT_RING_LIMIT);
      await this.ctx.storage.put(ringKey, ring);
      await this.ctx.storage.put(deliveredKey, [...delivered, event.eventId].slice(-EVENT_DELIVERED_LIMIT));
      pollStored++;
    }

    if (subscriptionsChanged) await this.ctx.storage.put(EVENT_SUBSCRIPTIONS_KEY, subscriptions);
    return { pollStored, webhooks };
  }

  /**
   * Read poll events after a cursor. A null cursor means "start from now", so
   * the first poll returns no history and the head as its cursor. A cursor
   * older than the ring sets truncated: the client knows it may have missed events.
   */
  async pollEvents(
    subscriptionKey: string,
    cursor: string | null,
    maxEvents: number,
    maxAgeMs?: number
  ): Promise<EventPollResult> {
    const ring = (await this.ctx.storage.get<EventRing>(EVENT_RING_PREFIX + subscriptionKey)) ?? { seq: 0, events: [] };
    const head = ring.seq;
    if (cursor === null) return { events: [], cursor: String(head), truncated: false, hasMore: false };

    const after = Number.parseInt(cursor, 10);
    if (!Number.isInteger(after) || after < 0) throw new Error("Invalid event cursor.");

    const oldest = ring.events[0]?.seq ?? head + 1;
    const truncated = after < oldest - 1;
    const floor = maxAgeMs ? Date.now() - maxAgeMs : null;
    const available = ring.events.filter(
      (event) => event.seq > after && (floor === null || Date.parse(event.timestamp) >= floor)
    );
    const page = available.slice(0, Math.max(1, maxEvents));

    let next = after;
    for (const event of page) next = event.seq;
    if (page.length === 0) next = head;

    return {
      events: page.map(({ seq, ...event }) => event),
      cursor: String(next),
      truncated,
      hasMore: available.length > page.length
    };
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

import { DurableObject, env } from "cloudflare:workers";
import { EVENT_TYPES, type EventType } from "./events";
import type { TenantContext } from "./tenant";
import { tenantObjectName } from "./tenant";

declare global {
  namespace Cloudflare {
    interface Env {
      USER_STATE: DurableObjectNamespace<UserState>;
    }
  }
}

export interface DraftItem {
  productName: string;
  quantity: number;
}

export interface Draft {
  customerName: string | null;
  orderDate: string | null;
  items: DraftItem[];
  updatedAt: number;
}

const EMPTY_DRAFT: Draft = { customerName: null, orderDate: null, items: [], updatedAt: 0 };

export const RATE_LIMIT_MAX_CALLS = 20;
export const RATE_LIMIT_WINDOW_MS = 60_000;

// A draft left completely untouched for this long is cleared by the
// alarm below - not a fixed deadline from when it was first started,
// since every change reschedules the alarm.
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

// One instance per signed-in user - named from tenantObjectName(ctx)
// ("org:<orgId>:user:<userId>"), never from tool input, so two users
// who happen to share a userId in different companies (or a user who
// switches companies by reconnecting) never land on the same object.
// Holds exactly the two things that genuinely need strong, per-key
// consistency across several tool calls in one conversation: a draft
// order built up one piece at a time, and a write-tool rate limit.
// Everything else this server tracks (submitted orders, company
// settings) stays in Neon or KV - this object holds nothing that
// belongs there.
export class UserState extends DurableObject {
  async getDraft(): Promise<Draft> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? EMPTY_DRAFT;
  }

  async addToDraft(patch: { customerName?: string; orderDate?: string; item?: DraftItem }): Promise<Draft> {
    const draft = await this.getDraft();
    const next: Draft = {
      customerName: patch.customerName ?? draft.customerName,
      orderDate: patch.orderDate ?? draft.orderDate,
      items: patch.item ? [...draft.items, patch.item] : draft.items,
      updatedAt: Date.now(),
    };
    await this.ctx.storage.put("draft", next);
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return next;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  // Called once at the start of every write tool. The window resets
  // itself lazily on the first call after it expires - no alarm or
  // background timer needed just to keep a rate limit ticking.
  async checkRateLimit(): Promise<RateLimitResult> {
    const now = Date.now();
    const state = (await this.ctx.storage.get<{ windowStart: number; count: number }>("rateLimit")) ?? {
      windowStart: now,
      count: 0,
    };
    if (now - state.windowStart >= RATE_LIMIT_WINDOW_MS) {
      state.windowStart = now;
      state.count = 0;
    }
    state.count += 1;
    await this.ctx.storage.put("rateLimit", state);
    if (state.count > RATE_LIMIT_MAX_CALLS) {
      const retryAfterSeconds = Math.ceil((state.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000);
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true };
  }

  // Fires only when nothing has touched this draft for a full day -
  // addToDraft reschedules the alarm on every change, clearDraft
  // cancels it outright, so a fired alarm always means real
  // inactivity, never a stale timer from an already-cleared draft.
  async alarm(): Promise<void> {
    await this.ctx.storage.delete("draft");
  }

  // Which event types this user wants delivered through
  // subscriptions/listen, and how far they've already read - both
  // per-user, since two people signed into the same company can want
  // different things and be at different points in the event log. The
  // events themselves live durably in Neon (src/events.ts); this
  // object holds only where in that log this one user has gotten to.
  // Defaults to both known types so a user who never calls
  // subscribe_events still gets everything, the more useful default.
  async getEventSubscription(): Promise<{ types: EventType[]; lastSeenAt: string | null }> {
    const types = (await this.ctx.storage.get<EventType[]>("subscribedEventTypes")) ?? [...EVENT_TYPES];
    const lastSeenAt = (await this.ctx.storage.get<string>("lastSeenEventAt")) ?? null;
    return { types, lastSeenAt };
  }

  async setEventSubscription(types: EventType[]): Promise<void> {
    await this.ctx.storage.put("subscribedEventTypes", types);
  }

  async advanceEventCursor(lastSeenAt: string): Promise<void> {
    await this.ctx.storage.put("lastSeenEventAt", lastSeenAt);
  }
}

// The one place a UserState object's name is ever constructed - from
// the verified tenant context's own helper, never from a tool
// argument, so no tool call can ever name (and so reach) another
// user's object.
export function getUserStateStub(ctx: TenantContext): DurableObjectStub<UserState> {
  const id = env.USER_STATE.idFromName(tenantObjectName(ctx));
  return env.USER_STATE.get(id);
}

// Called at the start of every write tool (create_order,
// update_company_settings, update_company_playbook, invite_member,
// remove_member, add_policy_document, add_to_draft, clear_draft,
// submit_draft) - a tool that only reads never needs it. Returns a
// ready-to-return tool result on refusal, so every call site is the
// same two lines: check, then return early if it's there.
export async function enforceRateLimit(
  ctx: TenantContext,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError: true } | null> {
  const result = await getUserStateStub(ctx).checkRateLimit();
  if (result.allowed) return null;
  return {
    content: [
      {
        type: "text",
        text: `You've made too many write calls in the last minute (limit: ${RATE_LIMIT_MAX_CALLS}). Try again in ${result.retryAfterSeconds} second${result.retryAfterSeconds === 1 ? "" : "s"}.`,
      },
    ],
    isError: true,
  };
}

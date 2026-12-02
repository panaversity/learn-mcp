/**
 * Step 11: per-user state in a Durable Object.
 *
 * The `/mcp` handler stays stateless (see src/index.ts): it keeps nothing
 * between requests, and the company, user and role are re-read from the token
 * and the database on every call. Some state, though, must be exact and must
 * survive from one tool call to the next: a draft order a rep builds over
 * several messages, and a count of write calls that two parallel requests
 * cannot both slip past.
 *
 * That state lives in Cloudflare Durable Objects, one object per signed-in user.
 * Every request for a name reaches the same object, so its reads and writes are
 * strongly consistent: there is no "two copies, one stale count" race.
 *
 * What this is NOT: one object per MCP session. The old `McpAgent` pattern gave
 * each connection its own object; this server has no session (the handler is
 * stateless), so the object is keyed by *who is calling*, which is what a draft
 * and a rate limit actually belong to.
 *
 * Two rules keep it tenant-safe:
 *
 * 1. The name comes from the verified token only, through `tenantObjectName`:
 *    `org:<orgId>:user:<userId>`, the same prefix rule the KV notes use. If a
 *    tool could name its object, one user could read another's draft.
 * 2. Nothing in here is a business record. The draft is short-lived scratch
 *    space; the saved order is written to Neon by `submit_draft`, and Neon stays
 *    the source of truth.
 */
import type { Identity } from "./identity";

/** One line of a draft. Prices are never stored: the catalogue prices it at submit. */
export type DraftLine = { product_id: string; quantity: number };

/** A draft order, or the empty draft that `add_to_draft` creates. */
export type Draft = {
  customer_id: string | null;
  items: DraftLine[];
  /** ISO timestamp of the last change, used by the alarm to expire stale drafts. */
  updated_at: string;
};

/** What the tools use. Production wraps the Durable Object; tests use the real one. */
export type UserStateStore = {
  readDraft(): Promise<Draft | null>;
  writeDraft(draft: Draft): Promise<void>;
  clearDraft(): Promise<boolean>;
  /** One call = one write attempt. `now` is injected so a test can move the clock. */
  takeWriteToken(now: number): Promise<RateDecision>;
};

export type RateDecision = {
  allowed: boolean;
  /** One-based count of writes in the current window, including this one. */
  used: number;
  /** Milliseconds until the window resets; 0 when the call was allowed. */
  retryAfterMs: number;
};

export type RateWindow = { startedAt: number; count: number };

/** A company generates a few dozen orders a day; a script generates thousands. */
export const WRITE_LIMIT_PER_MINUTE = 20;
export const RATE_WINDOW_MS = 60_000;

/** A draft nobody touched for a day is abandoned, not a saved order. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** The most lines one draft may hold, matching create_order's own limit. */
export const MAX_DRAFT_LINES = 20;

export class UserStateSetupError extends Error {}

/**
 * The object's name, from the verified company and user only.
 *
 * Same shape as the KV note keys (`org:<orgId>:user:<userId>:note:<id>`), so
 * every per-user thing this server stores sorts under one prefix per company and
 * one user cannot reach another's object even if the user id were reused in a
 * different company: the company is part of the name.
 */
export function tenantObjectName(identity: Pick<Identity, "orgId" | "userId">): string {
  return `org:${identity.orgId}:user:${identity.userId}`;
}

/**
 * The whole rate-limit rule, as one pure function, so it is testable without a
 * Durable Object and impossible to get subtly different in two places.
 *
 * A fixed one-minute window: simple to explain, and exact because only one
 * instance of the object ever runs at a time. `next` is what the object stores
 * when the call is allowed.
 */
export function decideRate(
  window: RateWindow | null,
  now: number,
  limit: number = WRITE_LIMIT_PER_MINUTE,
): { next: RateWindow; decision: RateDecision } {
  const current =
    window && now - window.startedAt < RATE_WINDOW_MS
      ? window
      : { startedAt: now, count: 0 };

  if (current.count >= limit) {
    return {
      next: current,
      decision: {
        allowed: false,
        used: current.count,
        retryAfterMs: Math.max(1, current.startedAt + RATE_WINDOW_MS - now),
      },
    };
  }

  const next = { startedAt: current.startedAt, count: current.count + 1 };
  return { next, decision: { allowed: true, used: next.count, retryAfterMs: 0 } };
}

/** True when the draft's alarm has come due: nobody touched it for a day. */
export function draftIsStale(draft: Draft, now: number): boolean {
  const updated = Date.parse(draft.updated_at);
  if (Number.isNaN(updated)) return true;
  return now - updated >= DRAFT_TTL_MS;
}

// ---------------------------------------------------------------------------
// The object itself
// ---------------------------------------------------------------------------

const DRAFT_KEY = "draft";
const RATE_KEY = "rate";

type RequestBody =
  | { op: "read_draft" }
  | { op: "write_draft"; draft: Draft }
  | { op: "clear_draft" }
  | { op: "take_write_token"; now?: number };

/**
 * One object per user. Its storage is private to the object, so two users never
 * share a key, and a request for a name always reaches the same instance.
 *
 * The messages are a tiny JSON protocol rather than RPC, because the Worker's
 * only client is `getUserState` below and a plain request/response makes the
 * boundary visible.
 */
export class UserState implements DurableObject {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    let body: RequestBody;
    try {
      body = (await request.json()) as RequestBody;
    } catch {
      return Response.json({ error: "Expected a JSON request body." }, { status: 400 });
    }

    switch (body.op) {
      case "read_draft":
        return Response.json({ draft: (await this.ctx.storage.get<Draft>(DRAFT_KEY)) ?? null });

      case "write_draft": {
        await this.ctx.storage.put(DRAFT_KEY, body.draft);
        // Only one alarm per object: the latest write decides when it fires.
        await this.ctx.storage.setAlarm(Date.parse(body.draft.updated_at) + DRAFT_TTL_MS);
        return Response.json({ ok: true });
      }

      case "clear_draft": {
        const existed = (await this.ctx.storage.get<Draft>(DRAFT_KEY)) !== undefined;
        await this.ctx.storage.delete(DRAFT_KEY);
        await this.ctx.storage.deleteAlarm();
        return Response.json({ cleared: existed });
      }

      case "take_write_token": {
        const now = typeof body.now === "number" ? body.now : Date.now();
        const window = (await this.ctx.storage.get<RateWindow>(RATE_KEY)) ?? null;
        const { next, decision } = decideRate(window, now);
        if (decision.allowed) await this.ctx.storage.put(RATE_KEY, next);
        return Response.json(decision);
      }

      default:
        return Response.json({ error: "Unknown operation." }, { status: 400 });
    }
  }

  /**
   * The alarm is the only code that runs when no request arrives. An object
   * with an alarm is woken for it even if it has been evicted, so a stale draft
   * is deleted a day later without any traffic and without a cron job.
   *
   * If a newer write moved the alarm, `draftIsStale` is false and we schedule the
   * new expiry instead of deleting anything.
   */
  async alarm(): Promise<void> {
    const draft = await this.ctx.storage.get<Draft>(DRAFT_KEY);
    if (!draft) return;

    if (draftIsStale(draft, Date.now())) {
      await this.ctx.storage.delete(DRAFT_KEY);
      return;
    }

    await this.ctx.storage.setAlarm(Date.parse(draft.updated_at) + DRAFT_TTL_MS);
  }
}

// ---------------------------------------------------------------------------
// The client the tools use
// ---------------------------------------------------------------------------

/** One JSON request to the caller's object, with the object's error text kept. */
async function call<T>(stub: DurableObjectStub, body: RequestBody): Promise<T> {
  const response = await stub.fetch("https://user-state.internal/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `The user state object answered ${response.status}.`);
  }

  return (await response.json()) as T;
}

/**
 * The signed-in user's object, for this request only.
 *
 * The name is derived here, from the identity the token produced. No tool passes
 * a name, a user id or a company id, so there is nothing for a model to invent.
 */
export function getUserState(env: Env, identity: Identity): UserStateStore {
  const namespace = (env as { USER_STATE?: DurableObjectNamespace }).USER_STATE;

  if (!namespace) {
    throw new UserStateSetupError(
      "USER_STATE is not bound. Add the `durable_objects` binding and the `v1` migration (new_sqlite_classes: [\"UserState\"]) to wrangler.jsonc and deploy again.",
    );
  }

  const stub = namespace.get(namespace.idFromName(tenantObjectName(identity)));

  return {
    async readDraft() {
      const { draft } = await call<{ draft: Draft | null }>(stub, { op: "read_draft" });
      return draft;
    },
    async writeDraft(draft) {
      await call(stub, { op: "write_draft", draft });
    },
    async clearDraft() {
      const { cleared } = await call<{ cleared: boolean }>(stub, { op: "clear_draft" });
      return cleared;
    },
    takeWriteToken(now) {
      return call<RateDecision>(stub, { op: "take_write_token", now });
    },
  };
}

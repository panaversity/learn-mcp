/**
 * Step 21 extra (Durable Objects): the purchase-order draft and the write limit.
 *
 * The `/mcp` handler is stateless: it keeps nothing between requests, and the
 * company, user and role are re-read on every call. Two things still have to be
 * exact and survive from one message to the next:
 *
 * - a purchase-order draft a stockroom worker builds over several messages
 *   ("add 40 reams of A4", "and 20 boxes of envelopes", "send it to Northwind");
 * - a count of write calls that two parallel requests cannot both slip past.
 *
 * Both live in one Durable Object per signed-in user. Every request for a name
 * reaches the same object, so its reads and writes are strongly consistent.
 *
 * The object's name is built from the verified company and user only
 * (`org:<orgId>:user:<userId>`), so no tool can name someone else's object.
 * Nothing here is a business record: the saved order is written to Neon by
 * `submit_draft`, and Neon stays the source of truth.
 */
import type { Identity } from "./identity";

/** One line of a draft. The cost is never stored: the catalogue prices it at submit. */
export type DraftLine = { sku: string; quantity: number };

export type Draft = {
  supplier_id: string;
  note: string;
  items: DraftLine[];
  updated_at: string;
};

export type UserStateStore = {
  readDraft(): Promise<Draft | null>;
  writeDraft(draft: Draft): Promise<void>;
  clearDraft(): Promise<boolean>;
  takeWriteToken(now: number): Promise<RateDecision>;
};

export type RateDecision = { allowed: boolean; used: number; retryAfterMs: number };
export type RateWindow = { startedAt: number; count: number };

/** A stockroom writes a few dozen orders a day; a script writes thousands. */
export const WRITE_LIMIT_PER_MINUTE = 20;
export const RATE_WINDOW_MS = 60_000;
/** A draft nobody touched for a day is abandoned, not an order. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** One draft is a working document, matching create_purchase_order's own limit. */
export const MAX_DRAFT_LINES = 25;

export class UserStateSetupError extends Error {}

export function tenantObjectName(identity: Pick<Identity, "orgId" | "userId">): string {
  return `org:${identity.orgId}:user:${identity.userId}`;
}

/** The whole rate-limit rule as one pure function: easy to test, one definition. */
export function decideRate(
  window: RateWindow | null,
  now: number,
  limit: number = WRITE_LIMIT_PER_MINUTE,
): { next: RateWindow; decision: RateDecision } {
  const current = window && now - window.startedAt < RATE_WINDOW_MS ? window : { startedAt: now, count: 0 };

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

export function draftIsStale(draft: Draft, now: number): boolean {
  const updated = Date.parse(draft.updated_at);
  if (Number.isNaN(updated)) return true;
  return now - updated >= DRAFT_TTL_MS;
}

const DRAFT_KEY = "draft";
const RATE_KEY = "rate";

type RequestBody =
  | { op: "read_draft" }
  | { op: "write_draft"; draft: Draft }
  | { op: "clear_draft" }
  | { op: "take_write_token"; now?: number };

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

  /** Deletes a draft nobody touched for a day, with no traffic and no cron job. */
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

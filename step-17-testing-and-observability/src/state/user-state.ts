import { DurableObject } from "cloudflare:workers";

/**
 * Step 11: one UserState object per signed-in user in one company, named
 * `org:<orgId>:user:<userId>` (see userStateFor in ./index.ts).
 *
 * Why a Durable Object: the Worker keeps nothing in memory between requests
 * (book lesson 17.4), Workers KV can be up to a minute out of date, and Neon is
 * the wrong place for short-lived drafts and counters. A Durable Object is one
 * named instance with its own storage, and Cloudflare runs every request for
 * that name through that one instance, one at a time. So a draft order built
 * over several tool calls, or a count of this minute's writes, is always exact.
 *
 * Storage is the object's own SQLite database (the `new_sqlite_classes`
 * migration in wrangler.jsonc), used here through its simple key-value API
 * (`ctx.storage.kv`). Nothing in this class is kept only in memory: Cloudflare
 * may evict an idle object at any time, and the next call rebuilds it from storage.
 *
 * This object is NOT a security boundary on its own: it trusts whoever can
 * reach it. Only code that already resolved the tenant context (a verified
 * token plus a membership check on this request) may call userStateFor, so the
 * name, and therefore the object, always belongs to the caller.
 *
 * Tools call it through RPC: plain method calls on the stub, no HTTP.
 */

/** One line of a draft: a product's exact catalog name and how many units. */
export type DraftLine = { product: string; quantity: number };

/** The draft order, exactly as stored. */
export type Draft = {
  /** Random, saved with the order (migration 0012), so submitting twice can't create two orders. */
  draftId: string;
  /** The customer's email, once one is chosen. */
  customer: string | null;
  /** YYYY-MM-DD, or null for "the day it is submitted". */
  orderDate: string | null;
  lines: DraftLine[];
  createdAt: number;
  updatedAt: number;
};

/** What add_to_draft asks for. Every field is optional; only what's given changes. */
export type DraftChange = {
  customer?: string;
  orderDate?: string | null;
  /** Sets each product's quantity (replacing any earlier one). Quantity 0 removes the line. */
  lines?: DraftLine[];
};

/** A submit in progress: the draft is locked so a second submit_draft can't save it again. */
type SubmitLock = { token: string; since: number };

/** Why a change was refused: a submit is saving the draft, or it would grow past MAX_DRAFT_LINES. */
export type DraftRefusal = { ok: false; reason: "busy" | "too_large" };

export type BeginSubmit =
  | { ok: true; token: string; draft: Draft }
  | { ok: false; reason: "empty" | "busy" };

/** The answer to "may this user make another write call now?". */
export type WriteSlot =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSeconds: number; retryAt: string };

/** Step 11: at most WRITE_LIMIT write-tool calls per user in any WRITE_WINDOW_MS. */
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;
/** Step 16: requests of any kind per user per minute (a person in a chat makes far fewer). */
export const REQUEST_LIMIT = 120;

export const MAX_DRAFT_LINES = 50;
/** Step 11: a draft nobody has touched for this long is deleted by the object's alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a submit may hold the draft before another submit may try again (the Worker may have died). */
const SUBMIT_LOCK_MS = 60_000;

const DRAFT = "draft";
const SUBMIT_LOCK = "submit-lock";
const WRITES = "writes";
const USED_CONFIRMATIONS = "used-confirmations";
const REQUESTS = "requests";

export class UserState extends DurableObject<Env> {
  /**
   * The rate limit for write tools: a sliding window that keeps the time of
   * each of the user's last WRITE_LIMIT writes. A call is allowed if fewer than
   * WRITE_LIMIT of them are in the last minute, and is then counted.
   *
   * This is exact because the object runs one call at a time: two parallel
   * calls can't both read "19 so far" and both get through, which a counter
   * in Workers KV (up to a minute stale) or in a Worker's memory (one per copy)
   * could not promise. A sliding window also has no "burst at the minute
   * boundary": 20 calls at 12:00:59 and 20 more at 12:01:00 can't both pass.
   */
  async takeWriteSlot(now = Date.now()): Promise<WriteSlot> {
    return this.takeSlot(WRITES, WRITE_LIMIT, now);
  }

  /**
   * Step 16 (SECURITY.md R8): the limit on ALL of the user's /mcp requests
   * (reads, events/poll, tasks/get and the rest), REQUEST_LIMIT per minute,
   * the same sliding window as the write limit. It stops one user, or one
   * stolen token, from running up Neon and Workers AI costs for everyone.
   */
  async takeRequestSlot(now = Date.now()): Promise<WriteSlot> {
    return this.takeSlot(REQUESTS, REQUEST_LIMIT, now);
  }

  private async takeSlot(key: string, limit: number, now: number): Promise<WriteSlot> {
    // Count and record first, with no await in between, so nothing else can
    // run inside this object until the decision is stored.
    const recent = (this.ctx.storage.kv.get<number[]>(key) ?? []).filter((t) => now - t < WRITE_WINDOW_MS);
    if (recent.length >= limit) {
      // The oldest call in the window is the next to drop out of it.
      const freeAt = recent[0]! + WRITE_WINDOW_MS;
      this.ctx.storage.kv.put(key, recent);
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((freeAt - now) / 1000)), retryAt: new Date(freeAt).toISOString() };
    }
    recent.push(now);
    this.ctx.storage.kv.put(key, recent);
    // Forget these times once they leave the window (see alarm()).
    await this.cleanUpBy(now + WRITE_WINDOW_MS);
    return { ok: true, remaining: limit - recent.length };
  }

  /**
   * Step 16: marks a confirmation (src/security/confirmations.ts) as used.
   * Returns true the first time, false for any later use of the same id: a
   * replayed confirmation is refused. The object runs one call at a time, so
   * two parallel replays can't both see "not used yet". Ids are kept only
   * until the confirmation itself expires; after that the seal refuses it anyway.
   */
  async useConfirmation(id: string, expiresAt: number, now = Date.now()): Promise<boolean> {
    const used = this.usedConfirmations(now);
    if (id in used) return false;
    used[id] = expiresAt;
    this.ctx.storage.kv.put(USED_CONFIRMATIONS, used);
    await this.cleanUpBy(expiresAt);
    return true;
  }

  /** The confirmation ids still within their lifetime (expired ones dropped). */
  private usedConfirmations(now: number): Record<string, number> {
    const all = this.ctx.storage.kv.get<Record<string, number>>(USED_CONFIRMATIONS) ?? {};
    return Object.fromEntries(Object.entries(all).filter(([, expiresAt]) => expiresAt > now));
  }

  /** The current draft, or null if there is none. */
  getDraft(): Draft | null {
    return this.ctx.storage.kv.get<Draft>(DRAFT) ?? null;
  }

  /**
   * Changes the draft (creating it if needed) and returns the result.
   * Lines are SET, not added: sending the same change twice gives the same
   * draft, so a retried add_to_draft never doubles a quantity.
   */
  async updateDraft(change: DraftChange, now = Date.now()): Promise<{ ok: true; draft: Draft } | DraftRefusal> {
    if (this.lockHeld(now)) return { ok: false, reason: "busy" };
    const draft = this.getDraft() ?? { draftId: crypto.randomUUID(), customer: null, orderDate: null, lines: [], createdAt: now, updatedAt: now };

    if (change.customer !== undefined) draft.customer = change.customer;
    if (change.orderDate !== undefined) draft.orderDate = change.orderDate;
    for (const line of change.lines ?? []) {
      const at = draft.lines.findIndex((l) => l.product.toLowerCase() === line.product.toLowerCase());
      if (line.quantity === 0) {
        if (at >= 0) draft.lines.splice(at, 1);
      } else if (at >= 0) {
        draft.lines[at] = line;
      } else {
        draft.lines.push(line);
      }
    }
    // The tool's schema limits each call; this limits the whole draft, so many
    // small calls can't grow it past what an order may hold.
    if (draft.lines.length > MAX_DRAFT_LINES) return { ok: false, reason: "too_large" };

    draft.updatedAt = now;
    this.ctx.storage.kv.put(DRAFT, draft);
    // Every change restarts the 24 hours (see alarm()).
    await this.cleanUpBy(now + DRAFT_TTL_MS);
    return { ok: true, draft };
  }

  /** Deletes the draft. Returns whether there was one. */
  clearDraft(now = Date.now()): { ok: true; cleared: boolean } | DraftRefusal {
    if (this.lockHeld(now)) return { ok: false, reason: "busy" };
    return { ok: true, cleared: this.ctx.storage.kv.delete(DRAFT) };
  }

  /**
   * Starts a submit: hands back the draft and locks it, so a second
   * submit_draft (a retry, or the same request from another chat) waits
   * instead of saving it twice. The object runs one call at a time, so two
   * submits can never both get the lock.
   */
  beginSubmit(now = Date.now()): BeginSubmit {
    const draft = this.getDraft();
    if (!draft || draft.lines.length === 0) return { ok: false, reason: "empty" };
    if (this.lockHeld(now)) return { ok: false, reason: "busy" };
    const token = crypto.randomUUID();
    this.ctx.storage.kv.put<SubmitLock>(SUBMIT_LOCK, { token, since: now });
    return { ok: true, token, draft };
  }

  /** The order is saved in Neon: clear the draft. Only the submit holding the lock may. */
  finishSubmit(token: string): void {
    if (this.ctx.storage.kv.get<SubmitLock>(SUBMIT_LOCK)?.token !== token) return;
    this.ctx.storage.kv.delete(DRAFT);
    this.ctx.storage.kv.delete(SUBMIT_LOCK);
  }

  /** Saving failed: unlock the draft and keep it, so the user can fix it and try again. */
  abortSubmit(token: string): void {
    if (this.ctx.storage.kv.get<SubmitLock>(SUBMIT_LOCK)?.token !== token) return;
    this.ctx.storage.kv.delete(SUBMIT_LOCK);
  }

  /**
   * Step 11: clean-up. Cloudflare calls alarm() at the time set with setAlarm,
   * waking the object if it was evicted from memory (an idle object is, after
   * a few seconds without requests: it costs nothing then, and its storage
   * stays). Each object has at most one alarm, so this one method does all the
   * clean-up, then sets the next alarm only if something is left to clean.
   *
   * If alarm() throws, Cloudflare retries it (with backoff, a few times), so it
   * must be safe to run more than once: it only deletes what is already stale.
   */
  async alarm(): Promise<void> {
    await this.cleanUp(Date.now());
  }

  /** The clean-up itself, at a given time (the tests pass one). */
  async cleanUp(now: number): Promise<{ draftDeleted: boolean; empty: boolean }> {
    let draftDeleted = false;
    const draft = this.getDraft();
    if (draft && now - draft.updatedAt >= DRAFT_TTL_MS && !this.lockHeld(now)) {
      this.ctx.storage.kv.delete(DRAFT);
      draftDeleted = true;
      // Who and when, never the draft's contents.
      console.log(JSON.stringify({ event: "draft_expired", object: this.ctx.id.name, untouched_hours: Math.floor((now - draft.updatedAt) / 3_600_000) }));
    }

    const writes = (this.ctx.storage.kv.get<number[]>(WRITES) ?? []).filter((t) => now - t < WRITE_WINDOW_MS);
    if (writes.length) this.ctx.storage.kv.put(WRITES, writes);
    else this.ctx.storage.kv.delete(WRITES);
    // Step 16: the same for the request limit.
    const requests = (this.ctx.storage.kv.get<number[]>(REQUESTS) ?? []).filter((t) => now - t < WRITE_WINDOW_MS);
    if (requests.length) this.ctx.storage.kv.put(REQUESTS, requests);
    else this.ctx.storage.kv.delete(REQUESTS);

    // Step 16: forget used confirmations once they have expired.
    const used = this.usedConfirmations(now);
    const usedUntil = Object.values(used);
    if (usedUntil.length) this.ctx.storage.kv.put(USED_CONFIRMATIONS, used);
    else this.ctx.storage.kv.delete(USED_CONFIRMATIONS);

    // What is still here, and when it next needs looking at.
    const kept = this.getDraft();
    const lock = this.ctx.storage.kv.get<SubmitLock>(SUBMIT_LOCK);
    if (lock && !this.lockHeld(now)) this.ctx.storage.kv.delete(SUBMIT_LOCK);
    const next = Math.min(
      kept ? (this.lockHeld(now) ? now + SUBMIT_LOCK_MS : kept.updatedAt + DRAFT_TTL_MS) : Infinity,
      writes.length ? writes[writes.length - 1]! + WRITE_WINDOW_MS : Infinity,
      requests.length ? requests[requests.length - 1]! + WRITE_WINDOW_MS : Infinity,
      usedUntil.length ? Math.min(...usedUntil) : Infinity,
    );

    if (next === Infinity) {
      // Nothing left: delete all of this object's storage. With no storage and
      // no alarm, the object no longer exists in any way that costs anything; the
      // user's next call simply starts a fresh one under the same name.
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return { draftDeleted, empty: true };
    }
    await this.ctx.storage.setAlarm(next);
    return { draftDeleted, empty: false };
  }

  /** Makes sure the alarm fires no later than `at` (an earlier one is kept: it reschedules itself). */
  private async cleanUpBy(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  private lockHeld(now: number): boolean {
    const lock = this.ctx.storage.kv.get<SubmitLock>(SUBMIT_LOCK);
    return lock !== undefined && now - lock.since < SUBMIT_LOCK_MS;
  }
}

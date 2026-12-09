import { DurableObject } from "cloudflare:workers";

/**
 * Step 15: one CompanyEvents object per company, named `org:<orgId>:company`
 * (tenantObjectName(ctx, "company")) from the verified company ID, never from
 * input. It holds the company's webhook subscriptions and what was already
 * delivered to each one.
 *
 * Why per company, not in each user's UserState (step 11): both events are
 * about the company (a new order, the month's target), so the consumer needs
 * "every subscriber in this company" for each event. Here that is one call to
 * one object. With per-user objects it would have to find every member first
 * and ask each one. The cost: this object holds every member's subscriptions,
 * so it must keep them apart itself (each row has its user, and only that user
 * can change or remove it). NOTES.md has the full trade-off.
 *
 * Poll needs no subscription at all: a poller just keeps its cursor. So this
 * object is only about webhooks.
 *
 * Storage is the object's own SQLite database (ctx.storage.sql). Like
 * UserState, it trusts its caller: only code that already resolved the tenant
 * context, or the queue consumer acting on a verified envelope, reaches it.
 */

/** A webhook subscription, as the consumer needs it. */
export type WebhookSubscription = {
  id: string;
  userId: string;
  name: string;
  url: string;
  secret: string;
};

export type SubscribeRequest = {
  userId: string;
  name: string;
  /** The subscription arguments, as canonical JSON ("{}" for both events today). */
  args: string;
  url: string;
  secret: string;
  /** How long it should last, already capped by the caller. */
  ttlMs: number;
};

/** Limits, so one company (or one user) can't make us send without end. */
export const MAX_SUBSCRIPTIONS_PER_COMPANY = 50;
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
/** Consecutive failed sends after which a subscription is suspended until refreshed. */
export const SUSPEND_AFTER_FAILURES = 5;
/** How long a delivery is remembered for de-duplication. Longer than any retry. */
const DELIVERY_MEMORY_MS = 7 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export class CompanyEvents extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Runs once per object start; cheap when the tables exist.
    this.sql.exec(`
      create table if not exists subscriptions (
        id               text primary key,
        user_id          text not null,
        name             text not null,
        args             text not null,
        url              text not null,
        secret           text not null,
        created_at       integer not null,
        expires_at       integer not null,
        failures         integer not null default 0,
        suspended        integer not null default 0,
        last_error       text,
        last_delivery_at integer
      );
      create table if not exists deliveries (
        subscription_id text not null,
        event_id        text not null,
        delivered_at    integer not null,
        primary key (subscription_id, event_id)
      );
      create table if not exists verified_urls (
        user_id     text not null,
        url         text not null,
        verified_at integer not null,
        primary key (user_id, url)
      );
    `);
  }

  /**
   * The spec's subscription ID: derived from (user, url, name, arguments), so
   * subscribing again with the same four is a refresh, not a second subscription.
   */
  static async subscriptionId(userId: string, url: string, name: string, args: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode([userId, url, name, args].join("\u0000")));
    return `sub_${[...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }

  /** Has this user already proved they own this URL (the verification challenge)? */
  isVerified(userId: string, url: string): boolean {
    return this.sql.exec("select 1 from verified_urls where user_id = ? and url = ?", userId, url).toArray().length > 0;
  }

  markVerified(userId: string, url: string): void {
    this.sql.exec("insert or replace into verified_urls (user_id, url, verified_at) values (?, ?, ?)", userId, url, Date.now());
  }

  /** Creates or refreshes a subscription. A refresh may change the secret and lifts a suspension. */
  async subscribe(req: SubscribeRequest): Promise<{ ok: true; id: string; expiresAt: number; refreshed: boolean } | { ok: false; reason: "too_many" }> {
    const id = await CompanyEvents.subscriptionId(req.userId, req.url, req.name, req.args);
    const now = Date.now();
    const exists = this.sql.exec("select 1 from subscriptions where id = ?", id).toArray().length > 0;
    if (!exists) {
      const [company] = this.sql.exec<{ n: number }>("select count(*) as n from subscriptions where expires_at > ?", now).toArray();
      const [mine] = this.sql.exec<{ n: number }>("select count(*) as n from subscriptions where user_id = ? and expires_at > ?", req.userId, now).toArray();
      if (company!.n >= MAX_SUBSCRIPTIONS_PER_COMPANY || mine!.n >= MAX_SUBSCRIPTIONS_PER_USER) return { ok: false, reason: "too_many" };
    }
    const expiresAt = now + req.ttlMs;
    this.sql.exec(
      `insert into subscriptions (id, user_id, name, args, url, secret, created_at, expires_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set secret = excluded.secret, expires_at = excluded.expires_at,
         failures = 0, suspended = 0, last_error = null`,
      id, req.userId, req.name, req.args, req.url, req.secret, now, expiresAt,
    );
    await this.ensureAlarm();
    return { ok: true, id, expiresAt, refreshed: exists };
  }

  /** Removes the caller's own subscription. Someone else's (or a missing one) is a no-op. */
  async unsubscribe(userId: string, url: string, name: string, args: string): Promise<boolean> {
    const id = await CompanyEvents.subscriptionId(userId, url, name, args);
    return this.removeById(id, userId);
  }

  /** The active webhook subscriptions for one event name. */
  subscribersFor(name: string): WebhookSubscription[] {
    return this.sql
      .exec<{ id: string; user_id: string; name: string; url: string; secret: string }>(
        "select id, user_id, name, url, secret from subscriptions where name = ? and suspended = 0 and expires_at > ? order by created_at",
        name,
        Date.now(),
      )
      .toArray()
      .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, url: r.url, secret: r.secret }));
  }

  /** One user's subscriptions, without their secrets: for a status check. */
  subscriptionsOf(userId: string) {
    return this.sql
      .exec<{ id: string; name: string; url: string; expires_at: number; suspended: number; failures: number; last_error: string | null; last_delivery_at: number | null }>(
        "select id, name, url, expires_at, suspended, failures, last_error, last_delivery_at from subscriptions where user_id = ? order by created_at",
        userId,
      )
      .toArray();
  }

  /** Was this event already delivered to this subscription? The duplicate check. */
  wasDelivered(subscriptionId: string, eventId: string): boolean {
    return this.sql.exec("select 1 from deliveries where subscription_id = ? and event_id = ?", subscriptionId, eventId).toArray().length > 0;
  }

  /** Records a successful delivery, so a repeat of the same event is skipped. */
  recordDelivered(subscriptionId: string, eventId: string): void {
    const now = Date.now();
    this.sql.exec("insert or ignore into deliveries (subscription_id, event_id, delivered_at) values (?, ?, ?)", subscriptionId, eventId, now);
    this.sql.exec("update subscriptions set failures = 0, last_error = null, last_delivery_at = ? where id = ?", now, subscriptionId);
  }

  /** Records a failed send. After SUSPEND_AFTER_FAILURES in a row the subscription is suspended. */
  recordFailure(subscriptionId: string, reason: string): { suspended: boolean } {
    this.sql.exec(
      "update subscriptions set failures = failures + 1, last_error = ?, suspended = case when failures + 1 >= ? then 1 else suspended end where id = ?",
      reason.slice(0, 200),
      SUSPEND_AFTER_FAILURES,
      subscriptionId,
    );
    const [row] = this.sql.exec<{ suspended: number }>("select suspended from subscriptions where id = ?", subscriptionId).toArray();
    return { suspended: row?.suspended === 1 };
  }

  /** The receiver answered 410 Gone: it wants no more. */
  endSubscription(subscriptionId: string): void {
    this.sql.exec("delete from subscriptions where id = ?", subscriptionId);
  }

  /**
   * The user is no longer a member, or no longer an admin, of the company
   * (checked by the consumer right before sending). Their subscriptions end:
   * events stop at once.
   */
  removeUser(userId: string): number {
    const n = this.sql.exec<{ n: number }>("select count(*) as n from subscriptions where user_id = ?", userId).toArray()[0]!.n;
    this.sql.exec("delete from subscriptions where user_id = ?", userId);
    this.sql.exec("delete from verified_urls where user_id = ?", userId);
    return n;
  }

  private removeById(id: string, userId: string): boolean {
    const found = this.sql.exec("select 1 from subscriptions where id = ? and user_id = ?", id, userId).toArray().length > 0;
    if (found) this.sql.exec("delete from subscriptions where id = ?", id);
    return found;
  }

  /** Once a day: forget old deliveries and expired subscriptions. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    this.sql.exec("delete from deliveries where delivered_at < ?", now - DELIVERY_MEMORY_MS);
    this.sql.exec("delete from subscriptions where expires_at < ?", now);
    const [left] = this.sql.exec<{ n: number }>("select count(*) as n from subscriptions").toArray();
    const [kept] = this.sql.exec<{ n: number }>("select count(*) as n from deliveries").toArray();
    if (left!.n > 0 || kept!.n > 0) await this.ctx.storage.setAlarm(now + DAY_MS);
  }

  private async ensureAlarm(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
  }
}

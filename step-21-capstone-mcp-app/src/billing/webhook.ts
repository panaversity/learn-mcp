// Step 20: Stripe webhook application logic. SEPARATE from HTTP + signature verification so it's testable
// WITHOUT real Stripe (mock `StripeBillingStore`). Hard rules:
//   1. org is found from OUR STORED record (narrow lookup `findOrgByCheckoutSession` / `findOrgBySubscription`),
//      NEVER from event `metadata`, `client_reference_id`, `customer`, or anything the client sent. A webhook
//      naming another company in metadata CANNOT change that company.
//   2. SET TENANT before changing plan: `applyEventOnce` runs inside forTenant(orgId) (app.tenant_id per txn).
//   3. PROCESS EACH EVENT ONCE: insert event id into `stripe_events` ON CONFLICT DO NOTHING in the SAME txn
//      as the plan change; duplicate -> no-op.
//   4. IGNORE OUT-OF-ORDER: apply only if event.created >= company_billing.last_stripe_event_created.
//   5. PLAN CHANGES ONLY HAPPEN HERE (on a verified webhook), never from tool args or from returning from Checkout.
// The narrow org lookup CANNOT run inside forTenant (we don't know org yet); it uses a bare connector connection
// + the NARROW SECURITY DEFINER functions `stripe_checkout_org` / `stripe_subscription_org` (return ONLY org_id).
import type { TxQueryable } from "../sales/db.js";
import type { ConnectionFactory } from "../sales/db.js";
import type { TenantRouter } from "../tenant/router.js";
import { normalizePlan, type BillingStatus, type PlanName } from "./plans.js";
import { CANCELLATION_EVENTS, CHECKOUT_COMPLETED, CHECKOUT_ASYNC_PAID, CHECKOUT_EXPIRED, PLAN_APPLYING_EVENTS, SUBSCRIPTION_UPDATED, str, type StripeEvent } from "./stripe.js";

/** One field change; `undefined` = don't touch; `null` = set NULL. */
export interface PlanChange {
  plan?: PlanName;
  billingStatus?: BillingStatus;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  stripeCheckoutSessionId?: string | null;
}

export type ChangeResolver = (db: TxQueryable, orgId: string) => Promise<PlanChange | null>;

export interface ApplyOutcome {
  duplicate: boolean;   // event id already processed -> no-op
  applied: boolean;     // plan/billing change applied
  stale: boolean;       // event older than already-applied change -> ignored
  orgId: string;
  reason?: string;
}

/** Persistence boundary. Production = NeonBillingStore; tests provide a mock. */
export interface StripeBillingStore {
  /** NARROW lookup: return ONLY org_id for a checkout session id we recorded; null if unknown. Never trust metadata. */
  findOrgByCheckoutSession(sessionId: string): Promise<string | null>;
  /** NARROW lookup: org for a Stripe subscription id we recorded; null if unknown. */
  findOrgBySubscription(subscriptionId: string): Promise<string | null>;
  /** Atomic: set tenant; insert event id once; resolve + apply guarded change. */
  applyEventOnce(orgId: string, event: StripeEvent, resolveChanges: ChangeResolver): Promise<ApplyOutcome>;
}

// ------------------------------------------------------------ event -> change ----
function checkoutSessionId(event: StripeEvent): string | null { return str(event.data.object.id); }

/** Build a ChangeResolver for a known event type. Reads OUR data inside the tenant txn; ignores event metadata for org. */
export function changeResolverFor(event: StripeEvent): ChangeResolver | null {
  if (PLAN_APPLYING_EVENTS.has(event.type)) {
    const sessionId = checkoutSessionId(event);
    if (!sessionId) return null;
    return async (db, orgId) => {
      // Re-read OUR stored session under the set tenant; plan comes from what WE recorded, not event metadata.
      const res = await db.query(`SELECT plan, status FROM stripe_checkout_sessions WHERE session_id=$1 AND org_id=$2`, [sessionId, orgId]);
      const row = res.rows[0] as { plan?: unknown; status?: unknown } | undefined;
      if (!row) return null; // session not recorded against THIS org -> no change (defence in depth)
      await db.query(
        `UPDATE stripe_checkout_sessions SET status='completed', completed_at=now(),
                stripe_customer_id=COALESCE($3, stripe_customer_id) WHERE session_id=$1 AND org_id=$2`,
        [sessionId, orgId, str(event.data.object.customer)],
      );
      return {
        plan: normalizePlan(row.plan),
        billingStatus: "active" as BillingStatus,
        ...(str(event.data.object.customer) ? { stripeCustomerId: str(event.data.object.customer) } : {}),
        ...(str(event.data.object.subscription) ? { stripeSubscriptionId: str(event.data.object.subscription) } : {}),
        stripeCheckoutSessionId: sessionId,
      };
    };
  }
  if (event.type === CHECKOUT_EXPIRED) {
    const sessionId = checkoutSessionId(event);
    if (!sessionId) return null;
    return async (db, orgId) => {
      await db.query(`UPDATE stripe_checkout_sessions SET status='expired' WHERE session_id=$1 AND org_id=$2`, [sessionId, orgId]);
      return null; // session expired: no plan change, but event id recorded
    };
  }
  if (event.type === SUBSCRIPTION_UPDATED) {
    const status = str((event.data.object as { status?: unknown }).status);
    if (status === "canceled" || status === "unpaid" || status === "incomplete_expired") {
      return async () => ({ plan: "free" as PlanName, billingStatus: "canceled" as BillingStatus });
    }
    return async () => null; // no plan change on other updates
  }
  if (CANCELLATION_EVENTS.has(event.type)) {
    // cancellation: back to free; billing_status='canceled'; queued work re-checks at run time and stops.
    return async () => ({ plan: "free" as PlanName, billingStatus: "canceled" as BillingStatus });
  }
  return null; // unhandled type: record event once, no change
}

/** Resolve org for an event using ONLY stored records. Returns null if we can't tie it to a known company. */
export async function resolveOrg(store: StripeBillingStore, event: StripeEvent): Promise<string | null> {
  if (event.type === CHECKOUT_COMPLETED || event.type === CHECKOUT_ASYNC_PAID || event.type === CHECKOUT_EXPIRED) {
    const sessionId = checkoutSessionId(event);
    if (!sessionId) return null;
    return store.findOrgByCheckoutSession(sessionId); // narrow; ignores event metadata entirely
  }
  if (event.type.startsWith("customer.subscription.")) {
    const subId = str(event.data.object.id);
    if (!subId) return null;
    return store.findOrgBySubscription(subId); // narrow; ignores event metadata entirely
  }
  return null; // other event types aren't org-scoped for us; no org -> nothing recorded; still ack.
}

/**
 * Apply a VERIFIED Stripe event. Returns outcome; never throws for unknown org/type (still ack to Stripe);
 * caller has already verified the signature.
 */
export async function applyStripeEvent(store: StripeBillingStore, event: StripeEvent): Promise<ApplyOutcome> {
  const orgId = await resolveOrg(store, event);
  if (!orgId) return { duplicate: false, applied: false, stale: false, orgId: "", reason: "unknown_org" };
  const resolver = changeResolverFor(event) ?? (async () => null);
  return store.applyEventOnce(orgId, event, resolver);
}

// ------------------------------------------------------------ Neon implementation ----
export type BillingRouter = Pick<TenantRouter, "forTenant">;

export class NeonBillingStore implements StripeBillingStore {
  constructor(private readonly router: BillingRouter, private readonly connectRaw: ConnectionFactory) {}

  async findOrgByCheckoutSession(sessionId: string): Promise<string | null> {
    return narrowLookup(this.connectRaw, `SELECT stripe_checkout_org($1) AS org_id`, sessionId);
  }

  async findOrgBySubscription(subscriptionId: string): Promise<string | null> {
    return narrowLookup(this.connectRaw, `SELECT stripe_subscription_org($1) AS org_id`, subscriptionId);
  }

  async applyEventOnce(orgId: string, event: StripeEvent, resolveChanges: ChangeResolver): Promise<ApplyOutcome> {
    // SET TENANT before changing plan (forTenant: BEGIN + set_config('app.tenant_id',$1,true) + COMMIT/ROLLBACK).
    return this.router.forTenant({ orgId, userId: "stripe-webhook", role: "owner" }, async (db) => {
      // 1) process each event once: insert event id ON CONFLICT DO NOTHING.
      const ins = await db.query(
        `INSERT INTO stripe_events (event_id, org_id, event_type, created) VALUES ($1,$2,$3,$4)
         ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
        [event.id, orgId, event.type, event.created],
      );
      if (ins.rows.length === 0) return { duplicate: true, applied: false, stale: false, orgId };

      // 2) ensure a company_billing row exists.
      await db.query(`INSERT INTO company_billing (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`, [orgId]);

      // 3) out-of-order guard input.
      const cur = await db.query(`SELECT last_stripe_event_created FROM company_billing WHERE org_id=$1`, [orgId]);
      const lastCreated = Number((cur.rows[0] as { last_stripe_event_created?: unknown } | undefined)?.last_stripe_event_created ?? 0) || 0;

      const changes = await resolveChanges(db, orgId);

      let applied = false; let stale = false;
      if (changes) {
        if (event.created < lastCreated) {
          stale = true; // event older than already-applied change -> ignore (event id still recorded once)
        } else {
          const res = await db.query(UPDATE_COMPANY_BILLING_SQL, updateParams(orgId, changes, event));
          applied = (res.rowCount ?? 0) > 0;
          stale = !applied;
        }
      }
      return { duplicate: false, applied, stale, orgId };
    });
  }
}

// guarded UPDATE: apply only if still newer-or-equal than last applied (race-safe). Explicit set-vs-untouched flags.
const UPDATE_COMPANY_BILLING_SQL = `
UPDATE company_billing SET
    plan = COALESCE($2, plan),
    billing_status = COALESCE($3, billing_status),
    stripe_customer_id = CASE WHEN $4::boolean THEN $5 ELSE stripe_customer_id END,
    stripe_subscription_id = CASE WHEN $6::boolean THEN $7 ELSE stripe_subscription_id END,
    stripe_checkout_session_id = CASE WHEN $8::boolean THEN $9 ELSE stripe_checkout_session_id END,
    last_stripe_event_created = $10,
    last_stripe_event_id = $11,
    plan_changed_at = now(), updated_at = now()
  WHERE org_id=$1 AND last_stripe_event_created <= $10`;

function updateParams(orgId: string, c: PlanChange, event: StripeEvent): unknown[] {
  return [
    orgId,
    c.plan ?? null,
    c.billingStatus ?? null,
    c.stripeCustomerId !== undefined, c.stripeCustomerId ?? null,
    c.stripeSubscriptionId !== undefined, c.stripeSubscriptionId ?? null,
    c.stripeCheckoutSessionId !== undefined, c.stripeCheckoutSessionId ?? null,
    event.created, event.id,
  ];
}

/** Run one no-tenant narrow SELECT on a bare connector connection. No rows besides org_id are read. */
export async function narrowLookup(connect: ConnectionFactory, sql: string, param: string): Promise<string | null> {
  const client = await connect();
  try {
    const res = await client.query(sql, [param]);
    const v = (res.rows[0] as { org_id?: unknown } | undefined)?.org_id;
    return typeof v === "string" && v.length > 0 ? v : null;
  } finally { await client.end().catch(() => {}); }
}

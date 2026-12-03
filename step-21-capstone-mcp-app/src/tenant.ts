import type { Client } from "pg";

export type Tier = "shared" | "dedicated";

// Resolved once per request, from the verified token and the tenants
// registry - never from a tool argument. Every tool, resource and
// prompt handler reads this, never orgId/userId/role directly off the
// request, so there's exactly one place a bug in resolving it could
// hide, not one per tool.
export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: Tier;
}

// Looked up with the SHARED connection, before we know which database
// a dedicated-tier company's own data lives in - this table is the one
// thing every tier's lookup starts from. New companies default to
// "shared" (the table's own column default) without needing a row at
// all: COALESCE falls back to that when none exists yet, so creating a
// company never requires a provisioning step just to use it.
export async function resolveTier(sharedClient: Client, orgId: string): Promise<Tier> {
  const result = await sharedClient.query<{ tier: Tier }>("select tier from tenants where org_id = $1", [
    orgId,
  ]);
  return result.rows[0]?.tier ?? "shared";
}

// Used only by the Stripe webhook (src/stripe.ts): a
// customer.subscription.* event carries Stripe's own customer id, not
// our org_id, and (unlike checkout.session.completed, whose session
// carries the metadata.orgId we set when creating it) has no other way
// back to a company. Looked up against the shared tenants table, the
// one place every company's control-plane row lives regardless of
// tier (see 0014_tenant_stripe_customer.sql) - never company_settings,
// which for a dedicated-tier company lives in its own database.
export async function findOrgByStripeCustomerId(sharedClient: Client, stripeCustomerId: string): Promise<string | null> {
  const result = await sharedClient.query<{ org_id: string }>(
    "select org_id from tenants where stripe_customer_id = $1",
    [stripeCustomerId],
  );
  return result.rows[0]?.org_id ?? null;
}

// Called once, the first time a company's Checkout session completes,
// so later webhook events (which only carry the Stripe customer id)
// can find their way back to this company via the lookup above. A
// company with no tenants row yet (every shared-tier company, until
// something gives it one) gets one here rather than requiring a
// separate provisioning step.
export async function recordStripeCustomerId(
  sharedClient: Client,
  orgId: string,
  stripeCustomerId: string,
): Promise<void> {
  await sharedClient.query(
    `insert into tenants (org_id, stripe_customer_id) values ($1, $2)
     on conflict (org_id) do update set stripe_customer_id = $2`,
    [orgId, stripeCustomerId],
  );
}

// A name that starts with the company, so two companies can never
// collide in the same KV namespace by accident - "org:<orgId>:..." for
// company-wide entries (settings, caches), or pass userId too for
// something scoped to one person within that company.
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

// A name for a Durable Object instance scoped to this company and user
// - never the company alone for anything holding one person's state,
// and never built from anything but the verified context.
export function tenantObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

// A name for a Durable Object instance scoped to the company alone,
// never a single user within it - CompanyUsage (step 20) is the one
// user of this today, since usage is metered and billed per company,
// not per signed-in member.
export function tenantCompanyObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}`;
}

// Carried with every queue message, Workflow run, task and event from
// step 12 onward - whatever handles it re-checks membership against
// this orgId/userId before touching anything, the same way every tool
// call does, rather than trusting that the envelope alone is enough.
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function buildEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: crypto.randomUUID() };
}

import { env } from "cloudflare:workers";
import Stripe from "stripe";
import { downgradeToFree, upgradeCompanyPlan, type Plan } from "./billing";
import { withSharedClient } from "./db";
import { findOrgByStripeCustomerId, recordStripeCustomerId, resolveTier } from "./tenant";
import { forTenant } from "./db";

declare global {
  namespace Cloudflare {
    interface Env {
      STRIPE_SECRET_KEY: string;
      STRIPE_WEBHOOK_SECRET: string;
      // Stripe Price ids (not secrets - an id names a price, it can't
      // spend money on its own) for the two paid plans, created once in
      // the Stripe test-mode dashboard. No price for "free" - there's
      // nothing to check out.
      STRIPE_PRICE_PRO: string;
      STRIPE_PRICE_TEAM: string;
    }
  }
}

// Cached per isolate - the client itself holds no per-request state.
// The package's own "workerd" export condition (confirmed in its
// package.json) resolves this plain `import Stripe from "stripe"` to
// its fetch-based Workers build automatically, so no manual
// `httpClient: Stripe.createFetchHttpClient()` override is needed the
// way older guides show.
let stripeClient: Stripe | undefined;

function getStripeClient(): Stripe {
  if (!stripeClient) {
    stripeClient = new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: Stripe.API_VERSION });
  }
  return stripeClient;
}

function priceIdForPlan(plan: "pro" | "team"): string {
  return plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
}

function planForPriceId(priceId: string): Plan | null {
  if (priceId === env.STRIPE_PRICE_PRO) return "pro";
  if (priceId === env.STRIPE_PRICE_TEAM) return "team";
  return null;
}

// Returns a Checkout URL the upgrade_plan tool hands back through a
// URL-mode elicitation - never a form that asks for card details
// itself (book lesson 20.17: the paid-plan check stays on the server,
// and no screen holds a checkout). client_reference_id and
// metadata.orgId are both set, redundantly, so
// checkout.session.completed can resolve the company straight from
// the session with no extra lookup - the only webhook event that has
// this luxury; customer.subscription.* events later only carry
// Stripe's own customer id (see tenant.ts's findOrgByStripeCustomerId).
export async function createUpgradeCheckoutUrl(orgId: string, plan: "pro" | "team"): Promise<string> {
  const session = await getStripeClient().checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceIdForPlan(plan), quantity: 1 }],
    client_reference_id: orgId,
    metadata: { orgId, plan },
    subscription_data: { metadata: { orgId, plan } },
    success_url: `${env.MCP_BASE_URL}/billing/success`,
    cancel_url: `${env.MCP_BASE_URL}/billing/cancel`,
  });
  if (!session.url) throw new Error("Stripe did not return a Checkout URL.");
  return session.url;
}

// Applies a resolved plan change against the right database for
// whichever tier that company is on - resolveTier + forTenant, same
// as every other tenant-scoped write in this server, never assumed to
// be "shared" just because most companies are.
async function applyPlanChange(
  orgId: string,
  change: { plan: Plan; stripeCustomerId: string; stripeSubscriptionId: string } | { downgrade: true },
): Promise<void> {
  const tier = await withSharedClient((client) => resolveTier(client, orgId));
  await forTenant({ orgId, userId: "", role: "", tier }, (client) =>
    "downgrade" in change
      ? downgradeToFree(client, orgId)
      : upgradeCompanyPlan(client, orgId, change.plan, change.stripeCustomerId, change.stripeSubscriptionId),
  );
}

// Verifies Stripe's signature (constructEventAsync, not the sync
// constructEvent - Workers has no Node crypto, only Web Crypto, which
// is what the async form uses) before trusting anything in the
// payload. Called from src/index.ts's fetch() for POST /stripe/webhook,
// outside requireMcpAuth entirely - Stripe authenticates with its own
// signature, not an MCP access token.
export async function handleStripeWebhook(request: Request): Promise<Response> {
  const payload = await request.text();
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return new Response("Missing Stripe-Signature header.", { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = await getStripeClient().webhooks.constructEventAsync(payload, signature, env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    return new Response(`Webhook signature verification failed: ${error instanceof Error ? error.message : error}`, {
      status: 400,
    });
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const orgId = session.client_reference_id ?? (session.metadata?.orgId as string | undefined);
      const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
      const subscriptionId =
        typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      const plan = session.metadata?.plan as Plan | undefined;
      if (!orgId || !customerId || !subscriptionId || !plan) {
        // Missing data means this wasn't a session our own
        // createUpgradeCheckoutUrl created - acknowledge it (200) so
        // Stripe doesn't retry forever, but don't apply anything.
        break;
      }
      await applyPlanChange(orgId, { plan, stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId });
      await withSharedClient((client) => recordStripeCustomerId(client, orgId, customerId));
      break;
    }
    case "customer.subscription.updated": {
      const subscription = event.data.object;
      const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
      const orgId = await withSharedClient((client) => findOrgByStripeCustomerId(client, customerId));
      const priceId = subscription.items.data[0]?.price.id;
      const plan = priceId ? planForPriceId(priceId) : null;
      if (!orgId || !plan) break;
      if (subscription.status === "active" || subscription.status === "trialing") {
        await applyPlanChange(orgId, { plan, stripeCustomerId: customerId, stripeSubscriptionId: subscription.id });
      } else {
        await applyPlanChange(orgId, { downgrade: true });
      }
      break;
    }
    case "customer.subscription.deleted": {
      const subscription = event.data.object;
      const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
      const orgId = await withSharedClient((client) => findOrgByStripeCustomerId(client, customerId));
      if (!orgId) break;
      await applyPlanChange(orgId, { downgrade: true });
      break;
    }
    default:
      // Every other event type (invoice.*, payment_intent.*, ...) is
      // outside what this step's plans need to react to - acknowledged
      // so Stripe stops retrying, nothing applied.
      break;
  }

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/postgres";
import { handleStripeWebhook } from "../../src/billing";

const WEBHOOK_SECRET = "whsec_test";
const RUN = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
const ORG_ID = `billing-webhook-demo-${RUN}`;
const SESSION_ID = `cs_billing_demo_${RUN}`;
const SUBSCRIPTION_ID = `sub_billing_demo_${RUN}`;
const CUSTOMER_ID = `cus_billing_demo_${RUN}`;

type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

type WebhookBody = { received: boolean; outcome?: string; ignored?: string };

async function signStripeSignature(payload: string, secret: string, timestamp: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

async function postWebhook(event: StripeEvent): Promise<Response> {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const header = await signStripeSignature(payload, WEBHOOK_SECRET, timestamp);
  return new Request("https://example.com/stripe/webhook", {
    method: "POST",
    headers: { "stripe-signature": header },
    body: payload
  });
}

async function webhookOutcome(event: StripeEvent): Promise<{ status: number; body: WebhookBody }> {
  const request = await postWebhook(event);
  const response = await handleStripeWebhook(request, {
    webhookSecret: WEBHOOK_SECRET,
    priceIds: { pro: "price_pro", team: "price_team" },
    databaseUrls: [env.HYPERDRIVE.connectionString]
  });
  const body = await response.json() as WebhookBody;
  return { status: response.status, body };
}

async function seedCheckoutSession(): Promise<void> {
  const conn = env.HYPERDRIVE.connectionString;
  await forTenant({ orgId: ORG_ID }, conn, async (client) => {
    await client.query(
      "INSERT INTO public.stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, 'pro') ON CONFLICT (session_id) DO NOTHING",
      [SESSION_ID, ORG_ID]
    );
  });
}

async function companyPlanRow(): Promise<{ plan_id: string; last_stripe_event_at: string } | null> {
  const conn = env.HYPERDRIVE.connectionString;
  return forTenant({ orgId: ORG_ID }, conn, async (client) => {
    const result = await client.query<{ plan_id: string; last_stripe_event_at: string }>(
      "SELECT plan_id, last_stripe_event_at::text AS \"last_stripe_event_at\" FROM public.company_plans WHERE org_id = $1",
      [ORG_ID]
    );
    return result.rows[0] ?? null;
  });
}

async function companyPlanFor(orgId: string): Promise<{ plan_id: string; last_stripe_event_at: string; updated_at: string } | null> {
  const conn = env.HYPERDRIVE.connectionString;
  return forTenant({ orgId }, conn, async (client) => {
    const result = await client.query<{ plan_id: string; last_stripe_event_at: string; updated_at: string }>(
      `SELECT plan_id, last_stripe_event_at::text AS "last_stripe_event_at", updated_at::text AS "updated_at"
       FROM public.company_plans WHERE org_id = $1`,
      [orgId]
    );
    return result.rows[0] ?? null;
  });
}

describe("Stripe webhook against the billing tables (live DB)", () => {
  it("applies a checkout session webhook once and treats a redelivery as a duplicate", async () => {
    await seedCheckoutSession();

    const applied = await webhookOutcome({
      id: `evt_billing_demo_1_${RUN}`,
      type: "checkout.session.completed",
      created: 1000,
      data: { object: { id: SESSION_ID, customer: CUSTOMER_ID, subscription: SUBSCRIPTION_ID } }
    });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ received: true, outcome: "applied" });

    // Redelivering the same event changes nothing.
    const duplicate = await webhookOutcome({
      id: `evt_billing_demo_1_${RUN}`,
      type: "checkout.session.completed",
      created: 1000,
      data: { object: { id: SESSION_ID, customer: CUSTOMER_ID, subscription: SUBSCRIPTION_ID } }
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toMatchObject({ received: true, outcome: "duplicate" });

    // The plan comes from the recorded session and the event timestamp is kept.
    const plan = await companyPlanRow();
    expect(plan?.plan_id).toBe("pro");
    expect(plan?.last_stripe_event_at).toBe("1000");

    // The ledger holds exactly one row for the event: it changed the plan once.
    const ledger = await forTenant({ orgId: ORG_ID }, env.HYPERDRIVE.connectionString, async (client) => {
      const result = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.stripe_events WHERE event_id = $1",
        [`evt_billing_demo_1_${RUN}`]
      );
      return result.rows[0]?.count;
    });
    expect(ledger).toBe("1");
  });

  it("ignores an event older than the plan change already applied", async () => {
    // This subscription belongs to the company from the checkout event, and the
    // event is older than the applied one (created 1000), so it must be stale.
    const stale = await webhookOutcome({
      id: `evt_billing_demo_2_${RUN}`,
      type: "customer.subscription.updated",
      created: 500,
      data: { object: { id: SUBSCRIPTION_ID, customer: CUSTOMER_ID, items: { data: [{ price: { id: "price_team" } }] } } }
    });
    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ received: true, outcome: "stale" });

    // The plan still is pro: the older event did not undo the newer one.
    const plan = await companyPlanRow();
    expect(plan?.plan_id).toBe("pro");
    expect(plan?.last_stripe_event_at).toBe("1000");
  });

  it("cannot change company B's plan when a session belongs to company A, even if event metadata names B", async () => {
    const orgA = `billing-isolation-org-a-${RUN}`;
    const orgB = `billing-isolation-org-b-${RUN}`;
    const sessionA = `cs_billing_isolation_a_${RUN}`;
    const conn = env.HYPERDRIVE.connectionString;

    await forTenant({ orgId: orgA }, conn, async (client) => {
      await client.query(
        "INSERT INTO public.stripe_checkout_sessions (session_id, org_id, plan_id) VALUES ($1, $2, 'pro') ON CONFLICT (session_id) DO NOTHING",
        [sessionA, orgA]
      );
    });
    await forTenant({ orgId: orgB }, conn, async (client) => {
      await client.query(
        `INSERT INTO public.company_plans (org_id, plan_id) VALUES ($1, 'free')
         ON CONFLICT (org_id) DO UPDATE SET plan_id = 'free'`,
        [orgB]
      );
    });

    const beforeB = await companyPlanFor(orgB);
    const result = await webhookOutcome({
      id: `evt_billing_isolation_1_${RUN}`,
      type: "checkout.session.completed",
      created: 2000,
      data: {
        object: {
          id: sessionA,
          customer: `cus_billing_isolation_${RUN}`,
          subscription: `sub_billing_isolation_a_${RUN}`,
          metadata: { org_id: orgB }
        }
      }
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ received: true, outcome: "applied" });

    // Company A's session upgrades A; company B stays on free with the same row.
    expect((await companyPlanFor(orgA))?.plan_id).toBe("pro");
    const afterB = await companyPlanFor(orgB);
    expect(afterB?.plan_id).toBe("free");
    expect(afterB?.updated_at).toBe(beforeB?.updated_at);
  });
});

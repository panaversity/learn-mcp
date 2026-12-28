// Step 20: `get_my_plan` + `upgrade_plan`.
//   get_my_plan: read-only; current plan + per-plan monthly limit + usage this month + reset; NO checkout inside;
//     upgrade link only in `default` listing mode; small widget `ui://my-plan`. No org/user input.
//   upgrade_plan: admin/OWNER only (re-checked against D1 every call); creates a Stripe Checkout session
//     SERVER-SIDE for the signed-in company; stores session id against the company in Neon; returns
//     `input_required` URL-mode elicitation to Stripe Checkout (NEVER a form for card details) + sealed
//     requestState; plain upgrade-link fallback for clients without elicitation; PLAN IS NOT CHANGED HERE —
//     only the verified Stripe webhook changes plan. NOT registered in `chatgpt` listing mode.
import { z } from "zod";
import type { McpServer, ServerContext, ClientCapabilities } from "@modelcontextprotocol/server";
import { inputRequired, CLIENT_CAPABILITIES_META_KEY, type CallToolResult, type InputRequiredResult } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { getCurrentMember, type TenantContext } from "../tenant/tenant.js";
import { tenantOrgObjectName } from "../tenant/tenant.js";
import type { TenantRouter } from "../tenant/router.js";
import { readCompanyPlan, readPlan } from "./company-billing.js";
import { usagePeriod, usageResetAtMs, isPaidPlan, isOwnerOrAdmin, type PlanName } from "./plans.js";
import { type ListingMode, dropsUpgradeLink } from "./listing.js";
import { upgradeLink, plainUpgradeFallback } from "./upgrade-link.js";
import { type RequestStateCodecForBilling, sealedArgs } from "./request-state.js";
import { createCheckoutSession, type StripeConfig } from "./stripe.js";
import type { UsageMeter } from "./usage-meter.js";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const GetMyPlanInput = z.object({}).strict();
export const GetMyPlanOutput = z
  .object({
    plan: z.enum(["free", "pro", "team"]),
    name: z.string(),
    monthly_limit: z.number().int().nonnegative().nullable(),
    usage_this_month: z.number().int().nonnegative(),
    remaining_this_month: z.number().int().nonnegative().nullable(),
    period: z.string(),
    resets_at: z.string(),
    billing_status: z.enum(["active", "past_due", "canceled"]),
    usage_share: z.number().nonnegative(),
    upgrade_url: z.string().nullable(),
    listing_mode: z.enum(["default", "chatgpt"]),
    checkout_in_widget: z.literal(false),
  })
  .strict();

export const UpgradePlanInput = z.object({ plan: z.enum(["pro", "team"]).describe("Paid plan to buy. free is not purchasable.") }).strict();

export const MY_PLAN_WIDGET_URI = "ui://my-plan";

export interface BillingToolDeps {
  tenant: TenantContext;
  router: TenantRouter;
  usageMeter: DurableObjectNamespace<UsageMeter>;
  authDb: D1Database;
  listingMode: ListingMode;
  baseUrl: string;
  /** Stripe secret key (Wrangler secret). If absent, upgrade_plan returns a recoverable error; no checkout created. */
  stripeSecretKey?: string;
  stripeApiBase?: string;             // test override
  requestStateCodec?: RequestStateCodecForBilling;
  nowMs?: () => number;
}

export function registerBillingTools(server: McpServer, deps: BillingToolDeps): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "My plan & usage",
      description:
        "Read-only: the signed-in company's current plan (free/pro/team), per-plan MONTHLY limit, usage this UTC month, " +
        "remaining, reset time, billing status, and (when allowed) an upgrade link that opens OUTSIDE the chat. " +
        "NO checkout inside; no org/user IDs accepted; no payment details.",
      inputSchema: GetMyPlanInput,
      outputSchema: GetMyPlanOutput,
      annotations: { ...READ },
      _meta: { ui: { resourceUri: MY_PLAN_WIDGET_URI } },
    },
    async () => {
      const now = deps.nowMs ? deps.nowMs() : Date.now();
      const period = usagePeriod(now);
      let billing, plan;
      try { ({ billing, plan } = await readCompanyPlan(deps.router, deps.tenant)); }
      catch { return { content: [{ type: "text" as const, text: "BILLING_UNAVAILABLE: could not read your plan; retry." }], isError: true as const }; }
      const meter = usageMeterFor(deps, deps.tenant.orgId);
      const snap = await meter.peek(period, plan.monthlyLimit);
      const used = snap.used;
      const limit = plan.monthlyLimit;
      const remaining = limit === null ? null : Math.max(0, limit - used);
      const dropLink = dropsUpgradeLink(deps.listingMode);
      const link = dropLink ? null : upgradeLink(deps.baseUrl, plan.plan === "free" ? "pro" : plan.plan === "pro" ? "team" : undefined, deps.tenant.orgId);
      const structured = {
        plan: plan.plan,
        name: plan.name,
        monthly_limit: limit,
        usage_this_month: used,
        remaining_this_month: remaining,
        period,
        resets_at: new Date(usageResetAtMs(now)).toISOString(),
        billing_status: billing.billingStatus,
        usage_share: limit ? Math.min(1, used / limit) : 0,
        upgrade_url: dropLink || plan.plan === "team" ? null : link,
        listing_mode: deps.listingMode,
        checkout_in_widget: false as const,
      };
      return { content: [{ type: "text" as const, text: summarize(structured) }], structuredContent: structured };
    },
  );

  // In `chatgpt` listing mode, `upgrade_plan` is NOT registered (no upgrade promotion / no checkout link).
  if (!dropsUpgradeLink(deps.listingMode)) {
    server.registerTool(
      "upgrade_plan",
      {
        title: "Upgrade plan (Stripe Checkout)",
        description:
          "OWNER/ADMIN ONLY. Start a Stripe Checkout session (TEST MODE) server-side for the signed-in company to buy `plan`. " +
          "Returns `input_required` URL-mode elicitation to open Stripe Checkout OUTSIDE the chat; NEVER a form for card details. " +
          "Plain upgrade-link fallback for clients without elicitation. PLAN CHANGES ONLY when Stripe verified webhook arrives - " +
          "this tool does NOT change the company's plan. No org/user IDs accepted.",
        inputSchema: UpgradePlanInput,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async (args, ctx) => upgradePlan(deps, args as { plan: PlanName }, ctx),
    );
  }
}

function summarize(s: { plan: string; name: string; usage_this_month: number; monthly_limit: number | null; period: string; resets_at: string; upgrade_url: string | null }): string {
  const limit = s.monthly_limit === null ? "unlimited" : String(s.monthly_limit);
  const base = `Plan "${s.plan}" (${s.name}); used ${s.usage_this_month} of ${limit} this month (${s.period}); resets ${s.resets_at}.`;
  return s.upgrade_url ? `${base} Upgrade outside chat: ${s.upgrade_url}` : base;
}

function usageMeterFor(deps: BillingToolDeps, orgId: string): DurableObjectStub<UsageMeter> {
  return deps.usageMeter.get(deps.usageMeter.idFromName(tenantOrgObjectName(orgId)));
}

async function upgradePlan(deps: BillingToolDeps, args: { plan: PlanName }, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> {
  const err = (code: string, msg: string) => ({ content: [{ type: "text" as const, text: `${code}: ${msg}` }], isError: true as const });

  // re-check current membership + owner/admin against D1 right before the consequential action.
  let memberRole = "";
  try {
    const member = await getCurrentMember(deps.authDb, deps.tenant);
    memberRole = member.role;
  } catch {
    return err("FORBIDDEN", "Active membership in this company is required.");
  }
  if (!isOwnerOrAdmin(memberRole)) {
    return err("FORBIDDEN", "Only an owner or admin of this company can start a plan upgrade. Ask an owner/admin.");
  }

  const target = args.plan;
  if (!isPaidPlan(target)) return err("INVALID_PLAN", "Only pro or team can be purchased.");

  // Stripe must be configured (Wrangler secret); no checkout without it; no fake session.
  if (!deps.stripeSecretKey) return err("STRIPE_NOT_CONFIGURED", "Stripe is not configured on this server (STRIPE_SECRET_KEY). No checkout was created.");

  // plan + its Stripe price id from Neon (not from input).
  const planRow = await deps.router.forTenant(deps.tenant, async (db) => readPlan(db, target));
  if (!planRow.stripePriceId) return err("STRIPE_PRICE_MISSING", `No Stripe price id configured for plan '${target}' in Neon. No checkout was created.`);

  const orgId = deps.tenant.orgId;
  const base = deps.baseUrl.replace(/\/$/, "");
  const successUrl = `${base}/billing/success?session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${base}/billing/cancel`;

  // remember current Stripe customer for THIS company.
  const { billing } = await readCompanyPlan(deps.router, deps.tenant);

  let session;
  try {
    session = await createCheckoutSession(
      { secretKey: deps.stripeSecretKey, apiBase: deps.stripeApiBase } satisfies StripeConfig,
      {
        plan: target,
        priceId: planRow.stripePriceId,
        successUrl,
        cancelUrl,
        customerId: billing.stripeCustomerId,
        // metadata is harmless audit info; webhook org resolution NEVER reads it.
        metadata: { plan: target }, // NOT org; org comes from OUR stored record.
      },
    );
  } catch (e) {
    return err("STRIPE_ERROR", (e instanceof Error ? e.message : "Stripe checkout creation failed.") + " No checkout was created.");
  }
  if (!session.url) return err("STRIPE_ERROR", "Stripe returned no checkout URL. No checkout was created.");

  // record session id against company in Neon (RLS + tenant set); plan applied later ONLY by webhook.
  try {
    await deps.router.forTenant(deps.tenant, async (db) => {
      await db.query(
        `INSERT INTO stripe_checkout_sessions (session_id, org_id, plan, status, created_by)
         VALUES ($1,$2,$3,'created',$4) ON CONFLICT (session_id) DO NOTHING`,
        [session.id, orgId, target, deps.tenant.userId],
      );
      await db.query(
        `INSERT INTO company_billing (org_id, stripe_checkout_session_id) VALUES ($1,$2)
         ON CONFLICT (org_id) DO UPDATE SET stripe_checkout_session_id=$2, updated_at=now()`,
        [orgId, session.id],
      );
    });
  } catch {
    return err("BILLING_STORAGE", "Could not record the checkout session; no plan was changed. Retry.");
  }

  // sealed requestState for correlation (org+user+tool+args+kind+expiry); NOT a plan change.
  let requestState: string | undefined;
  if (deps.requestStateCodec) {
    requestState = await deps.requestStateCodec.mint({
      kind: "upgrade", orgId, userId: deps.tenant.userId, tool: "upgrade_plan", argsCanonical: sealedArgs(args),
      targetPlan: target, checkoutSessionId: session.id,
    }, ctx);
  }

  const message =
    `Open Stripe Checkout (TEST MODE) OUTSIDE the chat to upgrade this company to ${planRow.name}. ` +
    `Your plan changes only after Stripe confirms payment via a verified webhook. No card details are entered here.`;

  // plain upgrade-link fallback text ALWAYS includes the link (works for clients without elicitation).
  const fallback = plainUpgradeFallback(session.url, planRow.name);

  if (clientSupportsElicitation(ctx)) {
    return inputRequired({
      inputRequests: {
        upgrade_checkout: inputRequired.elicitUrl({ message, url: session.url }),
      },
      requestState,
      // note: plain link is in `message`; not a card form.
    });
  }
  // fallback: NOT input_required; a plain result with a working link. Still no plan change here.
  return { content: [{ type: "text" as const, text: `${message}\n${fallback}` }], structuredContent: { upgrade_url: session.url, checkout_session_id: session.id, plan_changed: false } };
}

function clientSupportsElicitation(ctx: ServerContext): boolean {
  const meta = (ctx.mcpReq as { _meta?: Record<string, unknown> })._meta;
  const caps = meta?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  return !!caps?.elicitation;
}

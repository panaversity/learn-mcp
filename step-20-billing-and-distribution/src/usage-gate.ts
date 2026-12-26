import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { resource } from "./auth";
import {
  createStripeCheckoutSession,
  getCompanyBilling,
  recordCheckoutSession,
  stripeSettingsFromEnv,
  type PaidPlanId
} from "./billing";
import { billingPeriod, orgBillingFor, toolUnitCost, type UsageResult } from "./org-billing";
import type { ToolTenantContext } from "./tenant";

/**
 * Per-tool-call plan and usage check.
 *
 * Installed before any tool is registered, so every tool call is checked in one
 * place: verify the company's plan from Neon, then reserve the call's units in
 * the company's OrgBilling Durable Object. If the plan's monthly allowance is
 * exhausted, the handler never runs and the model gets a clear, recoverable
 * message with a plain upgrade link that opens outside the chat.
 *
 * Billing tools cost 0 units, so a company at its limit can still call
 * get_my_plan and upgrade_plan. Multi-round elicitation retries
 * (`inputResponses` present) are not charged a second time.
 */

type AnyToolHandler = (args: unknown, ctx: ServerContext) => unknown;
type AnyRegisterTool = (
  name: string,
  config: Record<string, unknown>,
  cb: AnyToolHandler
) => unknown;

export type UsageGateOptions = {
  tenant: ToolTenantContext;
  databaseUrl: string | undefined;
  orgBilling: DurableObjectNamespace;
  enabled: boolean;
  /** ChatGPT listings keep the limits but must not promote plans or checkout. */
  chatgptMode?: boolean;
  /** Informational (non-transactional) plans page for ChatGPT listings. */
  plansInfoUrl?: string;
  /** Overridden in tests so a blocked call never talks to Stripe. */
  makeUpgradeLink?: (
    tenant: ToolTenantContext,
    databaseUrl: string,
    plan: PaidPlanId
  ) => Promise<string | null>;
};

/** Next paid plan for a company whose allowance is used up, if any. */
function nextPaidPlan(current: string): PaidPlanId | null {
  if (current === "free") return "pro";
  if (current === "pro") return "team";
  return null;
}

/**
 * Best effort: create a server-side Checkout session and return its plain URL.
 * The plan changes only when Stripe's webhook confirms payment. Any Stripe or
 * database failure is swallowed so the quota message is always returned.
 */
async function plainUpgradeLink(
  tenant: ToolTenantContext,
  databaseUrl: string,
  plan: PaidPlanId
): Promise<string | null> {
  try {
    const settings = stripeSettingsFromEnv();
    const priceId = settings.priceIds[plan];
    if (!settings.secretKey || !priceId) return null;
    const billing = await getCompanyBilling(tenant, databaseUrl);
    const origin = new URL(resource).origin;
    const session = await createStripeCheckoutSession({
      secretKey: settings.secretKey,
      priceId,
      orgId: tenant.orgId,
      customerId: billing.customerId,
      successUrl: `${origin}/billing/success`,
      cancelUrl: `${origin}/billing/cancel`
    });
    await recordCheckoutSession(tenant, databaseUrl, { id: session.id, planId: plan });
    return session.url;
  } catch (error) {
    console.error("upgrade link failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

function limitMessage(
  planName: string,
  result: UsageResult,
  upgradeUrl: string | null,
  chatgptMode: boolean,
  plansInfoUrl?: string
): string {
  if (chatgptMode) {
    // OpenAI guideline 5.1: explain the entitlement limit, never display plans,
    // promote an upgrade, or link to checkout. An informational plans page is
    // permitted, but must not initiate an upgrade or purchase.
    const lines = [
      `This feature is not available with your company's current monthly allowance (${result.used} of ${result.limit} units used in ${result.period}). This call was not run and no units were charged.`
    ];
    if (plansInfoUrl) lines.push(`Plan information: ${plansInfoUrl}`);
    return lines.join("\n");
  }
  const lines = [
    `PLAN_LIMIT_REACHED: ${planName} includes ${result.limit} usage units per month, and this company has used all ${result.used} for ${result.period}. This call (${result.cost} units) was not run and no units were charged.`,
    "To continue, upgrade the company's plan: ask to upgrade to Pro or Team, or open this checkout link in a browser outside the chat. The plan changes only after Stripe confirms the payment."
  ];
  if (upgradeUrl) lines.push(`Upgrade link: ${upgradeUrl}`);
  return lines.join("\n");
}

async function usageDenial(
  options: UsageGateOptions,
  name: string,
  args: unknown,
  ctx: ServerContext
): Promise<{ content: [{ type: "text"; text: string }]; isError: true } | undefined> {
  if (!options.databaseUrl) return undefined;
  if (ctx.mcpReq.inputResponses !== undefined) return undefined;

  const cost = toolUnitCost(name, args);
  if (cost === 0) return undefined;

  const billing = await getCompanyBilling(options.tenant, options.databaseUrl);
  let result: UsageResult;
  try {
    result = await orgBillingFor(options.tenant.orgId, options.orgBilling).takeUnits({
      period: billingPeriod(),
      limit: billing.monthlyUnits,
      cost,
      tool: name
    });
  } catch (error) {
    // A billing failure must not silently make the plan free; refuse the call.
    console.error("usage check failed:", error instanceof Error ? error.name : "UnknownError");
    return {
      content: [{ type: "text", text: "Could not check this company's usage right now. Nothing was run; try again shortly." }],
      isError: true
    };
  }
  if (result.allowed) return undefined;

  if (options.chatgptMode) {
    return {
      content: [{ type: "text", text: limitMessage(billing.name, result, null, true, options.plansInfoUrl) }],
      isError: true
    };
  }
  const upgrade = nextPaidPlan(billing.planId);
  const link = upgrade
    ? await (options.makeUpgradeLink ?? plainUpgradeLink)(options.tenant, options.databaseUrl, upgrade)
    : null;
  return {
    content: [{ type: "text", text: limitMessage(billing.name, result, link, false) }],
    isError: true
  };
}

/**
 * Wrap `server.registerTool` so every registered handler begins with the plan
 * and usage check. The SDK has no public middleware hook for tools/call.
 */
export function installUsageGate(server: McpServer, options: UsageGateOptions): void {
  if (!options.enabled) return;
  const original = server.registerTool.bind(server) as unknown as AnyRegisterTool;
  const wrapped: AnyRegisterTool = (name, config, cb) =>
    original(name, config, async (args, ctx) => {
      const denial = await usageDenial(options, name, args, ctx);
      if (denial) return denial;
      return cb(args, ctx);
    });
  (server as unknown as { registerTool: AnyRegisterTool }).registerTool = wrapped;
}

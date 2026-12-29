import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createCheckoutSession, getCompanyBilling, recordCheckoutSession, stripeSettingsFromEnv, PAID_PLAN_IDS } from "./billing";
import { billingPeriod, orgBillingFor } from "./org-billing";
import { checkWriteLimit } from "./user-state";
import { hashArguments, type ConfirmationCodec, type ConfirmationPayload } from "./confirmations";
import { readScope, writeScope } from "./scopes";
import type { ToolTenantContext } from "./tenant";
import { WIDGET_URIS } from "./widgets.generated";
import { resource } from "./auth";

export function registerBillingTools(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined, userState: DurableObjectNamespace, orgBilling: DurableObjectNamespace, confirmations: ConfirmationCodec): void {
  const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  server.registerTool("get_my_plan", {
    title: "Get company plan and usage",
    description: "Show the signed-in company's plan, monthly usage, remaining allowance, and price.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ scope: z.literal("verified signed-in company"), plan: z.enum(["free", "pro", "team"]), name: z.string(), monthlyUnits: z.number(), used: z.number(), remaining: z.number(), priceCents: z.number(), period: z.string() }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope,
    _meta: { ui: { resourceUri: WIDGET_URIS.plan } }
  }, async () => {
    const plan = await getCompanyBilling({ orgId: tenant.orgId, databaseUrl });
    const period = billingPeriod(); const usage = await orgBillingFor(tenant.orgId, orgBilling).usage(period);
    const result = { scope: "verified signed-in company" as const, plan: plan.planId, name: plan.name, monthlyUnits: plan.monthlyUnits, used: usage.used, remaining: Math.max(0, plan.monthlyUnits - usage.used), priceCents: plan.priceCents, period };
    return { content: [{ type: "text" as const, text: `${plan.name}: ${usage.used} of ${plan.monthlyUnits} units used this month.` }], structuredContent: result };
  });
  server.registerTool("get_my_usage", {
    title: "Get company usage",
    description: "Show current company usage and remaining monthly units.", inputSchema: z.object({}).strict(),
    outputSchema: z.object({ period: z.string(), used: z.number(), limit: z.number(), remaining: z.number() }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }, scopeChallenge: readScope
  }, async () => {
    const plan = await getCompanyBilling({ orgId: tenant.orgId, databaseUrl }); const period = billingPeriod();
    const usage = await orgBillingFor(tenant.orgId, orgBilling).usage(period);
    const result = { period, used: usage.used, limit: plan.monthlyUnits, remaining: Math.max(0, plan.monthlyUnits - usage.used) };
    return { content: [{ type: "text" as const, text: `${result.used}/${result.limit} units used.` }], structuredContent: result };
  });
  server.registerTool("upgrade_plan", {
    title: "Upgrade company plan",
    description: "Owner only. Start Stripe Checkout for a paid plan; card details stay on Stripe. The plan changes only after Stripe confirms payment.",
    inputSchema: z.object({ plan: z.enum(PAID_PLAN_IDS) }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }, scopeChallenge: writeScope
  }, async ({ plan }, ctx) => {
    if (tenant.role !== "owner") return fail("Only a company owner can upgrade the plan.");
    if (!databaseUrl) return fail("Billing database is not configured.");
    const args = await hashArguments({ plan });
    const state = ctx.mcpReq.requestState<ConfirmationPayload>();
    if (state || ctx.mcpReq.inputResponses !== undefined) {
      if (!state || state.tool !== "upgrade_plan" || state.args !== args) return fail("This checkout response does not match the original request. Call upgrade_plan again.");
      return { content: [{ type: "text" as const, text: "Checkout was opened. Check get_my_plan after Stripe confirms payment." }] };
    }
    const limited = await checkWriteLimit(tenant, userState); if (!limited.allowed) return fail(limited.message);
    const settings = stripeSettingsFromEnv(env as unknown as Record<string, string | undefined>);
    if (!settings.secretKey || !settings.priceIds[plan]) return fail("Stripe test-mode billing is not configured.");
    try {
      const checkout = await createCheckoutSession(settings, { orgId: tenant.orgId, planId: plan, successUrl: `${new URL(resource).origin}/billing/success`, cancelUrl: `${new URL(resource).origin}/billing/cancel` });
      await recordCheckoutSession(databaseUrl, { orgId: tenant.orgId, sessionId: checkout.sessionId, planId: plan });
      const requestState = await confirmations.mint({ tool: "upgrade_plan", args, action: `Open Stripe Checkout for ${plan}.` }, ctx);
      const capabilities = server.server.getClientCapabilities() as { elicitation?: { url?: unknown } } | undefined;
      if (capabilities?.elicitation?.url) return inputRequired({ requestState, inputRequests: { checkout: inputRequired.elicitUrl({ message: `Open Stripe Checkout for the ${plan} plan.`, url: checkout.url }) } });
      return { content: [{ type: "text" as const, text: `Open Stripe Checkout to continue: ${checkout.url}` }] };
    } catch (error) {
      console.error("upgrade_plan failed", error instanceof Error ? error.name : "UnknownError");
      return fail("Could not create Stripe Checkout. No payment was taken; try again.");
    }
  });
}

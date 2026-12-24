import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { resource } from "./auth";
import {
  PAID_PLAN_IDS,
  createStripeCheckoutSession,
  getCompanyBilling,
  recordCheckoutSession,
  stripeSettingsFromEnv
} from "./billing";
import { hashArguments, type ConfirmationCodec, type ConfirmationPayload } from "./confirmations";
import { billingPeriod, orgBillingFor } from "./org-billing";
import { readScope, writeScope } from "./scopes";
import type { ToolTenantContext } from "./tenant";
import { checkWriteLimit } from "./user-state";
import { WIDGET_URIS } from "./widgets.generated";

/**
 * Billing tools.
 *
 * get_my_plan is read-only and shows the company's plan and this month's usage.
 * upgrade_plan starts a Stripe Checkout session on the server, for the signed-in
 * company only, and hands back a URL-mode elicitation sealed with the step 16
 * requestState codec. The plan changes only when Stripe's webhook says the
 * payment succeeded.
 */

const upgradeInputSchema = z.object({
  plan: z.enum(PAID_PLAN_IDS).describe("The paid plan to buy: pro or team.")
}).strict();

const myPlanSchema = z.object({
  scope: z.literal("verified signed-in company"),
  plan: z.enum(["free", "pro", "team"]),
  name: z.string(),
  monthlyUnits: z.number(),
  used: z.number(),
  remaining: z.number(),
  period: z.string(),
  priceCents: z.number(),
  updatedAt: z.string().nullable()
});

function toolError(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/**
 * URL-mode elicitation is a capability of its own: a client may support the
 * form mode and not the URL mode, so both are checked separately.
 */
export function supportsUrlElicitation(server: McpServer): boolean {
  const capabilities = server.server.getClientCapabilities() as { elicitation?: unknown } | undefined;
  const elicitation = capabilities?.elicitation;
  return Boolean(elicitation && typeof elicitation === "object" && "url" in elicitation);
}

export function registerBillingTools(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  userState: DurableObjectNamespace,
  orgBilling: DurableObjectNamespace,
  confirmations: ConfirmationCodec,
  chatgptMode: boolean
): void {
  if (chatgptMode) {
    // OpenAI guideline 5.1: no plans, no upgrade promotion, no checkout link.
    // Keep a read-only usage tool so the company can still see its allowance.
    server.registerTool("get_my_usage", {
      title: "Get my monthly usage",
      description: "Show this company's monthly usage allowance, units used and units remaining for the current month. Read-only; the company comes from the verified token, never from input.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        scope: z.literal("verified signed-in company"),
        period: z.string(),
        limit: z.number(),
        used: z.number(),
        remaining: z.number()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false },
      scopeChallenge: readScope
    }, async () => {
      if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
      try {
        const billing = await getCompanyBilling(tenant, databaseUrl);
        const period = billingPeriod();
        const usage = await orgBillingFor(tenant.orgId, orgBilling).usage(period);
        const remaining = Math.max(0, billing.monthlyUnits - usage.used);
        return {
          content: [{
            type: "text",
            text: `${usage.used} of ${billing.monthlyUnits} monthly usage units used in ${period} (${remaining} remaining).`
          }],
          structuredContent: {
            scope: "verified signed-in company" as const,
            period,
            limit: billing.monthlyUnits,
            used: usage.used,
            remaining
          }
        };
      } catch (error) {
        console.error("get_my_usage failed:", error instanceof Error ? error.name : "UnknownError");
        return toolError("Could not read this company's usage right now. Try again shortly.");
      }
    });
    return;
  }

  server.registerTool("get_my_plan", {
    title: "Get my plan",
    description: "Show the signed-in company's plan, this month's usage and remaining units, and its price. Read-only; the company comes from the verified token, never from input. Renders as a plan widget in MCP Apps clients.",
    inputSchema: z.object({}).strict(),
    outputSchema: myPlanSchema,
    _meta: { ui: { resourceUri: WIDGET_URIS["plan"] } },
    annotations: { readOnlyHint: true, destructiveHint: false },
    scopeChallenge: readScope
  }, async () => {
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
    try {
      const billing = await getCompanyBilling(tenant, databaseUrl);
      const period = billingPeriod();
      const usage = await orgBillingFor(tenant.orgId, orgBilling).usage(period);
      const price = billing.priceCents > 0 ? `$${(billing.priceCents / 100).toFixed(2)} USD per month` : "free";
      const remaining = Math.max(0, billing.monthlyUnits - usage.used);
      const text = `${billing.name} plan: ${usage.used} of ${billing.monthlyUnits} monthly usage units used in ${period} (${remaining} remaining), ${price}.`;
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          scope: "verified signed-in company" as const,
          plan: billing.planId,
          name: billing.name,
          monthlyUnits: billing.monthlyUnits,
          used: usage.used,
          remaining,
          period,
          priceCents: billing.priceCents,
          updatedAt: billing.updatedAt
        }
      };
    } catch (error) {
      console.error("get_my_plan failed:", error instanceof Error ? error.name : "UnknownError");
      return toolError("Could not read this company's plan right now. Try again shortly.");
    }
  });

  server.registerTool("upgrade_plan", {
    title: "Upgrade plan",
    description: "Admin only (company owner or admin). Start a Stripe Checkout for the pro or team plan of the signed-in company. Opens Stripe's payment page outside the chat; card details never pass through the chat. The plan changes only after Stripe confirms the payment. Clients without URL elicitation get the checkout link as text.",
    inputSchema: upgradeInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    scopeChallenge: writeScope
  }, async ({ plan }, ctx) => {
    if (tenant.role !== "admin") return toolError("Only a company owner or admin can change the plan.");
    if (!databaseUrl) return toolError("Sales database is not configured. Bind HYPERDRIVE for this Worker.");

    const argsHash = await hashArguments({ plan });
    const matches = (payload: ConfirmationPayload | undefined): boolean =>
      payload !== undefined && payload.tool === "upgrade_plan" && payload.args === argsHash;

    // Second round: the person answered the URL elicitation (opened or dismissed
    // Stripe's page). The sealed state must match this company, user, method
    // and plan. Nothing has changed yet; the webhook applies the payment.
    const state = ctx.mcpReq.requestState<ConfirmationPayload>();
    if (ctx.mcpReq.inputResponses !== undefined || state !== undefined) {
      if (state === undefined || !matches(state)) {
        return toolError("This checkout request is missing or does not match your original upgrade. Call upgrade_plan again to start a new checkout.");
      }
      return {
        content: [{
          type: "text",
          text: "Checkout was opened. Your plan updates as soon as Stripe confirms the payment; call get_my_plan to check."
        }]
      };
    }

    const settings = stripeSettingsFromEnv();
    const priceId = settings.priceIds[plan];
    if (!settings.secretKey || !priceId) {
      return toolError("Billing is not configured on this server yet. Ask the administrator to set the Stripe keys.");
    }

    const limited = await checkWriteLimit(tenant, userState);
    if (!limited.allowed) return toolError(limited.message);

    try {
      const current = await getCompanyBilling(tenant, databaseUrl);
      const origin = new URL(resource).origin;
      const session = await createStripeCheckoutSession({
        secretKey: settings.secretKey,
        priceId,
        orgId: tenant.orgId,
        customerId: current.customerId,
        successUrl: `${origin}/billing/success`,
        cancelUrl: `${origin}/billing/cancel`
      });
      await recordCheckoutSession(tenant, databaseUrl, { id: session.id, planId: plan });

      const message = `Pay for the ${plan} plan on Stripe's page. Your plan updates only after Stripe confirms the payment.`;
      const sealed = await confirmations.mint(
        { tool: "upgrade_plan", args: argsHash, action: `Opening Stripe Checkout for the ${plan} plan.` },
        ctx
      );
      if (supportsUrlElicitation(server)) {
        return inputRequired({
          requestState: sealed,
          inputRequests: { open_checkout: inputRequired.elicitUrl({ message, url: session.url }) }
        });
      }
      return { content: [{ type: "text", text: `${message} Open this link in a browser: ${session.url}` }] };
    } catch (error) {
      // Never the Stripe key or the response body.
      console.error("upgrade_plan failed:", error instanceof Error ? error.name : "UnknownError");
      return toolError("Could not start the checkout right now. Nothing was charged. Try again shortly.");
    }
  });
}

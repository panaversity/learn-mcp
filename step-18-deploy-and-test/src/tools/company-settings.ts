import type { McpServer } from "@modelcontextprotocol/server";
import { needs, SCOPE } from "../auth/scopes";
import { z } from "zod";
import { CURRENCIES, getSettings, settingsSchema, updateSettings } from "../settings/store";
import type { TenantContext } from "../tenant";
import { adminOnly, toolError, withErrorHandling } from "./errors";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function summary(prefix: string, s: z.infer<typeof settingsSchema>): string {
  return `${prefix} Currency ${s.currency}, fiscal year starts in ${MONTHS[s.fiscal_year_start_month - 1]}, large-sale threshold ${s.sales_threshold.toLocaleString("en-US")} ${s.currency}, monthly sales target ${s.monthly_sales_target === null ? "none" : `$${s.monthly_sales_target.toLocaleString("en-US")}`}${s.is_default ? " (defaults: never changed)" : ""}.`;
}

/** Any member may read their company's settings. */
export function registerGetCompanySettings(server: McpServer, kv: KVNamespace, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Return the signed-in company's settings: the currency amounts are reported in, the month its fiscal year starts, the order total from which a sale counts as large, and the monthly sales target (in US dollars) whose crossing sends the sales.threshold_reached event. Use it before answering questions about fiscal years or large sales, or when the user asks about their settings. Only this company's settings; it changes nothing.",
      inputSchema: z.object({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    withErrorHandling("get_company_settings", async () => {
      const { settings } = await getSettings(kv, databaseUrl, tenant);
      return { content: [{ type: "text", text: summary(`${tenant.orgName}'s settings:`, settings) }], structuredContent: settings };
    }, { tenant }),
  );
}

const updateInput = z
  .object({
    currency: z.enum(CURRENCIES).optional().describe("ISO 4217 code to report amounts in."),
    fiscal_year_start_month: z.number().int().min(1, "Use a month number from 1 (January) to 12.").max(12, "Use a month number from 1 (January) to 12.").optional().describe("Month the fiscal year starts: 1 = January ... 12 = December."),
    sales_threshold: z.number().min(0, "The threshold can't be negative.").max(100_000_000).optional().describe("Order total, in the company's currency, from which a sale counts as large."),
    monthly_sales_target: z
      .number()
      .min(0, "The target can't be negative.")
      .max(100_000_000)
      .optional()
      .describe("Monthly sales target in US dollars. The first order that takes a month's sales to it sends the sales.threshold_reached event (once per month). 0 removes the target."),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Give at least one setting to change: currency, fiscal_year_start_month, sales_threshold or monthly_sales_target.");

/** Admins only: change one or more settings. */
export function registerUpdateCompanySettings(server: McpServer, kv: KVNamespace, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings (admins only)",
      description:
        "Change the signed-in company's settings: currency, fiscal year start month (1-12), large-sale threshold and monthly sales target (0 removes it). Give only the settings to change; the others stay as they are. Only company admins may use this; for members it returns a permission error. Confirm the new values with the user before calling. Changing the currency only changes the label amounts are reported in; it doesn't convert any prices.",
      inputSchema: updateInput,
      outputSchema: settingsSchema,
      // Not destructive (nothing is lost, the old values can be set again) and
      // idempotent (the same change twice gives the same result).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // Step 16: the token must carry this scope (src/auth/scopes.ts); HTTP 403 otherwise.
      scopeChallenge: needs(SCOPE.admin),
    },
    withErrorHandling("update_company_settings", async (change: z.infer<typeof updateInput>) => {
      const refused = adminOnly(tenant, "change the company's settings");
      if (refused) return refused;
      // 0 means "no target", stored as null.
      const { monthly_sales_target, ...rest } = change;
      const settings = await updateSettings(kv, databaseUrl, tenant, {
        ...rest,
        ...(monthly_sales_target !== undefined && { monthly_sales_target: monthly_sales_target === 0 ? null : monthly_sales_target }),
      });
      if (!settings) return toolError("The settings could not be saved. Try again.");
      // Who changed what, never the values themselves beyond the field names.
      console.log(JSON.stringify({ event: "company_settings_updated", org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, fields: Object.keys(change) }));
      return { content: [{ type: "text", text: summary(`Saved. ${tenant.orgName}'s settings are now:`, settings) }], structuredContent: settings };
    }, { writes: true, scope: SCOPE.admin, tenant, checkWith: "get_company_settings" }),
  );
}

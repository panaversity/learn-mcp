import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { tenantKey, type ToolTenantContext } from "./tenant";

const currencySchema = z.string().trim().regex(/^[A-Z]{3}$/, "Use a three-letter uppercase currency code such as USD.");

const fiscalYearStartSchema = z.string().trim().regex(
  /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/,
  "Use a valid MM-DD fiscal year start."
).refine((value) => {
  const [month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(2000, month - 1, day)).getUTCDate() === day;
}, "Use a valid MM-DD fiscal year start.");

const salesThresholdSchema = z.number().finite().nonnegative().max(1_000_000_000_000);

export const companySettingsInputSchema = z.object({
  currency: currencySchema.describe("Three-letter uppercase currency code, for example USD."),
  fiscalYearStart: fiscalYearStartSchema.describe("Fiscal year start as MM-DD, for example 04-01."),
  salesThreshold: salesThresholdSchema.describe("Non-negative sales amount that counts as a large order.")
}).strict();

export const companySettingsSchema = z.object({
  scope: z.literal("verified signed-in company"),
  configured: z.boolean(),
  currency: currencySchema,
  fiscalYearStart: fiscalYearStartSchema,
  salesThreshold: z.number(),
  updatedAt: z.string().nullable()
});

export type CompanySettings = z.infer<typeof companySettingsSchema>;
export type CompanySettingsInput = z.infer<typeof companySettingsInputSchema>;
export type SettingsKv = Pick<KVNamespace<string>, "get" | "put" | "delete">;

const settingsRowSchema = z.object({
  currency: z.string(),
  fiscalYearStart: z.string(),
  salesThreshold: z.number(),
  updatedAt: z.string()
});

const defaults = {
  currency: "USD",
  fiscalYearStart: "01-01",
  salesThreshold: 10_000
};

function settingsCacheKey(tenant: ToolTenantContext): string {
  return tenantKey(tenant, "settings");
}

async function readCachedSettings(kv: SettingsKv, tenant: ToolTenantContext): Promise<CompanySettings | null> {
  const cached = await kv.get<unknown>(settingsCacheKey(tenant), "json");
  if (cached === null) return null;
  return companySettingsSchema.safeParse(cached).data ?? null;
}

async function writeCachedSettings(kv: SettingsKv, tenant: ToolTenantContext, settings: CompanySettings): Promise<void> {
  await kv.put(settingsCacheKey(tenant), JSON.stringify(settings), { expirationTtl: 300 });
}

export async function getCompanySettings(
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  kv: SettingsKv
): Promise<CompanySettings> {
  const cached = await readCachedSettings(kv, tenant);
  if (cached) return cached;
  if (!databaseUrl) throw new Error("Sales database is not configured. Bind HYPERDRIVE for this Worker.");

  const stored = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query(
      `SELECT trim(currency) AS currency, fiscal_year_start AS "fiscalYearStart",
              sales_threshold::float8 AS "salesThreshold", updated_at::text AS "updatedAt"
       FROM public.company_settings WHERE org_id = $1`,
      [tenant.orgId]
    );
    return result.rows[0] ?? null;
  });
  const row = stored ? settingsRowSchema.parse(stored) : null;
  const settings: CompanySettings = {
    scope: "verified signed-in company",
    configured: row !== null,
    currency: row?.currency ?? defaults.currency,
    fiscalYearStart: row?.fiscalYearStart ?? defaults.fiscalYearStart,
    salesThreshold: row?.salesThreshold ?? defaults.salesThreshold,
    updatedAt: row?.updatedAt ?? null
  };
  await writeCachedSettings(kv, tenant, settings);
  return settings;
}

export async function updateCompanySettings(
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  kv: SettingsKv,
  input: CompanySettingsInput
): Promise<CompanySettings> {
  if (!databaseUrl) throw new Error("Sales database is not configured. Bind HYPERDRIVE for this Worker.");
  await kv.delete(settingsCacheKey(tenant));
  const row = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query(
      `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE SET
         currency = EXCLUDED.currency,
         fiscal_year_start = EXCLUDED.fiscal_year_start,
         sales_threshold = EXCLUDED.sales_threshold,
         updated_at = now()
       RETURNING trim(currency) AS currency, fiscal_year_start AS "fiscalYearStart",
                 sales_threshold::float8 AS "salesThreshold", updated_at::text AS "updatedAt"`,
      [tenant.orgId, input.currency, input.fiscalYearStart, input.salesThreshold]
    );
    return settingsRowSchema.parse(result.rows[0]);
  });
  return {
    scope: "verified signed-in company",
    configured: true,
    currency: row.currency,
    fiscalYearStart: row.fiscalYearStart,
    salesThreshold: row.salesThreshold,
    updatedAt: row.updatedAt
  };
}

export function safeSettingsErrorSummary(error: unknown): string {
  // Never the raw message: it can echo SQL, row values or the connection host.
  if (error instanceof Error) {
    const summary = safePostgresErrorSummary(error);
    return summary === "Error" ? error.name || "Error" : summary;
  }
  return "UnknownError";
}

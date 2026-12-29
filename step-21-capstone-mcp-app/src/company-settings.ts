import { z } from "zod";
import { forTenant, safePostgresErrorSummary } from "./postgres";
import { tenantKey, type ToolTenantContext } from "./tenant";

const approvalThresholdSchema = z.number().finite().nonnegative().max(1_000_000_000_000);
const timezoneSchema = z.string().trim().min(3).max(64).describe("IANA time zone, for example UTC or Asia/Singapore.");
const lowStockPolicySchema = z.enum(["reorder_point", "min_max", "manual"]);

export const companySettingsInputSchema = z.object({
  approvalThreshold: approvalThresholdSchema.describe("Purchase-order amount above which a manager must approve."),
  timezone: timezoneSchema,
  lowStockPolicy: lowStockPolicySchema.describe("Default rule used to decide when a product needs reordering.")
}).strict();

export const companySettingsSchema = z.object({
  scope: z.literal("verified signed-in company"),
  configured: z.boolean(),
  approvalThreshold: z.number(),
  timezone: z.string(),
  lowStockPolicy: lowStockPolicySchema,
  updatedAt: z.string().nullable()
});

export type CompanySettings = z.infer<typeof companySettingsSchema>;
export type CompanySettingsInput = z.infer<typeof companySettingsInputSchema>;
export type SettingsKv = Pick<KVNamespace<string>, "get" | "put" | "delete">;

const settingsRowSchema = z.object({
  approvalThreshold: z.number(),
  timezone: z.string(),
  lowStockPolicy: lowStockPolicySchema,
  updatedAt: z.string()
});

const defaults = {
  approvalThreshold: 5_000,
  timezone: "UTC",
  lowStockPolicy: "reorder_point" as const
};

function settingsCacheKey(tenant: ToolTenantContext): string {
  return tenantKey(tenant, "settings");
}

async function readCachedSettings(kv: SettingsKv, tenant: ToolTenantContext): Promise<CompanySettings | null> {
  const cached = await kv.get<unknown>(settingsCacheKey(tenant), "json");
  if (cached === null) return null;
  return companySettingsSchema.safeParse(cached).data ?? null;
}

export const COMPANY_SETTINGS_CACHE_TTL_SECONDS = 60;

async function writeCachedSettings(kv: SettingsKv, tenant: ToolTenantContext, settings: CompanySettings): Promise<void> {
  await kv.put(settingsCacheKey(tenant), JSON.stringify(settings), { expirationTtl: COMPANY_SETTINGS_CACHE_TTL_SECONDS });
}

export async function getCompanySettings(
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  kv: SettingsKv
): Promise<CompanySettings> {
  const cached = await readCachedSettings(kv, tenant);
  if (cached) return cached;
  if (!databaseUrl) throw new Error("Inventory database is not configured. Bind HYPERDRIVE for this Worker.");

  const stored = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query(
      `SELECT approval_threshold::float8 AS "approvalThreshold", timezone,
              low_stock_policy AS "lowStockPolicy", updated_at::text AS "updatedAt"
       FROM public.company_settings WHERE org_id = $1`,
      [tenant.orgId]
    );
    return result.rows[0] ?? null;
  });
  const row = stored ? settingsRowSchema.parse(stored) : null;
  const settings: CompanySettings = {
    scope: "verified signed-in company",
    configured: row !== null,
    approvalThreshold: row?.approvalThreshold ?? defaults.approvalThreshold,
    timezone: row?.timezone ?? defaults.timezone,
    lowStockPolicy: row?.lowStockPolicy ?? defaults.lowStockPolicy,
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
  if (!databaseUrl) throw new Error("Inventory database is not configured. Bind HYPERDRIVE for this Worker.");
  await kv.delete(settingsCacheKey(tenant));
  const row = await forTenant(tenant, databaseUrl, async (client) => {
    const result = await client.query(
      `INSERT INTO public.company_settings (org_id, approval_threshold, timezone, low_stock_policy, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE SET
         approval_threshold = EXCLUDED.approval_threshold,
         timezone = EXCLUDED.timezone,
         low_stock_policy = EXCLUDED.low_stock_policy,
         updated_at = now()
       RETURNING approval_threshold::float8 AS "approvalThreshold", timezone,
                 low_stock_policy AS "lowStockPolicy", updated_at::text AS "updatedAt"`,
      [tenant.orgId, input.approvalThreshold, input.timezone, input.lowStockPolicy]
    );
    return settingsRowSchema.parse(result.rows[0]);
  });
  return {
    scope: "verified signed-in company",
    configured: true,
    approvalThreshold: row.approvalThreshold,
    timezone: row.timezone,
    lowStockPolicy: row.lowStockPolicy,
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

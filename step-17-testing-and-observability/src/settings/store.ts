import { z } from "zod";
import { forTenant } from "../db/tenant";
import { tenantKey, type TenantContext } from "../tenant";

/**
 * Per-company settings (book lesson 19.11): stored in Neon (migration 0008,
 * row-level security, in the company's own tier's database) and cached in
 * Workers KV under tenantKey(ctx, "settings") = org:<orgId>:settings.
 *
 * KV is only a cache, chosen because settings are read on many calls and
 * changed rarely. Two things follow:
 *   - An update writes Neon first, then deletes the KV entry, so the next read
 *     loads the new values. KV is eventually consistent: another Cloudflare
 *     location may serve the old copy for up to about 60 seconds.
 *   - Entries also expire on their own (CACHE_TTL), so a missed delete heals.
 */
export const CURRENCIES = ["USD", "EUR", "GBP", "PKR", "AED", "SAR", "INR"] as const;

export const settingsSchema = z.object({
  currency: z.enum(CURRENCIES).describe("ISO 4217 code that amounts are reported in."),
  fiscal_year_start_month: z.number().int().min(1).max(12).describe("Month the fiscal year starts, 1 = January."),
  sales_threshold: z.number().min(0).max(100_000_000).describe("Orders at or above this total count as large sales."),
  // Step 15 (migration 0016): sends sales.threshold_reached once a month's sales reach it.
  monthly_sales_target: z
    .number()
    .positive()
    .max(100_000_000)
    .nullable()
    .describe("Monthly sales target in US dollars, or null for none. Reaching it sends the sales.threshold_reached event."),
  is_default: z.boolean().describe("True if the company has never saved settings, so these are the defaults."),
  updated_at: z.string().nullable(),
});
export type CompanySettings = z.infer<typeof settingsSchema>;
export type SettingsChange = Partial<Pick<CompanySettings, "currency" | "fiscal_year_start_month" | "sales_threshold" | "monthly_sales_target">>;

// The same defaults as the column defaults in migration 0008.
const DEFAULTS: CompanySettings = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1000, monthly_sales_target: null, is_default: true, updated_at: null };
const CACHE_TTL = 300; // seconds

type Row = { currency: CompanySettings["currency"]; fiscal_year_start_month: number; sales_threshold: string; monthly_sales_target: string | null; updated_at: Date };
const COLUMNS = "currency, fiscal_year_start_month, sales_threshold, monthly_sales_target, updated_at";

function fromRow(row: Row | undefined): CompanySettings {
  if (!row) return DEFAULTS;
  return {
    currency: row.currency,
    fiscal_year_start_month: row.fiscal_year_start_month,
    sales_threshold: Number(row.sales_threshold), // numeric arrives as a string
    monthly_sales_target: row.monthly_sales_target === null ? null : Number(row.monthly_sales_target),
    is_default: false,
    updated_at: row.updated_at.toISOString(),
  };
}

/** The company's settings, from the KV cache if there, else from Neon (and then cached). */
export async function getSettings(kv: KVNamespace, databaseUrl: string, tenant: TenantContext): Promise<{ settings: CompanySettings; cached: boolean }> {
  const key = tenantKey(tenant, "settings");
  const hit = await kv.get(key, "json");
  const parsed = settingsSchema.safeParse(hit);
  if (parsed.success) return { settings: parsed.data, cached: true };

  const row = await forTenant(
    { tenant, databaseUrl },
    async (db) => (await db.query<Row>(`select ${COLUMNS} from company_settings where org_id = $1`, [tenant.orgId])).rows[0],
    { readOnly: true },
  );
  const settings = fromRow(row);
  await kv.put(key, JSON.stringify(settings), { expirationTtl: CACHE_TTL });
  return { settings, cached: false };
}

/** Saves a change (creating the row the first time), then clears the cache. Returns the saved settings. */
export async function updateSettings(kv: KVNamespace, databaseUrl: string, tenant: TenantContext, change: SettingsChange): Promise<CompanySettings> {
  const row = await forTenant({ tenant, databaseUrl }, async (db) => {
    // Insert the defaults if the company has no row yet, then apply only the
    // fields that were given (coalesce keeps the others).
    await db.query("insert into company_settings (org_id) values ($1) on conflict (org_id) do nothing", [tenant.orgId]);
    const { rows } = await db.query<Row>(
      `update company_settings
          set currency                = coalesce($2, currency),
              fiscal_year_start_month = coalesce($3, fiscal_year_start_month),
              sales_threshold         = coalesce($4, sales_threshold),
              -- null is a real value here ("no target"), so $6 says whether to change it.
              monthly_sales_target    = case when $6 then $7::numeric else monthly_sales_target end,
              updated_at              = now(),
              updated_by              = $5
        where org_id = $1
        returning ${COLUMNS}`,
      [tenant.orgId, change.currency ?? null, change.fiscal_year_start_month ?? null, change.sales_threshold ?? null, tenant.userId,
       change.monthly_sales_target !== undefined, change.monthly_sales_target ?? null],
    );
    return rows[0];
  });
  // After the commit, never before: a reader in between would cache the old values again.
  await kv.delete(tenantKey(tenant, "settings"));
  return fromRow(row);
}

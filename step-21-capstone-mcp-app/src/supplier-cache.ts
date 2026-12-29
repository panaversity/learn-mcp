import { z } from "zod";
import { tenantKey, type ToolTenantContext } from "./tenant";
import {
  getSupplierHeader,
  getSupplierProducts,
  listSuppliers,
  type SupplierHeaderRow,
  type SupplierRow,
  type SupplierProductRow
} from "./inventory-queries";
import type { SettingsKv } from "./company-settings";

export const SUPPLIER_CACHE_TTL_SECONDS = 60;

const supplierHeaderSchema = z.object({
  supplier_id: z.string(),
  name: z.string(),
  contact_email: z.string(),
  lead_time_days: z.number(),
  notes: z.string(),
  payment_terms: z.string(),
  return_terms: z.string(),
  product_count: z.number()
});

const supplierRowSchema = supplierHeaderSchema;

type TenantKeyInput = Pick<ToolTenantContext, "orgId">;

async function supplierCacheKey(tenant: TenantKeyInput, supplierId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(supplierId));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return tenantKey(tenant, "supplier", hex);
}

function listCacheKey(tenant: TenantKeyInput, limit: number, offset: number): string {
  return tenantKey(tenant, "supplier-list", String(limit), String(offset));
}

async function readCache<T>(kv: SettingsKv | undefined, key: string, schema: z.ZodType<T>): Promise<T | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get<unknown>(key, "json");
    if (raw === null || raw === undefined) return null;
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    console.error("supplier cache read failed:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

async function writeCache(kv: SettingsKv | undefined, key: string, value: unknown): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: SUPPLIER_CACHE_TTL_SECONDS });
  } catch (error) {
    console.error("supplier cache write failed:", error instanceof Error ? error.name : "UnknownError");
  }
}

export async function listSuppliersCached(
  tenant: TenantKeyInput,
  databaseUrl: string,
  options: { limit: number; offset: number },
  kv?: SettingsKv
): Promise<SupplierRow[]> {
  const key = listCacheKey(tenant, options.limit, options.offset);
  const cached = await readCache(kv, key, z.array(supplierRowSchema));
  if (cached) return cached;
  const rows = await listSuppliers(tenant, databaseUrl, options);
  await writeCache(kv, key, rows);
  return rows;
}

export async function getSupplierCached(
  tenant: TenantKeyInput,
  databaseUrl: string,
  supplierId: string,
  kv?: SettingsKv
): Promise<(SupplierRow & { products: SupplierProductRow[] }) | null> {
  const key = await supplierCacheKey(tenant, supplierId);
  let header = await readCache<SupplierHeaderRow>(kv, key, supplierHeaderSchema);
  if (!header) {
    const stored = await getSupplierHeader(tenant, databaseUrl, supplierId);
    if (!stored) return null;
    header = stored;
    await writeCache(kv, key, header);
  }
  const products = await getSupplierProducts(tenant, databaseUrl, supplierId);
  return { ...header, products };
}

export async function invalidateSupplierCache(
  tenant: TenantKeyInput,
  supplierId: string,
  kv?: SettingsKv
): Promise<void> {
  if (!kv) return;
  try {
    await kv.delete(await supplierCacheKey(tenant, supplierId));
  } catch (error) {
    console.error("supplier cache invalidate failed:", error instanceof Error ? error.name : "UnknownError");
  }
}

export interface SupplierCache {
  get<T>(key: string, type: "json"): Promise<T | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

export interface SupplierCacheEnv {
  SUPPLIER_CACHE?: SupplierCache;
}

/**
 * A company-specific 60-second cache. Membership is checked by the caller
 * before this function is reached; the cache key never crosses tenant IDs.
 */
export async function getCachedSupplierList<T>(
  cache: SupplierCache | undefined,
  companyId: string,
  limit: number,
  load: () => Promise<T[]>,
): Promise<{ rows: T[]; source: "cache" | "database" }> {
  const key = "supplier-list:v1:" + companyId + ":" + limit;
  if (cache) {
    try {
      const cached = await cache.get<T[]>(key, "json");
      if (cached) return { rows: cached, source: "cache" };
    } catch {
      // The cache is optional; always fall back to the database.
    }
  }

  const rows = await load();
  if (cache) {
    try {
      await cache.put(key, JSON.stringify(rows), { expirationTtl: 60 });
    } catch {
      // A cache write must not turn a successful authoritative read into failure.
    }
  }
  return { rows, source: "database" };
}

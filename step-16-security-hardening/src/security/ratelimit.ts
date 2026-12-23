// Step 16: per-user / per-IP RATE LIMITS. Abuse can run up costs or brute-force
// confirmations, so we bound calls per actor. KV-backed (no in-memory state in
// a Worker — nothing is kept between requests). KV is eventually consistent, so
// this is best-effort defense in depth; a strict production limit should use
// Cloudflare's rate-limiting binding or a Durable Object. See AGENTS.md.

export interface RateLimitStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

export interface RateLimitConfig {
  /** Max events per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAt: number; // epoch seconds
}

/**
 * Fixed-window counter. Returns allowed=false once `limit` is exceeded inside the window.
 * Keys are namespaced per caller; never store secrets in them.
 */
export async function checkRateLimit(
  store: RateLimitStore,
  key: string,
  config: RateLimitConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<RateLimitDecision> {
  const storageKey = `ratelimit:${key}`;
  let bucket: Bucket | null = null;
  const raw = await store.get(storageKey);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed !== null && typeof parsed === "object" && typeof (parsed as Bucket).count === "number" && typeof (parsed as Bucket).resetAt === "number") {
        bucket = parsed as Bucket;
      }
    } catch {
      bucket = null; // corrupt -> start a fresh window (fail open on storage corruption, still bounded)
    }
  }

  if (bucket === null || nowSeconds >= bucket.resetAt) {
    bucket = { count: 0, resetAt: nowSeconds + config.windowSeconds };
  }

  bucket.count += 1;
  const allowed = bucket.count <= config.limit;
  // Keep the record a little past the window so it can't be trivially reset.
  await store.put(storageKey, JSON.stringify(bucket), { expirationTtl: config.windowSeconds + 60 });

  return {
    allowed,
    remaining: Math.max(0, config.limit - bucket.count),
    retryAfterSeconds: Math.max(0, bucket.resetAt - nowSeconds),
  };
}

/** Default per-caller limits. Per-tool limits are tighter for destructive actions. */
export const DEFAULT_RATE_LIMIT: RateLimitConfig = { limit: 60, windowSeconds: 60 };
export const DESTRUCTIVE_RATE_LIMIT: RateLimitConfig = { limit: 10, windowSeconds: 60 };

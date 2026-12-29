import pg from "pg";
import type { TenantContext } from "./context";
import type { D1Database, KVNamespace } from "@cloudflare/workers-types";

const { Pool } = pg;

type HyperdriveBinding = { connectionString: string };

export interface EnvWithBindings {
  HYPERDRIVE?: HyperdriveBinding;
  HYPERDRIVE_BIGBOX?: HyperdriveBinding;
  NEON_DB_URL?: string;
  AUTH_DB?: D1Database;
  NOTES?: KVNamespace;
}

/**
 * Get the appropriate database pool for a tenant.
 * Shared-tier tenants use the shared Hyperdrive config with RLS.
 * Enterprise tenants use their own dedicated Hyperdrive config.
 * Tools never call this directly — they go through forTenant.
 */
export function getPoolForTenant(
  ctx: TenantContext,
  env: EnvWithBindings
): pg.Pool {
  let connectionString: string;
  let bindingUsed: string;

  if (ctx.hyperdriveBinding && env[ctx.hyperdriveBinding]?.connectionString) {
    connectionString = env[ctx.hyperdriveBinding]!.connectionString;
    bindingUsed = ctx.hyperdriveBinding;
  } else if (env.HYPERDRIVE?.connectionString) {
    connectionString = env.HYPERDRIVE.connectionString;
    bindingUsed = "HYPERDRIVE";
  } else if (env.NEON_DB_URL) {
    connectionString = env.NEON_DB_URL;
    bindingUsed = "NEON_DB_URL (local dev)";
  } else {
    throw new Error("No database connection available");
  }

  const pool = new Pool({
    connectionString,
    max: 5,
  });
  pool.on("error", (err: Error) => {
    console.error("Unhandled pg client error:", err);
  });
  return pool;
}

/**
 * Run a query within a tenant-scoped transaction.
 * This is the core of row-level security enforcement.
 * - Opens a transaction
 * - Sets app.tenant_id = orgId via set_config(..., true) (transaction-scoped)
 * - Runs the provided function with the client
 * - Commits or rolls back
 * - Releases the client back to the pool
 *
 * A pooled connection never leaks one company's setting to the next request
 * (book lesson 19.9).
 */
export async function forTenant<T>(
  ctx: TenantContext,
  env: EnvWithBindings,
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const pool = getPoolForTenant(ctx, env);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Third arg 'true' makes current_setting return NULL if not set (fail closed)
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * Get all tenant database configs (for running migrations across all tenants).
 * Returns the shared pool plus one pool per configured dedicated binding.
 */
export async function getAllTenantPools(env: EnvWithBindings): Promise<{
  shared: pg.Pool;
  enterprise: Map<string, pg.Pool>;
}> {
  const shared = new Pool({
    connectionString: env.HYPERDRIVE?.connectionString || env.NEON_DB_URL || "",
    max: 5,
  });

  const enterprise = new Map<string, pg.Pool>();
  const dedicatedBindings = ["HYPERDRIVE_BIGBOX"];
  for (const binding of dedicatedBindings) {
    if (env[binding]?.connectionString) {
      enterprise.set(binding, new Pool({ connectionString: env[binding]!.connectionString, max: 5 }));
    }
  }

  return { shared, enterprise };
}

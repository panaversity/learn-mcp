import type { TenantContext } from "./tenant";

export type TenantDatabase = {
  connectionString: string;
};

/**
 * Stockroom Inventory uses shared Neon tables with forced row-level security
 * for every company, so all tenants reach the same least-privilege connector
 * through Hyperdrive. Never return a connection string from tool input.
 */
export async function resolveTenantDatabase(
  env: Env,
  _tenant: Pick<TenantContext, "orgId">
): Promise<TenantDatabase | null> {
  const connectionString = env.HYPERDRIVE?.connectionString?.trim();
  return connectionString ? { connectionString } : null;
}

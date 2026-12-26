import type { TenantContext } from "./tenant";

export type TenantDatabase = {
  connectionString: string;
};

type TenantRow = { tier: string; database_binding: string };

const ALLOWED_DATABASE_BINDINGS = new Set(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]);

function getBindingConnectionString(env: Env, bindingName: string): string | undefined {
  const binding = (env as unknown as Record<string, unknown>)[bindingName] as
    | { connectionString?: string }
    | undefined;
  const value = binding?.connectionString?.trim();
  return value || undefined;
}

export async function resolveTenantDatabase(
  env: Env,
  tenant: Pick<TenantContext, "orgId">
): Promise<TenantDatabase | null> {
  const row = await env.AUTH_DB
    .prepare("SELECT tier, database_binding FROM tenants WHERE org_id = ? LIMIT 1")
    .bind(tenant.orgId)
    .first<TenantRow>();

  const requested = row?.database_binding?.trim() || "HYPERDRIVE";
  const expected = row?.tier === "dedicated" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
  if (!ALLOWED_DATABASE_BINDINGS.has(requested) || requested !== expected) {
    console.error("Tenant database binding does not match tenant tier:", {
      orgId: tenant.orgId,
      tier: row?.tier ?? "shared",
      binding: requested
    });
    return null;
  }

  const connectionString = getBindingConnectionString(env, requested);
  if (!connectionString) return null;
  return { connectionString };
}

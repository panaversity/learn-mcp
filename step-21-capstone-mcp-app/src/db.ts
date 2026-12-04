import { Pool, neonConfig } from "@neondatabase/serverless";
import type { PoolClient } from "@neondatabase/serverless";
import type { TenantPrincipal } from "./tenant";
import { assertTenantPrincipal } from "./tenant";

export interface Env {
  DATABASE_URL?: string;
  ONBOARDING_DATABASE_URL?: string;
}

type NeonClient = PoolClient;
neonConfig.webSocketConstructor = WebSocket;
function getPool(env: Env): Pool {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_NOT_CONFIGURED: set DATABASE_URL as a Worker secret");
  }
  // Cloudflare Workers cannot safely reuse WebSocket Pool connections across requests.
  return new Pool({ connectionString: env.DATABASE_URL, max: 2 });
}

/** Internal routing lookup only. Caller must already have verified D1 membership. */
export async function resolveCompanyIdForOrganization(
  env: Env,
  authOrganizationId: string,
): Promise<string> {
  if (!authOrganizationId) throw new Error("FORBIDDEN: organization context is required");
  const pool = getPool(env);
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    const result = await client.query(
      "SELECT company_id::text AS company_id FROM auth_company_map WHERE auth_organization_id = $1 LIMIT 1",
      [authOrganizationId],
    );
    const row = result.rows[0] as { company_id?: string } | undefined;
    if (!row?.company_id) {
      throw new Error("TENANT_NOT_PROVISIONED: this organization is not linked to an inventory company");
    }
    return row.company_id;
  } finally {
    client?.release();
    await pool.end();
  }
}

/**
 * Provision one Neon company for a newly created Better Auth organization.
 * The onboarding login can execute only the narrowly scoped SECURITY DEFINER
 * function; it has no direct table privileges.
 */
export async function provisionCompanyForOrganization(
  env: { ONBOARDING_DATABASE_URL?: string },
  authOrganizationId: string,
  companyName: string,
): Promise<string> {
  if (!env.ONBOARDING_DATABASE_URL) {
    throw new Error("ONBOARDING_DATABASE_NOT_CONFIGURED: set the restricted onboarding Worker secret");
  }
  const pool = new Pool({ connectionString: env.ONBOARDING_DATABASE_URL, max: 1 });
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    const result = await client.query(
      "SELECT provision_stockroom_company($1, $2)::text AS company_id",
      [authOrganizationId, companyName],
    );
    const row = result.rows[0] as { company_id?: string } | undefined;
    if (!row?.company_id) throw new Error("COMPANY_PROVISIONING_FAILED");
    return row.company_id;
  } finally {
    client?.release();
    await pool.end();
  }
}

/** Append one tenant-scoped audit event inside the caller's active transaction. */
export async function recordAuditEvent(
  client: PoolClient,
  principal: TenantPrincipal,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events
      (company_id, actor_user_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [principal.companyId, principal.userId, action, entityType, entityId, JSON.stringify(details)],
  );
}

export async function withTenantDb<T>(
  env: Env,
  untrustedPrincipal: TenantPrincipal,
  work: (client: NeonClient) => Promise<T>,
): Promise<T> {
  const principal = assertTenantPrincipal(untrustedPrincipal);
  const pool = getPool(env);
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.company_id', $1, true)", [principal.companyId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client?.query("ROLLBACK"); } catch { /* preserve original error */ }
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

/** Execute a write and append its audit event in the same tenant transaction. */
export async function withTenantAuditDb<T>(
  env: Env,
  principal: TenantPrincipal,
  action: string,
  entityType: string,
  work: (client: NeonClient) => Promise<T>,
): Promise<T> {
  return withTenantDb(env, principal, async (client) => {
    const result = await work(client);
    const candidate = result as { id?: unknown; rows?: Array<{ id?: unknown }> };
    const rawId = candidate?.id ?? candidate?.rows?.[0]?.id ?? null;
    const entityId = rawId === null || rawId === undefined ? null : String(rawId);
    await recordAuditEvent(client, principal, action, entityType, entityId);
    return result;
  });
}

import type { AuthEnv } from "./auth";
import { resolveCompanyIdForOrganization, type Env as DbEnv } from "./db";
import { mapBetterAuthRole, type TenantPrincipal } from "./tenant";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
interface D1Binding {
  prepare(query: string): D1Statement;
}
export interface MembershipEnv extends AuthEnv, DbEnv {
  AUTH_DB?: unknown;
}

/**
 * organizationId is a selection hint, not an authorization claim.
 * The user ID comes only from the verified OAuth subject; D1 membership is
 * checked before the organization is mapped to a Neon tenant UUID.
 */
export async function resolveAuthenticatedTenant(
  env: MembershipEnv,
  verifiedUserId: string,
  requestedOrganizationId: string,
): Promise<TenantPrincipal> {
  if (!verifiedUserId) throw new Error("UNAUTHENTICATED: verified OAuth subject is required");
  if (!requestedOrganizationId) throw new Error("FORBIDDEN: choose an organization you belong to");
  if (!env.AUTH_DB) throw new Error("AUTH_DB_NOT_CONFIGURED");

  const db = env.AUTH_DB as D1Binding;
  const membership = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1')
    .bind(verifiedUserId, requestedOrganizationId)
    .first<{ role: string }>();

  if (!membership) {
    throw new Error("FORBIDDEN: no membership in the requested organization");
  }

  const role = mapBetterAuthRole(membership.role);
  const companyId = await resolveCompanyIdForOrganization(env, requestedOrganizationId);
  return { userId: verifiedUserId, companyId, role };
}

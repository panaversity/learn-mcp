import type { AuthInfo } from "@modelcontextprotocol/server";

/** The two roles this server knows about. Anything else is treated as the weaker one. */
export type Role = "admin" | "member";

/**
 * How a company's data is kept apart (see TENANCY.md):
 *   - shared:    shared tables in the shared Neon database, row-level security per transaction
 *   - dedicated: its own Neon database, behind its own Hyperdrive config
 */
export type Tier = "shared" | "dedicated";

/**
 * The tenant context: who is calling and for which company, resolved ONCE per
 * request, before any tool, resource or prompt runs (book lesson 18.10).
 *
 *   - orgId:     the company chosen when the app connected, from the token's
 *                `org_id` claim. A token speaks for one company for its whole
 *                life; to work in another company the user reconnects.
 *   - userId:    the token's `sub`, verified by its signature.
 *   - role:      read from the `member` table on THIS request, never from the
 *                token, so a demotion takes effect on the very next call.
 *   - tier:      which isolation model this company uses (TENANCY.md), from
 *                the tenants catalog, with databaseBinding saying where its
 *                data lives. Tools never look at either: the router does.
 *   - requestId: one id per request, for log lines and, in later steps, the
 *                tenant envelope on background work.
 *
 * Membership decides WHICH company's data a call may touch (no membership, no
 * context at all). The role decides WHAT the call may do there.
 * No tool, resource or prompt ever takes a company or user ID as input.
 */
export type TenantContext = {
  readonly orgId: string;
  readonly orgName: string;
  readonly userId: string;
  readonly role: Role;
  readonly tier: Tier;
  /** The Hyperdrive binding of this company's database. Only the tenant router reads it. */
  readonly databaseBinding: string;
  readonly requestId: string;
};

/** What the verified token says. Both values come from requireMcpAuth, after the signature check. */
export type VerifiedIdentity = { userId: string; orgId: string };

/** Finds where a company's data lives (the tenant router's placementOf, passed in by index.ts). */
export type PlacementLookup = (orgId: string) => Promise<{ tier: Tier; databaseBinding: string }>;

/**
 * Builds the tenant context for one request. Returns null if the user is no
 * longer a member of the token's company: the token is still valid (it lives
 * up to its expiry), but it no longer speaks for anyone there (book lesson 18.14).
 */
export async function resolveTenant(
  db: D1Database,
  identity: VerifiedIdentity,
  requestId: string,
  placementOf: PlacementLookup,
): Promise<TenantContext | null> {
  const membership = db
    .prepare(
      `select m."role" as role, o."name" as orgName
         from "member" m join "organization" o on o."id" = m."organizationId"
        where m."organizationId" = ? and m."userId" = ?`,
    )
    .bind(identity.orgId, identity.userId)
    .first<{ role: string; orgName: string }>();
  // Membership (D1) and placement (the Neon catalog) are independent, so ask
  // both at once. The placement is only used if the membership check passes.
  const [row, placement] = await Promise.all([membership, placementOf(identity.orgId)]);
  if (!row) return null;
  return Object.freeze({
    orgId: identity.orgId,
    orgName: row.orgName,
    userId: identity.userId,
    role: toRole(row.role),
    tier: placement.tier,
    databaseBinding: placement.databaseBinding,
    requestId,
  });
}

/**
 * Better Auth stores roles as a comma-separated list (e.g. "admin" or "admin,member").
 * Only an explicit "admin" grants admin rights; anything unexpected gets the
 * least privilege ("member").
 */
export function toRole(stored: string): Role {
  return stored.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member";
}

/**
 * The MCP SDK carries verified auth through a request as `AuthInfo`. index.ts
 * puts the tenant context in its `extra` field, and this reads it back.
 */
export function tenantFromAuthInfo(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  // Only reachable if a request skipped the token check in index.ts, which must never happen.
  if (!tenant) throw new Error("No tenant context on this request.");
  return tenant;
}

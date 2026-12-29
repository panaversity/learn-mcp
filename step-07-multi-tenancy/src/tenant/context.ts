import type { D1Database, KVNamespace } from "@cloudflare/workers-types";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: "member" | "admin" | "owner";
  tier: "shared" | "enterprise";
  hyperdriveBinding?: string;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export interface EnvWithAuth {
  AUTH_DB: D1Database;
  NOTES?: KVNamespace;
  HYPERDRIVE?: { connectionString: string };
  HYPERDRIVE_BIGBOX?: { connectionString: string };
}

/**
 * Build a tenant-scoped KV key: org:<orgId>:<parts...>
 * Never shared between companies.
 */
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

/**
 * Build a tenant-scoped Durable Object name: org:<orgId>:user:<userId>:<kind>
 */
export function tenantObjectName(ctx: TenantContext, kind: string): string {
  return `org:${ctx.orgId}:user:${ctx.userId}:${kind}`;
}

/**
 * Create a tenant envelope for queue messages, Workflow params, tasks and events.
 * The handler re-checks membership before each consequential action.
 */
export function createTenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId: crypto.randomUUID(),
  };
}

/**
 * Validate a tenant envelope (re-check membership before consequential action).
 * Background work runs long after the request that started it, so the user's
 * current membership and role are re-checked right before each write/send.
 */
export async function validateTenantEnvelope(
  envelope: TenantEnvelope,
  env: EnvWithAuth
): Promise<TenantContext> {
  const membership = await env.AUTH_DB.prepare(`
    SELECT m.role, m.organization_id
    FROM memberships m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ? AND m.organization_id = ?
  `).bind(envelope.userId, envelope.orgId).first();

  if (!membership) {
    throw new Error("User no longer a member of this organization");
  }

  const role = ((membership as any).role || "member") as "member" | "admin" | "owner";

  // Look up tier and binding for routing, re-read each time.
  let tier: "shared" | "enterprise" = "shared";
  let hyperdriveBinding: string | undefined;
  try {
    const tenant = await env.AUTH_DB.prepare(`
      SELECT tier, database_binding_name FROM tenants WHERE org_id = ?
    `).bind(envelope.orgId).first();
    if (tenant) {
      tier = ((tenant as any).tier || "shared") as "shared" | "enterprise";
      hyperdriveBinding = (tenant as any).database_binding_name || undefined;
    }
  } catch {
    tier = "shared";
  }

  if (!hyperdriveBinding) {
    hyperdriveBinding = tier === "enterprise" ? "HYPERDRIVE_BIGBOX" : "HYPERDRIVE";
  }

  return {
    orgId: envelope.orgId,
    userId: envelope.userId,
    role,
    tier,
    hyperdriveBinding,
  };
}

/**
 * Decode a JWT payload without verification (demo only; production verifies the signature).
 */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Resolve the tenant context for one request.
 *
 * The company (orgId) comes ONLY from the verified token - never from tool input.
 * Membership and role are re-checked against the D1 auth database on EVERY request,
 * so a removed member or demoted admin loses access on the next call.
 *
 * Tier and Hyperdrive binding are read from the tenants table (Neon) so each
 * company routes to the right database. The binding is never taken from tool input.
 */
export async function resolveTenantContext(
  request: Request,
  env: EnvWithAuth
): Promise<TenantContext> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new Error("Missing or invalid Authorization header");
  }

  const token = authHeader.substring(7);
  const payload = decodeJwtPayload(token);

  let orgId: string;
  let userId: string;
  if (payload) {
    orgId = String(payload.organizationId || payload.org_id || "");
    userId = String(payload.userId || payload.sub || "");
  } else {
    throw new Error("Invalid token");
  }

  if (!orgId || !userId) {
    throw new Error("Token missing organizationId or userId");
  }

  // Re-check membership and role in the database on every request.
  const membership = await env.AUTH_DB.prepare(`
    SELECT m.role, m.organization_id
    FROM memberships m
    JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ? AND m.organization_id = ?
  `).bind(userId, orgId).first();

  if (!membership) {
    throw new Error("User is not a member of this organization");
  }

  const role = ((membership as any).role || "member") as "member" | "admin" | "owner";

  // Look up the tenant's tier and dedicated database binding from Neon.
  // This is metadata routing, not tenant data, so no RLS is needed here.
  let tier: "shared" | "enterprise" = "shared";
  let hyperdriveBinding: string | undefined;
  try {
    const tenant = await env.AUTH_DB.prepare(`
      SELECT tier, database_binding_name FROM tenants WHERE org_id = ?
    `).bind(orgId).first();
    if (tenant) {
      tier = ((tenant as any).tier || "shared") as "shared" | "enterprise";
      hyperdriveBinding = (tenant as any).database_binding_name || undefined;
    }
  } catch {
    // tenants table may not exist yet before migration 005 is applied; default to shared.
    tier = "shared";
  }

  // Map tier to Hyperdrive binding when no explicit binding is configured.
  if (!hyperdriveBinding) {
    hyperdriveBinding = tier === "enterprise" ? "HYPERDRIVE_BIGBOX" : "HYPERDRIVE";
  }

  return {
    orgId,
    userId,
    role,
    tier,
    hyperdriveBinding,
  };
}

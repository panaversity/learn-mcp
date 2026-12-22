import type { JWTPayload } from "jose";
import { z } from "zod";

export type TenantRole = "admin" | "member";
export type TenantTier = "shared" | "dedicated";

export type TenantContext = {
  orgId: string;
  userId: string;
  role: TenantRole;
  tier: TenantTier;
};

export type ToolTenantContext = Pick<TenantContext, "orgId" | "userId" | "role">;

export function toToolTenant(ctx: TenantContext): ToolTenantContext {
  return { orgId: ctx.orgId, userId: ctx.userId, role: ctx.role };
}

/** Carries tenant identity through async/background work (queues, workflows, tasks, events). */
export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};

/** Runtime check for envelopes that arrive back from queues, Workflows or events. */
export const tenantEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1)
});

function assertTenantContext(ctx: Pick<TenantContext, "orgId" | "userId">): void {
  if (!ctx.orgId.trim() || !ctx.userId.trim()) {
    throw new Error("Tenant context requires non-empty orgId and userId.");
  }
}

function normalizeKeyPart(part: string, label: string): string {
  const value = part.trim();
  if (!value) throw new Error(`Tenant key ${label} must not be empty.`);
  if (value.includes(":")) throw new Error(`Tenant key ${label} must not contain ':'.`);
  return value;
}

/** Build a tenant-scoped KV/storage key. Never use raw tool input. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  const orgId = normalizeKeyPart(ctx.orgId, "orgId");
  const normalized = parts.map((part, index) => normalizeKeyPart(part, `part[${index}]`));
  return [`org:${orgId}`, ...normalized].join(":");
}

/** Build a tenant-scoped Durable Object name from verified identity. */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  kind = "state"
): string {
  assertTenantContext(ctx);
  return tenantKey(ctx, "user", normalizeKeyPart(ctx.userId, "userId"), normalizeKeyPart(kind, "kind"));
}

export function makeTenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  requestId: string
): TenantEnvelope {
  assertTenantContext(ctx);
  const rid = requestId.trim();
  if (!rid) throw new Error("requestId must not be empty.");
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: rid };
}

/**
 * The user's current role in the company, re-read from D1. Used per request
 * and again by background work right before a consequential action, so a
 * removal or demotion takes effect on the next check - never a cached role.
 */
export async function currentMemberRole(
  authDb: D1Database,
  orgId: string,
  userId: string
): Promise<TenantRole | null> {
  const membership = await authDb
    .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
    .bind(orgId, userId)
    .first<{ role: string }>();
  return membership?.role === "admin" || membership?.role === "member" ? membership.role : null;
}

/**
 * Resolve tenant context from verified JWT claims and current DB membership.
 * The company comes only from the token; membership/role is re-checked on every request.
 */
export async function resolveTenantContext(
  claims: JWTPayload,
  authDb: D1Database
): Promise<TenantContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const orgId = typeof claims.orgId === "string" ? claims.orgId.trim() : "";
  if (!userId || !orgId) return null;

  const role = await currentMemberRole(authDb, orgId, userId);
  if (!role) return null;

  const tenant = await authDb
    .prepare("SELECT tier FROM tenants WHERE org_id = ? LIMIT 1")
    .bind(orgId)
    .first<{ tier: string }>();
  const tier: TenantTier = tenant?.tier === "dedicated" ? "dedicated" : "shared";

  return { userId, orgId, role, tier };
}

export type CompanyMember = { name: string; email: string; role: string };

export async function listCompanyMembers(
  ctx: ToolTenantContext,
  authDb: D1Database
): Promise<{ members: CompanyMember[] } | { error: string }> {
  if (ctx.role !== "admin") {
    return { error: "403 Forbidden: the list_company_members tool requires the admin role." };
  }
  const result = await authDb
    .prepare(
      "SELECT user.name AS name, user.email AS email, member.role AS role FROM member INNER JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name"
    )
    .bind(ctx.orgId)
    .all<CompanyMember>();
  return { members: result.results ?? [] };
}

// Backwards-compatible aliases used by existing step-06 code/tests.
export type TenantPrincipal = TenantContext;
export const resolveTenantPrincipal = resolveTenantContext;

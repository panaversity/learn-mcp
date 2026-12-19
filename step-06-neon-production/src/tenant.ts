import type { JWTPayload } from "jose";

export type TenantPrincipal = {
  userId: string;
  orgId: string;
  role: "admin" | "member";
};

export function notePrefix(principal: TenantPrincipal): string {
  return `org:${principal.orgId}:user:${principal.userId}:note:`;
}

export function noteKey(principal: TenantPrincipal, id: string): string {
  return `${notePrefix(principal)}${id}`;
}

export async function resolveTenantPrincipal(
  claims: JWTPayload,
  authDb: D1Database
): Promise<TenantPrincipal | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.orgId === "string" ? claims.orgId : "";
  if (!userId || !orgId) return null;
  const membership = await authDb.prepare(
    "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1"
  ).bind(orgId, userId).first<{ role: string }>();
  if (!membership || (membership.role !== "admin" && membership.role !== "member")) return null;
  return { userId, orgId, role: membership.role };
}

export type CompanyMember = { name: string; email: string; role: string };

export async function listCompanyMembers(
  principal: TenantPrincipal,
  authDb: D1Database
): Promise<{ members: CompanyMember[] } | { error: string }> {
  if (principal.role !== "admin") return { error: "403 Forbidden: the list_company_members tool requires the admin role." };
  const result = await authDb.prepare(
    "SELECT user.name AS name, user.email AS email, member.role AS role FROM member INNER JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name"
  ).bind(principal.orgId).all<CompanyMember>();
  return { members: result.results ?? [] };
}

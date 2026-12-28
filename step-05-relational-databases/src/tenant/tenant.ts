export type OrganizationRole = "admin" | "member" | "owner" | string;
export interface TenantContext { userId: string; orgId: string; role: OrganizationRole; email?: string | null; name?: string | null; }
export type Caller = TenantContext;
export interface MemberRecord { id: string; organizationId: string; userId: string; role: OrganizationRole; createdAt: string; }
export class AuthError extends Error { constructor(public status: number, public code: string, message: string) { super(message); this.name = "AuthError"; } }
export function isAdminRole(role: OrganizationRole): boolean {
  // Better Auth stores multiple organization roles as a trimmed comma-separated string.
  return role.split(",").map((entry) => entry.trim()).some((entry) => entry === "admin" || entry === "owner");
}

export async function getCurrentMember(db: D1Database, ctx: TenantContext): Promise<MemberRecord> {
  const row = await db.prepare(`SELECT id, organizationId, userId, role, createdAt FROM member WHERE userId = ? AND organizationId = ? LIMIT 1`).bind(ctx.userId, ctx.orgId).first<MemberRecord>();
  if (!row) throw new AuthError(403, "FORBIDDEN", "User is not an active member of the selected organization.");
  return row;
}

export function tenantKeyPrefix(ctx: TenantContext): string { return `org:${ctx.orgId}:user:${ctx.userId}:`; }
export function tenantNotePrefix(ctx: TenantContext): string { return `${tenantKeyPrefix(ctx)}note:`; }
export function tenantNoteKey(ctx: TenantContext, noteId: string): string { return `${tenantNotePrefix(ctx)}${noteId}`; }

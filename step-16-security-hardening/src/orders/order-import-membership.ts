import { AuthError, getCurrentMember, type MemberRecord, type TenantContext } from "../tenant/tenant.js";

export type OrderImportMembershipChecker = (tenant: TenantContext) => Promise<MemberRecord | null>;

export const ORDER_IMPORT_ROLES = ["admin", "owner", "member"] as const;

/** Unknown roles, viewers, removed members, and demoted members fail closed. */
export function canImportOrders(role: string): boolean {
  const normalized = role.split(",").map((part) => part.trim().toLowerCase());
  return normalized.some((part) => ORDER_IMPORT_ROLES.includes(part as (typeof ORDER_IMPORT_ROLES)[number]));
}

/** Re-read current membership from D1 immediately before producer writes. */
export function orderImportMembershipChecker(authDb: D1Database): OrderImportMembershipChecker {
  return async (tenant) => {
    try {
      return await getCurrentMember(authDb, tenant);
    } catch (error) {
      if (error instanceof AuthError) return null;
      throw error;
    }
  };
}

export class OrderImportAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderImportAuthorizationError";
  }
}

export async function requireOrderImportMembership(
  tenant: TenantContext,
  membershipChecker: OrderImportMembershipChecker,
): Promise<MemberRecord> {
  const member = await membershipChecker(tenant);
  if (!member) throw new OrderImportAuthorizationError("FORBIDDEN: active membership required.");
  if (member.organizationId !== tenant.orgId || member.userId !== tenant.userId) {
    throw new OrderImportAuthorizationError("FORBIDDEN: tenant identity mismatch.");
  }
  if (!canImportOrders(member.role)) throw new OrderImportAuthorizationError("FORBIDDEN: role cannot import orders.");
  return member;
}

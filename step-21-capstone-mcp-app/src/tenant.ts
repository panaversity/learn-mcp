export type CompanyRole = "manager" | "staff";

export interface TenantPrincipal {
  /** Stable identity from a verified authentication provider, never a tool argument. */
  userId: string;
  /** Company membership resolved server-side after identity verification. */
  companyId: string;
  role: CompanyRole;
}

/** Map Better Auth's default organization roles to the product's two roles. */
export function mapBetterAuthRole(role: string): CompanyRole {
  const roles = role.split(",").map((item) => item.trim()).filter(Boolean);
  if (roles.some((item) => item === "owner" || item === "admin" || item === "manager")) return "manager";
  if (roles.some((item) => item === "member" || item === "staff")) return "staff";
  throw new Error("FORBIDDEN: unsupported organization role");
}

export function assertTenantPrincipal(value: TenantPrincipal): TenantPrincipal {
  if (!value.userId || !value.companyId) {
    throw new Error("UNAUTHENTICATED: verified user and active company are required");
  }
  if (value.role !== "manager" && value.role !== "staff") {
    throw new Error("FORBIDDEN: unsupported company role");
  }
  return value;
}

export function requireRole(principal: TenantPrincipal, allowed: readonly CompanyRole[]): void {
  if (!allowed.includes(principal.role)) {
    throw new Error("FORBIDDEN: your company role cannot perform this action");
  }
}

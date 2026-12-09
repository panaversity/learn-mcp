// The tenant module: one tenant context per request, and the tenant-scoped
// names every later step uses. See TENANCY.md for the design.
export { resolveTenant, tenantFromAuthInfo, toRole, type Role, type TenantContext, type PlacementLookup, type Tier, type VerifiedIdentity } from "./context";
export { isTenantEnvelope, tenantEnvelope, tenantKey, tenantObjectName, type TenantEnvelope } from "./names";

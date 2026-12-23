// Step 15: order-import router. `OrderImportRouter` is a small tenant-scoped surface; production needs no new
// schema -- it reuses Step-07 `createTenantRouter` (shared Hyperdrive + RLS, or enterprise dedicated Hyperdrive).
// org_id comes ONLY from the verified TenantContext; consumer re-checks membership before any write (no new trust).
import type { TxQueryable } from "../sales/db.js";
import type { TenantRouter } from "../tenant/router.js";
import type { TenantContext } from "../tenant/tenant.js";
import type { OrderImportRouter } from "./order-import-store.js";

export type { OrderImportRouter } from "./order-import-store.js";

/** Adapt Step-07 `TenantRouter` to `OrderImportRouter`. Pure wiring; no schema, no new database access. */
export function orderImportRouterFor(router: TenantRouter): OrderImportRouter {
  return {
    forTenant<T>(ctx: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T> {
      return router.forTenant(ctx, fn);
    },
  };
}

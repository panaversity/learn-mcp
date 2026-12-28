import type { TxQueryable } from "../sales/db.js";
import type { TenantRouter } from "../tenant/router.js";
import type { TenantContext } from "../tenant/tenant.js";
import type { OrderImportRouter } from "./order-import-store.js";

export function orderImportRouterFor(router: TenantRouter): OrderImportRouter {
  return {
    forTenant<T>(tenant: TenantContext, callback: (db: TxQueryable) => Promise<T>): Promise<T> {
      return router.forTenant(tenant, callback);
    },
  };
}

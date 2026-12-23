import { describe, expect, it, vi } from "vitest";
import type { TenantContext } from "../src/tenant/tenant.js";
import type { QueryResultLike, TxQueryable } from "../src/sales/db.js";
import type { OrderImportRouter } from "../src/orders/order-import-store.js";
import { NeonOrderImportStore } from "../src/orders/order-import-store-neon.js";
import { NeonOrderWriter } from "../src/orders/order-writer-neon.js";

const tenant: TenantContext = { orgId: "org-a", userId: "user-a", role: "member" };
function result(rows: unknown[] = [], rowCount = rows.length): QueryResultLike { return { rows, rowCount }; }
function routerWith(db: TxQueryable) {
  const calls: TenantContext[] = [];
  const router: OrderImportRouter = {
    async forTenant<T>(ctx: TenantContext, work: (queryable: TxQueryable) => Promise<T>): Promise<T> {
      calls.push(ctx);
      expect(ctx.orgId).toBe(tenant.orgId);
      return work(db);
    },
  };
  return { router, calls };
}

describe("Neon order-import persistence", () => {
  it("writes an idempotent order only after claiming the company/import/row key", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db: TxQueryable = { query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO order_import_processed")) return result([{ ok: 1 }]);
      if (sql.includes("FROM customers")) return result([{ ok: 1 }]);
      if (sql.includes("FROM products")) return result([{ unit_price: "2.50" }]);
      return result();
    } };
    const writer = new NeonOrderWriter();
    await writer.writeOnce(db, tenant, { rowNumber: 2, customerId: "customer-a", productId: "product-a", quantity: 3 }, '["org-a","imp-a",2]', "imp-a");
    expect(calls[0].sql).toContain("ON CONFLICT (org_id,import_id,row_number) DO NOTHING");
    expect(calls.filter((call) => /INSERT INTO (orders|order_items)/.test(call.sql))).toHaveLength(2);
    for (const call of calls) expect(call.params?.[0]).toBe("org-a");
  });

  it("does not create duplicate orders when a queue delivery repeats", async () => {
    const calls: string[] = [];
    const db: TxQueryable = { query: async (sql) => { calls.push(sql); return result(); } };
    const writer = new NeonOrderWriter();
    await writer.writeOnce(db, tenant, { rowNumber: 2, customerId: "customer-a", productId: "product-a", quantity: 3 }, '["org-a","imp-a",2]', "imp-a");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("INSERT INTO order_import_processed");
  });

  it("derives progress from unique row markers and uses the tenant router for status writes", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db: TxQueryable = { query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("UPDATE order_import_processed")) return result([{ ok: 1 }], 1);
      return result([], 1);
    } };
    const routed = routerWith(db);
    const store = new NeonOrderImportStore(routed.router);
    await store.recordRowSucceeded(tenant, "imp-a", 2);
    expect(routed.calls).toHaveLength(1);
    expect(calls[0].sql).toContain("accounted=true");
    expect(calls.some((call) => call.sql.includes("processed_rows = processed_rows + 1"))).toBe(false);
    expect(calls[1].params).toEqual([tenant.orgId, "imp-a", 2]);
    expect(calls.at(-1)?.params).toEqual([tenant.orgId, "imp-a"]);
  });
});

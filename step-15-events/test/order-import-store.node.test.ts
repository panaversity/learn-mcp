import { describe, expect, it } from "vitest";
import type { TxQueryable } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { PostgresOrderImportStore } from "../src/orders/order-import-store-postgres.js";
import type { OrderImportRouter } from "../src/orders/order-import-store.js";
import { PermanentOrderImportError } from "../src/orders/order-import-consumer.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };

interface Recorded { text: string; params: unknown[] }

function fakeRouter(opts: { found?: boolean; statusRow?: Record<string, unknown>; failures?: Array<Record<string, unknown>> } = {}): { router: OrderImportRouter; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const db: TxQueryable = {
    async query(text, params = []) {
      queries.push({ text, params });
      if (/SELECT 1 AS ok FROM imports/i.test(text)) return { rows: opts.found === false ? [] : [{ ok: 1 }] };
      if (/SELECT i.import_id, i.total_rows/i.test(text)) return { rows: opts.statusRow ? [opts.statusRow] : [] };
      if (/SELECT row_number, reason FROM import_rows/i.test(text)) return { rows: opts.failures ?? [] };
      return { rows: [] };
    },
  };
  const router: OrderImportRouter = { forTenant: async <T>(_t: TenantContext, fn: (d: TxQueryable) => Promise<T>) => fn(db) };
  return { router, queries };
}

describe("PostgresOrderImportStore (concrete store, migration 0011, tenant-scoped)", () => {
  it("createImport is org-filtered and rejects a mismatched tenant/user before any write", async () => {
    const { router, queries } = fakeRouter();
    const store = new PostgresOrderImportStore(router);
    await store.createImport(TENANT, { importId: "imp-1", orgId: "org-1", userId: "user-1", requestId: "req-1", totalRows: 2 });
    const insert = queries.find((q) => /INSERT INTO imports/i.test(q.text))!;
    expect(insert.params.slice(0, 5)).toEqual(["org-1", "imp-1", "user-1", "req-1", 2]);
    expect(insert.text).toMatch(/ON CONFLICT \(org_id, import_id\) DO NOTHING/);

    const before = queries.length;
    await expect(store.createImport(TENANT, { importId: "imp-2", orgId: "org-OTHER", userId: "user-1", requestId: "r", totalRows: 1 }))
      .rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(queries.length).toBe(before); // nothing written
  });

  it("row records are idempotent per (org, import, row) and status is derived from row facts", async () => {
    const { router, queries } = fakeRouter();
    const store = new PostgresOrderImportStore(router);
    await store.recordRowSucceeded(TENANT, "imp-1", 7);
    const upsert = queries.find((q) => /INSERT INTO import_rows/i.test(q.text))!;
    expect(upsert.text).toMatch(/ON CONFLICT \(org_id, import_id, row_number\)/);
    expect(upsert.params).toEqual(["org-1", "imp-1", 7]);
    expect(queries.some((q) => /UPDATE imports i SET status/i.test(q.text))).toBe(true);
  });

  it("getStatus returns a bounded view; foreign/missing import is null; assert fails closed", async () => {
    const ok = fakeRouter({
      statusRow: { import_id: "imp-1", total_rows: 3, succeeded_rows: 2, failed_rows: 1 },
      failures: [{ row_number: 9, reason: "customer not found" }],
    });
    const store = new PostgresOrderImportStore(ok.router);
    const view = await store.getStatus(TENANT, "imp-1");
    expect(view).toMatchObject({ importId: "imp-1", status: "completed_with_failures", totalRows: 3, processedRows: 2, failedRows: 1, finished: true });
    expect(view!.failures).toEqual([{ rowNumber: 9, reason: "customer not found" }]);

    const missing = fakeRouter({ found: false });
    const missingStore = new PostgresOrderImportStore(missing.router);
    await expect(missingStore.assertImportBelongsToTenant(TENANT, "imp-x")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(await missingStore.getStatus(TENANT, "imp-x")).toBeNull();
  });
});

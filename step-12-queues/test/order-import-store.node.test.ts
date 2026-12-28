import { describe, expect, it } from "vitest";
import type { TxQueryable } from "../src/sales/db.js";
import type { TenantContext } from "../src/tenant/tenant.js";
import { PostgresOrderImportStore } from "../src/orders/order-import-store-postgres.js";
import type { OrderImportRouter } from "../src/orders/order-import-store.js";
import { PermanentOrderImportError } from "../src/orders/order-import-consumer.js";

const TENANT: TenantContext = { orgId: "org-1", userId: "user-1", role: "member", tier: "shared" };
type Recorded = { text: string; params: unknown[] };

function fakeRouter(opts: { found?: boolean; statusRow?: Record<string, unknown>; failures?: Array<Record<string, unknown>> } = {}) {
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
  const router: OrderImportRouter = { forTenant: async <T>(_tenant: TenantContext, fn: (queryable: TxQueryable) => Promise<T>) => fn(db) };
  return { router, db, queries };
}

describe("PostgresOrderImportStore", () => {
  it("creates imports for the authenticated tenant and rejects mismatched identities before writing", async () => {
    const { router, queries } = fakeRouter();
    const store = new PostgresOrderImportStore(router);
    await store.createImport(TENANT, { importId: "imp-1", orgId: "org-1", userId: "user-1", requestId: "req-1", totalRows: 2 });
    const insert = queries.find((query) => /INSERT INTO imports/i.test(query.text))!;
    expect(insert.params).toEqual(["org-1", "imp-1", "user-1", "req-1", 2]);
    expect(insert.text).toMatch(/ON CONFLICT \(org_id, import_id\) DO NOTHING/);
    const before = queries.length;
    await expect(store.createImport(TENANT, { importId: "imp-2", orgId: "org-other", userId: "user-1", requestId: "r", totalRows: 1 }))
      .rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(queries).toHaveLength(before);
  });

  it("records row success and refreshes status on the caller's transaction", async () => {
    const { router, db, queries } = fakeRouter();
    const store = new PostgresOrderImportStore(router);
    await store.recordRowSucceeded(TENANT, "imp-1", 7, db);
    expect(queries.find((query) => /INSERT INTO import_rows/i.test(query.text))?.params).toEqual(["org-1", "imp-1", 7]);
    expect(queries.some((query) => /UPDATE imports i SET status/i.test(query.text))).toBe(true);
  });

  it("marks an owned import failed after revoked authority, without replacing successful rows", async () => {
    const { router, queries } = fakeRouter();
    await new PostgresOrderImportStore(router).refuseImport(TENANT, "imp-1", "FORBIDDEN: active membership required.");
    const markRows = queries.find((query) => /generate_series/i.test(query.text))!;
    expect(markRows.params).toEqual(["org-1", "imp-1", "FORBIDDEN: active membership required.", "user-1"]);
    expect(markRows.text).toMatch(/WHERE import_rows\.status <> 'succeeded'/);
    expect(queries.some((query) => /UPDATE imports SET status='failed'/i.test(query.text))).toBe(true);
  });

  it("returns bounded status and hides missing or foreign imports", async () => {
    const ok = fakeRouter({ statusRow: { import_id: "imp-1", total_rows: 3, succeeded_rows: 2, failed_rows: 1 }, failures: [{ row_number: 9, reason: "customer not found" }] });
    const view = await new PostgresOrderImportStore(ok.router).getStatus(TENANT, "imp-1");
    expect(view).toMatchObject({ importId: "imp-1", status: "completed_with_failures", totalRows: 3, processedRows: 2, failedRows: 1, finished: true });
    expect(view?.failures).toEqual([{ rowNumber: 9, reason: "customer not found" }]);
    expect(ok.queries.find((query) => /SELECT i\.import_id, i\.total_rows/i.test(query.text))?.params).toEqual(["org-1", "imp-1", "user-1"]);
    const missing = new PostgresOrderImportStore(fakeRouter({ found: false }).router);
    await expect(missing.assertImportBelongsToTenant(TENANT, "imp-x")).rejects.toBeInstanceOf(PermanentOrderImportError);
    expect(await missing.getStatus(TENANT, "imp-x")).toBeNull();
  });
});

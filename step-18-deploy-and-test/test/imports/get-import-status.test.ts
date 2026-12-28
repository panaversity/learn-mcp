import { env } from "cloudflare:workers";
import { createMessageBatch } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { handleImportBatch, IMPORTS_QUEUE } from "../../src/imports/consumer";
import type { CsvRow } from "../../src/imports/csv";
import { callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 12: get_import_status through /mcp. The imports are set up and consumed
// directly (as in consumer.test.ts), so the tests don't wait on the queue.
const url = env.TEST_OWNER_DATABASE_URL;

type Status = {
  imports: { import_id: string; status: string; finished: boolean; rows_total: number; rows_imported: number; rows_failed: number; rows_pending: number; orders_created: number }[];
  failures_by_reason?: { reason: string; rows: number }[];
  failed_rows?: { row: number; reason: string }[];
  failed_rows_not_shown?: number;
};

const row = (n: number, ref: string, product: string, quantity = "1"): CsvRow => ({
  row: n, order_ref: ref, order_date: "2026-11-01", customer_email: "buying@harborstreetmart.example", product, quantity,
});

/** An import of `rows` (out of rowsTotal), recorded and consumed as the queue would. */
async function runImport(user: SignedIn, rows: CsvRow[], rowsTotal = rows.length): Promise<string> {
  const importId = crypto.randomUUID();
  await withDb(url, (db) =>
    db.query("insert into imports (org_id, import_id, started_by, request_id, file_name, rows_total) values ($1, $2, $3, 'test', 'test.csv', $4)", [user.orgId, importId, user.userId, rowsTotal]),
  );
  const body = { v: 1, tenant: { orgId: user.orgId, userId: user.userId, requestId: "test" }, importId, batch: 1, rows };
  await handleImportBatch(createMessageBatch(IMPORTS_QUEUE, [{ id: crypto.randomUUID(), timestamp: Date.now(), attempts: 1, body }]), env);
  return importId;
}

const status = async (user: SignedIn, args: Record<string, unknown> = {}) => {
  const res = await callTool(user.token, "get_import_status", args);
  return { text: res.result?.content?.[0]?.text ?? "", data: res.result?.structuredContent as Status, isError: res.result?.isError };
};

describe.skipIf(!url)("get_import_status", () => {
  let admin: SignedIn;
  let colleague: SignedIn;
  let outsider: SignedIn;
  let mixed: string;

  beforeAll(async () => {
    admin = await signIn("Status Admin");
    [colleague, outsider] = await Promise.all([signIn("Status Colleague", { joinOrgId: admin.orgId }), signIn("Status Outsider")]);
    await seedCompany(url, admin.orgId);
    // 2 good orders and 12 unknown products: more failures than the response lists.
    mixed = await runImport(admin, [row(1, "G1", "Barcode Scanner"), row(2, "G2", "USB-C Cable 1m"), ...Array.from({ length: 12 }, (_, i) => row(i + 3, `BAD${i}`, `Gadget ${i}`))]);
  });

  afterAll(async () => {
    if (admin) await removeCompany(url, admin.orgId);
  });

  it("reports done and failed rows, and lists only the first failures with a count of the rest", async () => {
    const { data, text } = await status(admin, { import_id: mixed });
    expect(data.imports).toEqual([
      expect.objectContaining({ import_id: mixed, status: "finished", finished: true, rows_total: 14, rows_imported: 2, rows_failed: 12, rows_pending: 0, orders_created: 2 }),
    ]);
    expect(data.failed_rows).toHaveLength(10);
    expect(data.failed_rows![0]).toEqual({ row: 3, reason: expect.stringMatching(/Unknown product "Gadget 0"/) });
    expect(data.failed_rows_not_shown).toBe(2);
    expect(data.failures_by_reason!.reduce((n, r) => n + r.rows, 0)).toBeGreaterThanOrEqual(10);
    expect(text).toMatch(/2 of 14 rows imported into 2 orders, 12 failed/);
    expect(text).toMatch(/and 2 more failed rows/);
    // Small enough for a model's context, whatever the import's size.
    expect(JSON.stringify(data).length).toBeLessThan(5_000);
  });

  it("shows a running import's rows still waiting", async () => {
    const running = await runImport(admin, [row(1, "P1", "Barcode Scanner")], 3);
    const { data, text } = await status(admin, { import_id: running });
    expect(data.imports[0]).toMatchObject({ status: "running", finished: false, rows_imported: 1, rows_pending: 2 });
    expect(text).toMatch(/still running \(2 rows waiting\)/);
  });

  it("lists your recent imports when no import_id is given", async () => {
    const { data } = await status(admin);
    expect(data.imports.length).toBeGreaterThanOrEqual(2);
    expect(data.imports.map((i) => i.import_id)).toContain(mixed);
    expect(data.failed_rows).toBeUndefined();
  });

  it("shows nothing of another user's import, in the same company or another", async () => {
    for (const user of [colleague, outsider]) {
      const one = await status(user, { import_id: mixed });
      expect(one.data.imports).toEqual([]);
      expect(one.text).toMatch(/No import .* that you started/);
      expect((await status(user)).data.imports).toEqual([]);
    }
  });

  it("refuses an import_id that isn't an id, saying what it should be", async () => {
    const res = await callTool(admin.token, "get_import_status", { import_id: "latest" });
    expect(res.result?.isError).toBe(true);
    expect(JSON.stringify(res.result?.content)).toMatch(/import_id must be the id bulk_import_orders returned/);
  });
});

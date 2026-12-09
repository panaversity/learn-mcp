import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { callConfirmed, callTool, postMcp, readBody } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 12: bulk_import_orders, the queue's producer, through /mcp. It checks
// the file, records the import and queues the rows; what the consumer does
// with them is tested in consumer.test.ts.
const url = env.TEST_OWNER_DATABASE_URL;

const CSV = [
  "order_ref,order_date,customer_email,product,quantity",
  "IMP-1,2026-11-01,buying@harborstreetmart.example,Barcode Scanner,2",
  "IMP-1,2026-11-01,buying@harborstreetmart.example,USB-C Cable 1m,10",
  "IMP-2,2026-11-02,buying@harborstreetmart.example,Barcode Scanner,1",
].join("\n");

let admin: SignedIn;
let member: SignedIn;

const importsOf = (orgId: string) =>
  withDb(url, async (db) => (await db.query("select import_id, started_by, file_name, rows_total, status from imports where org_id = $1", [orgId])).rows);

describe.skipIf(!url)("bulk_import_orders", () => {
  beforeAll(async () => {
    admin = await signIn("Import Admin");
    member = await signIn("Import Member", { joinOrgId: admin.orgId });
    await seedCompany(url, admin.orgId);
  });

  afterAll(async () => {
    if (admin) await removeCompany(url, admin.orgId);
  });

  it("records the import and answers at once with an import ID", async () => {
    const res = await callConfirmed(admin.token, "bulk_import_orders", { csv: CSV, file_name: "november.csv" });
    expect(res.result?.isError).toBeFalsy();
    const out = res.result?.structuredContent as { import_id: string; status: string; rows: number; orders: number; messages_queued: number };
    expect(out).toMatchObject({ status: "running", rows: 3, orders: 2, messages_queued: 1, rows_not_queued: 0 });
    expect(res.result?.content?.[0]?.text).toContain(`get_import_status with import_id "${out.import_id}"`);
    expect(await importsOf(admin.orgId)).toContainEqual(
      expect.objectContaining({ import_id: out.import_id, started_by: admin.userId, file_name: "november.csv", rows_total: 3 }),
    );
  });

  it("refuses a member (admins only), and records nothing", async () => {
    const before = (await importsOf(admin.orgId)).length;
    const res = await callTool(member.token, "bulk_import_orders", { csv: CSV });
    expect(res.result?.isError).toBe(true);
    expect(JSON.stringify(res.result?.content)).toMatch(/Forbidden \(403\): only admins/);
    expect(await importsOf(admin.orgId)).toHaveLength(before);
  });

  it("refuses a file with the wrong header, saying what to fix, and records nothing", async () => {
    const before = (await importsOf(admin.orgId)).length;
    const res = await callTool(admin.token, "bulk_import_orders", { csv: "ref,date,email,product,qty\nA,2026-11-01,x,y,1" });
    expect(res.result?.isError).toBe(true);
    expect(JSON.stringify(res.result?.content)).toMatch(/Missing: order_ref, order_date, customer_email, quantity/);
    expect(await importsOf(admin.orgId)).toHaveLength(before);
  });

  it("is listed with honest annotations: it writes, doesn't destroy, and isn't idempotent", async () => {
    const body = (await readBody(await postMcp(admin.token, "tools/list"))) as unknown as { result: { tools: { name: string; annotations: unknown }[] } };
    const tool = body.result.tools.find((t) => t.name === "bulk_import_orders");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });
});

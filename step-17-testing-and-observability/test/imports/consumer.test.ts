import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db/client";
import { DEAD_LETTER_QUEUE, handleImportBatch, IMPORTS_QUEUE } from "../../src/imports/consumer";
import type { CsvRow } from "../../src/imports/csv";
import type { ImportMessage } from "../../src/imports/messages";
import { callConfirmed, callTool } from "../helpers/mcp";
import { removeCompany, seedCompany } from "../helpers/seed";
import { signIn, type SignedIn } from "../helpers/sign-in";

// Step 12: the queue consumer, called directly with test batches (as
// Cloudflare would call the Worker's queue() handler), against your Neon dev
// branch. Without .env these tests are skipped.
const url = env.TEST_OWNER_DATABASE_URL;

const CUSTOMER = "buying@harborstreetmart.example";
let nextMessage = 1;

/** A CSV row, as bulk_import_orders would have queued it. */
const row = (n: number, ref: string, product: string, quantity: string, extra: Partial<CsvRow> = {}): CsvRow => ({
  row: n, order_ref: ref, order_date: "2026-11-01", customer_email: CUSTOMER, product, quantity, ...extra,
});

/** Records an import as bulk_import_orders does (as the owner, so tests can set up any company). */
async function newImport(user: SignedIn, rowsTotal: number): Promise<string> {
  const importId = crypto.randomUUID();
  await withDb(url, (db) =>
    db.query("insert into imports (org_id, import_id, started_by, request_id, rows_total) values ($1, $2, $3, 'test-request', $4)", [user.orgId, importId, user.userId, rowsTotal]),
  );
  return importId;
}

function message(user: SignedIn, importId: string, rows: CsvRow[], batch = 1): ImportMessage {
  return { v: 1, tenant: { orgId: user.orgId, userId: user.userId, requestId: "test-request" }, importId, batch, rows };
}

/** Runs one batch through the consumer and returns which messages were acked and which retried. */
async function consume(queue: string, bodies: unknown[], workerEnv: Env = env) {
  const batch = createMessageBatch(queue, bodies.map((body) => ({ id: `m${nextMessage++}`, timestamp: Date.now(), attempts: 1, body })));
  const ctx = createExecutionContext();
  await handleImportBatch(batch, workerEnv);
  const result = await getQueueResult(batch, ctx);
  return { acked: result.explicitAcks.length, retried: result.retryMessages };
}

const statusOf = (orgId: string, importId: string) =>
  withDb(url, async (db) => {
    const { rows: [i] } = await db.query<{ status: string; status_reason: string | null }>("select status, status_reason from imports where org_id = $1 and import_id = $2", [orgId, importId]);
    const { rows } = await db.query<{ row_number: number; status: string; order_number: string | null; reason: string | null }>(
      "select row_number, status, order_number, reason from import_rows where org_id = $1 and import_id = $2 order by row_number",
      [orgId, importId],
    );
    return { ...i!, rows };
  });

const importedOrders = (orgId: string, importId: string) =>
  withDb(url, async (db) =>
    (await db.query<{ import_ref: string; lines: number; total: string }>(
      `select o.import_ref, count(*)::int as lines, sum(i.quantity * i.unit_price)::text as total
       from orders o join order_items i on i.org_id = o.org_id and i.order_number = o.order_number
       where o.org_id = $1 and o.import_id = $2 group by o.import_ref order by o.import_ref`,
      [orgId, importId],
    )).rows,
  );

describe.skipIf(!url)("order import consumer", () => {
  let admin: SignedIn;
  let other: SignedIn;

  beforeAll(async () => {
    [admin, other] = await Promise.all([signIn("Consumer Admin"), signIn("Other Admin")]);
    await Promise.all([seedCompany(url, admin.orgId), seedCompany(url, other.orgId)]);
  });

  afterAll(async () => {
    if (admin) await removeCompany(url, admin.orgId);
    if (other) await removeCompany(url, other.orgId);
  });

  it("imports good orders at catalog prices, and records each bad row with a reason", async () => {
    const rows = [
      row(1, "A", "Barcode Scanner", "2"),
      row(2, "A", "USB-C Cable 1m", "10"),
      row(3, "B", "Flux Capacitor", "1"), // unknown product: fails order B
      row(4, "B", "Barcode Scanner", "1"),
      row(5, "C", "Barcode Scanner", "0"), // bad quantity
      row(6, "D", "Barcode Scanner", "1", { order_date: "2026-02-30" }), // not a real date
      row(7, "", "Barcode Scanner", "1"), // no order_ref
      row(8, "E", "Barcode Scanner", "1", { customer_email: "nobody@example.com" }), // unknown customer
    ];
    const importId = await newImport(admin, rows.length);
    expect(await consume(IMPORTS_QUEUE, [message(admin, importId, rows)])).toEqual({ acked: 1, retried: [] });

    const status = await statusOf(admin.orgId, importId);
    expect(status.status).toBe("finished");
    expect(status.rows.filter((r) => r.status === "imported").map((r) => r.row_number)).toEqual([1, 2]);
    const reasons = Object.fromEntries(status.rows.filter((r) => r.status === "failed").map((r) => [r.row_number, r.reason]));
    expect(reasons[3]).toMatch(/Unknown product "Flux Capacitor"/);
    expect(reasons[4]).toMatch(/order "B" has a bad row \(row 3\)/);
    expect(reasons[5]).toMatch(/quantity "0" must be a whole number from 1 to 10,000/);
    expect(reasons[6]).toMatch(/isn't a real date/);
    expect(reasons[7]).toMatch(/order_ref is empty/);
    expect(reasons[8]).toMatch(/Unknown customer "nobody@example.com"/);
    // Only order A exists, with both lines.
    expect(await importedOrders(admin.orgId, importId)).toEqual([expect.objectContaining({ import_ref: "A", lines: 2 })]);
  });

  it("is idempotent: the same message delivered twice creates each order once", async () => {
    const rows = [row(1, "X", "Barcode Scanner", "1"), row(2, "Y", "USB-C Cable 1m", "3")];
    const importId = await newImport(admin, rows.length);
    const msg = message(admin, importId, rows);
    await consume(IMPORTS_QUEUE, [msg]);
    const first = await importedOrders(admin.orgId, importId);
    // Redelivered, and even delivered twice in one batch.
    expect(await consume(IMPORTS_QUEUE, [msg, msg])).toEqual({ acked: 2, retried: [] });
    expect(await importedOrders(admin.orgId, importId)).toEqual(first);
    expect(first).toHaveLength(2);
    expect((await statusOf(admin.orgId, importId)).rows).toHaveLength(2);
  });

  it("drops a message whose import belongs to another company, and writes nothing anywhere", async () => {
    const importId = await newImport(admin, 1);
    // Company B's envelope pointing at company A's import (a forged or mixed-up message).
    const forged = message(other, importId, [row(1, "F", "Barcode Scanner", "1")]);
    expect(await consume(IMPORTS_QUEUE, [forged])).toEqual({ acked: 1, retried: [] });
    expect((await statusOf(admin.orgId, importId)).rows).toEqual([]);
    expect(await importedOrders(admin.orgId, importId)).toEqual([]);
    expect(await importedOrders(other.orgId, importId)).toEqual([]);
  });

  it("drops a malformed message without retrying it", async () => {
    expect(await consume(IMPORTS_QUEUE, [{ v: 1, importId: "not-a-uuid" }, "hello"])).toEqual({ acked: 2, retried: [] });
  });

  it("refuses the remaining batches when the user is removed mid-import", async () => {
    const rows = [row(1, "R1", "Barcode Scanner", "1"), row(2, "R2", "Barcode Scanner", "1")];
    const leaver = await signIn("Leaving Admin", { joinOrgId: admin.orgId });
    await env.DB.prepare(`update "member" set "role" = 'admin' where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, leaver.userId).run();
    const importId = await newImport(leaver, rows.length);

    await consume(IMPORTS_QUEUE, [message(leaver, importId, [rows[0]!], 1)]);
    // Removed from the company between two batches.
    await env.DB.prepare(`delete from "member" where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, leaver.userId).run();
    expect(await consume(IMPORTS_QUEUE, [message(leaver, importId, [rows[1]!], 2)])).toEqual({ acked: 1, retried: [] });

    const status = await statusOf(admin.orgId, importId);
    expect(status.status).toBe("refused");
    expect(status.status_reason).toMatch(/no longer a member/);
    expect(status.rows.map((r) => r.row_number)).toEqual([1]); // the second batch wrote nothing
    expect((await importedOrders(admin.orgId, importId)).map((o) => o.import_ref)).toEqual(["R1"]);
  });

  it("refuses the remaining batches when the user is demoted to member mid-import", async () => {
    const demoted = await signIn("Demoted Admin", { joinOrgId: admin.orgId });
    await env.DB.prepare(`update "member" set "role" = 'admin' where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, demoted.userId).run();
    const importId = await newImport(demoted, 2);
    await consume(IMPORTS_QUEUE, [message(demoted, importId, [row(1, "D1", "Barcode Scanner", "1")], 1)]);
    await env.DB.prepare(`update "member" set "role" = 'member' where "organizationId" = ? and "userId" = ?`).bind(admin.orgId, demoted.userId).run();
    await consume(IMPORTS_QUEUE, [message(demoted, importId, [row(2, "D2", "Barcode Scanner", "1")], 2)]);

    const status = await statusOf(admin.orgId, importId);
    expect(status.status).toBe("refused");
    expect(status.status_reason).toMatch(/no longer an admin/);
    expect((await importedOrders(admin.orgId, importId)).map((o) => o.import_ref)).toEqual(["D1"]);
  });

  it("retries a message, with a delay, when the database can't be reached", async () => {
    const importId = await newImport(admin, 1);
    const unreachable = { ...env, HYPERDRIVE: { ...env.HYPERDRIVE, connectionString: "postgresql://unused:unused@127.0.0.1:1/unused" } } as Env;
    const result = await consume(IMPORTS_QUEUE, [message(admin, importId, [row(1, "T", "Barcode Scanner", "1")])], unreachable);
    expect(result.acked).toBe(0);
    // (The test batch records the retry; the 30 s delay we pass isn't reported back by the test helper.)
    expect(result.retried).toEqual([expect.objectContaining({ msgId: expect.any(String) })]);
    expect((await statusOf(admin.orgId, importId)).rows).toEqual([]); // nothing half-written
  });

  it("the dead-letter consumer marks a dead message's rows failed, so the import still finishes", async () => {
    const rows = [row(1, "OK", "Barcode Scanner", "1"), row(2, "DEAD", "Barcode Scanner", "1")];
    const importId = await newImport(admin, rows.length);
    await consume(IMPORTS_QUEUE, [message(admin, importId, [rows[0]!], 1)]);
    expect((await statusOf(admin.orgId, importId)).status).toBe("running");

    // The second message ran out of retries and was moved to the dead-letter queue.
    expect(await consume(DEAD_LETTER_QUEUE, [message(admin, importId, [rows[1]!], 2)])).toEqual({ acked: 1, retried: [] });
    const status = await statusOf(admin.orgId, importId);
    expect(status.status).toBe("finished");
    expect(status.rows).toEqual([
      expect.objectContaining({ row_number: 1, status: "imported" }),
      expect.objectContaining({ row_number: 2, status: "failed", reason: expect.stringMatching(/after several tries/) }),
    ]);
  });

  it("end to end: bulk_import_orders, the real local queue, the consumer, a finished import", async () => {
    const csv = ["order_ref,order_date,customer_email,product,quantity", `E2E-1,2026-11-03,${CUSTOMER},Barcode Scanner,4`, `E2E-2,2026-11-03,${CUSTOMER},Nope,1`].join("\n");
    const res = await callConfirmed(admin.token, "bulk_import_orders", { csv });
    const importId = (res.result?.structuredContent as { import_id: string }).import_id;
    // The local queue delivers after max_batch_timeout (5 s); poll until the import finishes.
    let status = await statusOf(admin.orgId, importId);
    for (let i = 0; i < 40 && status.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      status = await statusOf(admin.orgId, importId);
    }
    expect(status.status).toBe("finished");
    expect(status.rows.map((r) => r.status)).toEqual(["imported", "failed"]);
  }, 30_000);
});

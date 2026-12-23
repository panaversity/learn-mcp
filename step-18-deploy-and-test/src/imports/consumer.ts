import type { Client } from "pg";
import { forTenant } from "../db/tenant";
import { databaseUrlFor, placementOf } from "../db/router";
import { resolveTenant } from "../tenant";
import { quoteValue } from "../security/untrusted";
import { IMPORTS_DEAD_LETTER } from "../security/service-identities";
import { importMessageSchema, type ImportMessage } from "./messages";
import { finishIfComplete, recordFailedRows, recordImportedRows, stopImport } from "./store";
import type { CsvRow } from "./csv";

/**
 * Step 12: the order-imports queue's CONSUMER, and its dead-letter queue's.
 *
 * Cloudflare calls the Worker's queue() handler (src/index.ts) with a batch of
 * messages; batch.queue says which queue they came from. Each message is up
 * to 50 CSV rows of one import, put there by bulk_import_orders.
 *
 * Delivery is AT LEAST ONCE: a message can arrive again (after a retry, or
 * rarely even after it succeeded). So every write here is idempotent: a row
 * already recorded in import_rows is skipped, and an order is unique per
 * (company, import, order_ref), so a repeat never creates a second order.
 *
 * Which errors retry the message, and which don't:
 *   RETRY (message.retry, with a growing delay): failures that may pass next
 *     time, such as Neon asleep or restarting, a dropped connection, a timeout,
 *     or the auth database unreachable. Nothing is half-written, because each
 *     message is ONE transaction that rolls back.
 *   NO RETRY (record it and ack): problems that would fail the same way forever.
 *     - A bad row (a bad date, an unknown customer or product, a bad quantity):
 *       recorded in import_rows as failed with a reason, and the rest go on.
 *     - The user who started the import may no longer import: the import is
 *       marked refused, and nothing more is written.
 *     - A malformed message, or one whose import doesn't belong to the
 *       envelope's company: logged and dropped. Retrying can't fix it.
 * After max_retries (wrangler.jsonc), a message goes to the dead-letter queue,
 * whose consumer (below) marks its rows failed, so the import still finishes.
 */

// The production names. Step 18: staging's queues carry an environment prefix
// (learn-mcp-step-18-staging-order-imports), so the consumer tells them apart
// by the ending, which every environment shares, never by the full name.
export const IMPORTS_QUEUE = "learn-mcp-step-18-order-imports";
export const DEAD_LETTER_QUEUE = "learn-mcp-step-18-order-imports-dlq";
export const isDeadLetterQueue = (queue: string): boolean => queue.endsWith("-order-imports-dlq");

/** Only admins may import orders in bulk (the same rule as bulk_import_orders). */
const IMPORT_ROLE = "admin";
const MAX_ORDER_NUMBER = 99_999;
const MAX_QUANTITY = 10_000;

export async function handleImportBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const deadLetters = isDeadLetterQueue(batch.queue);
  // One message at a time: each opens one short transaction, so a batch of 10
  // never holds 10 database connections at once.
  for (const message of batch.messages) {
    try {
      if (deadLetters) await handleDeadLetter(message.body, env);
      else await handleImportMessage(message.body, env);
      message.ack();
    } catch (error) {
      if (error instanceof DropMessage) {
        // It can never succeed: log it (no data, just ids and why) and drop it.
        console.warn(JSON.stringify({ event: "import_message_dropped", queue: batch.queue, message_id: message.id, reason: error.message, ...error.ids }));
        message.ack();
        continue;
      }
      // May pass next time. Retry this message alone (the others in the batch
      // keep their own outcome), waiting longer each time: 30 s, 60 s, 120 s.
      const delaySeconds = Math.min(30 * 2 ** (message.attempts - 1), 600);
      console.error(JSON.stringify({ event: "import_message_retry", queue: batch.queue, message_id: message.id, attempts: message.attempts, delay_s: delaySeconds, code: errorCode(error) }));
      message.retry({ delaySeconds });
    }
  }
}

/** A message that can never succeed: acknowledged and logged, never retried. */
class DropMessage extends Error {
  constructor(
    reason: string,
    readonly ids: Partial<{ org_id: string; user_id: string; request_id: string; import_id: string }> = {},
  ) {
    super(reason);
  }
}

/** Reads a message with the same schema the producer used. A message that doesn't fit is dropped. */
function readMessage(body: unknown): ImportMessage {
  const parsed = importMessageSchema.safeParse(body);
  if (!parsed.success) throw new DropMessage("malformed message");
  return parsed.data;
}

const idsOf = (m: ImportMessage) => ({ org_id: m.tenant.orgId, user_id: m.tenant.userId, request_id: m.tenant.requestId, import_id: m.importId });

/**
 * Checks that the import exists in the envelope's company and was started by
 * the envelope's user. Row-level security already limits the query to that
 * company, so another company's import simply isn't found.
 */
async function loadImport(db: Client, m: ImportMessage): Promise<{ status: string }> {
  const { rows: [found] } = await db.query<{ status: string; started_by: string }>(
    "select status, started_by from imports where org_id = $1 and import_id = $2",
    [m.tenant.orgId, m.importId],
  );
  if (!found) throw new DropMessage("import not found in this company", idsOf(m));
  if (found.started_by !== m.tenant.userId) throw new DropMessage("import was started by another user", idsOf(m));
  return found;
}

async function handleImportMessage(body: unknown, env: Env): Promise<void> {
  const m = readMessage(body);
  const { orgId, userId, requestId } = m.tenant;

  // Authority at run time. The import may have been started minutes ago, and
  // the user may have been removed or demoted since, so check NOW, in the auth
  // database, exactly as every /mcp request does (resolveTenant). Never trust
  // the role the user had when the import began.
  const tenant = await resolveTenant(env.DB, { orgId, userId }, requestId, (id) => placementOf(env, id));
  // The tenant router picks the company's database (shared or dedicated). The
  // company comes from the envelope, which came from the verified token.
  const databaseUrl = databaseUrlFor(env, tenant ?? (await placementOf(env, orgId)));
  const db = { tenant: { orgId }, databaseUrl };

  if (!tenant || tenant.role !== IMPORT_ROLE) {
    const reason = !tenant
      ? "Stopped: the user who started this import is no longer a member of the company. Rows not yet imported were not imported."
      : "Stopped: the user who started this import is no longer an admin, and only admins may import orders. Rows not yet imported were not imported.";
    await forTenant(db, async (client) => {
      await loadImport(client, m);
      await stopImport(client, orgId, m.importId, "refused", reason);
    });
    console.warn(JSON.stringify({ event: "import_refused", ...idsOf(m), batch: m.batch, member: Boolean(tenant) }));
    return;
  }

  const summary = await forTenant(db, async (client) => {
    const found = await loadImport(client, m);
    // A stopped import (refused, or failed to queue) writes nothing more.
    if (found.status !== "running") return { skipped: m.rows.length, imported: 0, failed: 0 };
    const result = await importRows(client, orgId, m.importId, m.rows);
    await finishIfComplete(client, orgId, m.importId);
    return result;
  });
  console.log(JSON.stringify({ event: "import_batch_done", ...idsOf(m), batch: m.batch, ...summary }));
}

/**
 * The dead-letter queue's consumer. A message lands there after its last
 * retry failed, so its rows were never written. Mark each of them failed (rows
 * already recorded keep their outcome), so the import can finish and the user
 * sees which rows to import again. It writes no orders, so it needs no role
 * check: it only records what happened, in the import's own company.
 */
async function handleDeadLetter(body: unknown, env: Env): Promise<void> {
  const m = readMessage(body);
  const databaseUrl = databaseUrlFor(env, await placementOf(env, m.tenant.orgId));
  await forTenant({ tenant: { orgId: m.tenant.orgId }, databaseUrl }, async (client) => {
    await loadImport(client, m);
    await recordFailedRows(
      client,
      m.tenant.orgId,
      m.importId,
      m.rows.map((r) => ({ row: r.row, reason: "Not imported: the server couldn't save this row after several tries (the database was unavailable). Import this row again." })),
    );
    await finishIfComplete(client, m.tenant.orgId, m.importId);
  });
  console.warn(JSON.stringify({ event: "import_dead_letter", ...idsOf(m), batch: m.batch, rows: m.rows.length, by: IMPORTS_DEAD_LETTER.id }));
}

// ---------- Rows to orders ----------

type Line = { row: number; product: string; quantity: number };
type Order = { ref: string; rows: number[]; date: string; email: string; lines: Line[] };
type Failure = { row: number; reason: string };

/**
 * Imports one message's rows, in the caller's transaction. Returns counts for the log.
 * Rows with the same order_ref are one order: if any of its rows is bad, none
 * of the order is imported, and every row says why.
 */
async function importRows(db: Client, orgId: string, importId: string, all: readonly CsvRow[]) {
  // Idempotency, part 1: rows this import already recorded (a repeated
  // message) are skipped, whatever happened to them the first time.
  const { rows: done } = await db.query<{ row_number: number }>(
    "select row_number from import_rows where org_id = $1 and import_id = $2 and row_number = any($3::int[])",
    [orgId, importId, all.map((r) => r.row)],
  );
  const seen = new Set(done.map((d) => d.row_number));
  const rows = all.filter((r) => !seen.has(r.row));

  const failures: Failure[] = [];
  const orders = groupIntoOrders(rows, failures);

  // Look up every customer and product of the message at once (two queries, not two per row).
  const customers = await lookup(db, "select customer_id as id, lower(email) as key from customers where org_id = $1 and lower(email) = any($2::text[])", orgId, orders.map((o) => o.email));
  const products = await lookup(db, "select product_id as id, lower(name) as key from products where org_id = $1 and lower(name) = any($2::text[])", orgId, orders.flatMap((o) => o.lines.map((l) => l.product)));

  // One import at a time per company, until COMMIT, so two messages can't pick
  // the same next order number (the same lock create_order takes).
  if (orders.length) await db.query("select pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [orgId]);

  let imported = 0;
  for (const order of orders) {
    const problems = [
      ...(customers.has(order.email.toLowerCase()) ? [] : [{ row: order.rows[0]!, reason: `Unknown customer ${quoteValue(order.email)}: no customer with this email in the company. Add the customer first, or fix the email.` }]),
      ...order.lines.filter((l) => !products.has(l.product.toLowerCase())).map((l) => ({ row: l.row, reason: `Unknown product ${quoteValue(l.product)}: use the exact product name from the catalog.` })),
    ];
    if (problems.length) {
      failures.push(...failWholeOrder(order, problems));
      continue;
    }

    // Idempotency, part 2: the order may already exist. Two deliveries of the
    // same message can run at the same moment: both pass the "seen" check
    // above, then the second waits for the lock and finds the first one's
    // order here. It records the rows against that order instead of making a
    // copy (and the unique key on orders would refuse a copy anyway).
    const { rows: [existing] } = await db.query<{ order_number: string }>(
      "select order_number from orders where org_id = $1 and import_id = $2 and import_ref = $3",
      [orgId, importId, order.ref],
    );
    let orderNumber = existing?.order_number;
    if (!orderNumber) {
      const { rows: [{ last }] } = await db.query<{ last: number }>(
        "select coalesce(max(substring(order_number from 4)::int), 0) as last from orders where org_id = $1",
        [orgId],
      );
      if (last >= MAX_ORDER_NUMBER) {
        failures.push(...order.rows.map((row) => ({ row, reason: "Not imported: the company has used every order number (SO-99999)." })));
        continue;
      }
      orderNumber = `SO-${String(last + 1).padStart(5, "0")}`;
      await db.query(
        "insert into orders (org_id, order_number, customer_id, order_date, import_id, import_ref) values ($1, $2, $3, $4::date, $5, $6)",
        [orgId, orderNumber, customers.get(order.email.toLowerCase()), order.date, importId, order.ref],
      );
      // Prices come from the catalog now, in SQL, as in create_order. The CSV never sets a price.
      await db.query(
        `insert into order_items (org_id, order_number, product_id, quantity, unit_price)
         select $1, $2, p.product_id, q.quantity, p.list_price
         from unnest($3::int[], $4::int[]) as q(product_id, quantity)
         join products p on p.org_id = $1 and p.product_id = q.product_id`,
        [orgId, orderNumber, order.lines.map((l) => products.get(l.product.toLowerCase())), order.lines.map((l) => l.quantity)],
      );
    }
    await recordImportedRows(db, orgId, importId, order.rows, orderNumber);
    imported += order.rows.length;
  }

  await recordFailedRows(db, orgId, importId, failures);
  return { skipped: seen.size, imported, failed: failures.length };
}

/**
 * Checks each row's values and groups the good ones into orders. A bad row
 * fails its whole order (every row of it gets a reason), so an order is never
 * imported with lines missing.
 */
function groupIntoOrders(rows: readonly CsvRow[], failures: Failure[]): Order[] {
  const byRef = new Map<string, CsvRow[]>();
  for (const r of rows) {
    if (r.order_ref === "") {
      failures.push({ row: r.row, reason: "order_ref is empty: every row needs the reference of the order it belongs to." });
      continue;
    }
    byRef.set(r.order_ref, [...(byRef.get(r.order_ref) ?? []), r]);
  }

  const orders: Order[] = [];
  for (const [ref, lines] of byRef) {
    const problems = lines.flatMap((r) => rowProblems(r).map((reason) => ({ row: r.row, reason })));
    const first = lines[0]!;
    for (const r of lines.slice(1)) {
      if (r.order_date !== first.order_date || r.customer_email.toLowerCase() !== first.customer_email.toLowerCase()) {
        problems.push({ row: r.row, reason: `Order ${quoteValue(ref)} has different dates or customers on different rows (row ${first.row} and row ${r.row}). All rows of one order need the same order_date and customer_email.` });
      }
    }
    const products = lines.map((r) => r.product.toLowerCase());
    for (const r of lines) {
      if (products.indexOf(r.product.toLowerCase()) !== lines.indexOf(r)) {
        problems.push({ row: r.row, reason: `Product ${quoteValue(r.product)} appears twice in order ${quoteValue(ref)}. Put it on one row with the total quantity.` });
      }
    }
    const order = { ref, rows: lines.map((r) => r.row), date: first.order_date, email: first.customer_email, lines: lines.map((r) => ({ row: r.row, product: r.product, quantity: Number(r.quantity) })) };
    if (problems.length) failures.push(...failWholeOrder(order, problems));
    else orders.push(order);
  }
  return orders;
}

/** What is wrong with one row's values, in words the user can act on. */
function rowProblems(r: CsvRow): string[] {
  const problems: string[] = [];
  if (r.order_ref.length > 50) problems.push("order_ref is longer than 50 characters.");
  if (!isValidDate(r.order_date)) problems.push(`order_date ${quoteValue(r.order_date, 20)} isn't a real date in the form YYYY-MM-DD.`);
  else if (r.order_date < "2000-01-01" || r.order_date > tomorrowUtc()) problems.push(`order_date ${r.order_date} is out of range: it must be from 2000-01-01 up to today.`);
  if (r.customer_email === "" || r.customer_email.length > 254) problems.push("customer_email is empty or too long.");
  if (r.product === "" || r.product.length > 100) problems.push("product is empty or longer than 100 characters.");
  if (!/^[0-9]{1,5}$/.test(r.quantity) || Number(r.quantity) < 1 || Number(r.quantity) > MAX_QUANTITY) {
    problems.push(`quantity ${quoteValue(r.quantity, 20)} must be a whole number from 1 to ${MAX_QUANTITY.toLocaleString("en-US")}.`);
  }
  return problems;
}

/** Every row of an order fails: the bad rows with their own reasons, the others pointing at them. */
function failWholeOrder(order: Pick<Order, "ref" | "rows">, problems: Failure[]): Failure[] {
  const bad = new Map<number, string>();
  for (const p of problems) bad.set(p.row, bad.has(p.row) ? `${bad.get(p.row)} ${p.reason}` : p.reason);
  const badRows = [...bad.keys()].sort((a, b) => a - b);
  return order.rows.map((row) => ({
    row,
    reason: bad.get(row) ?? `Not imported because order ${quoteValue(order.ref)} has a bad row (row ${badRows.join(", row ")}). Fix that row and import the whole order again.`,
  }));
}

/** A real calendar date in the form YYYY-MM-DD (so 2026-02-30 is refused). */
function isValidDate(text: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** One day ahead of UTC, as create_order allows: the user's "today" may already be tomorrow in UTC. */
function tomorrowUtc(): string {
  return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
}

/** Runs a lookup query (id, key) for these keys, lower-cased, and returns key -> id. */
async function lookup(db: Client, sql: string, orgId: string, keys: readonly string[]): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const { rows } = await db.query<{ id: number; key: string }>(sql, [orgId, [...new Set(keys.map((k) => k.toLowerCase()))]]);
  return new Map(rows.map((r) => [r.key, r.id]));
}

/** The Postgres SQLSTATE code if there is one, otherwise the error's class name (never the message, which can hold data). */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}

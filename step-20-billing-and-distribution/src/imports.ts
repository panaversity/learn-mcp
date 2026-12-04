/**
 * Step 12: background work with Cloudflare Queues.
 *
 * A tool call has to answer in seconds, but a customer arriving with a year of
 * orders in a CSV is thousands of rows. So the tool does three cheap things:
 *
 * 1. validate the CSV's header and size,
 * 2. record one `imports` row in Neon (so progress has somewhere to live),
 * 3. put the rows on the `order-imports` queue, fifty rows per message.
 *
 * It then answers with an import id. The Worker's `queue()` handler (in
 * src/index.ts) consumes those messages later, in batches, and writes the orders
 * to Neon through the same tenant router and the same `saveOrder` the chat tools
 * use.
 *
 * Three rules make that safe to retry, because Queues delivers **at least
 * once**:
 *
 * - **A row is claimed before it is written.** `import_rows` has one row per
 *   (import, row number) and the consumer inserts it with `on conflict do
 *   nothing returning`. A retried message finds the row already there, gets no
 *   claim and moves on, so a retried batch cannot create a second order.
 * - **One row fails without losing the batch.** Each row runs inside a
 *   savepoint: a bad customer id rolls back that row only, and the failure is
 *   recorded with its reason. The rest of the batch still commits.
 * - **The person is re-checked when the work runs, not when it was queued.** A
 *   queue message can be consumed minutes later, so the consumer re-reads the
 *   user's membership from the auth database. If the user has been removed (or
 *   their role may not import), the import is marked `refused` and nothing more
 *   is written.
 *
 * The tenant envelope on every message (`orgId`, `orgName`, `userId`,
 * `requestId`) is the same idea as step 7's: background work carries who it is
 * for, and the consumer re-checks it instead of trusting it.
 */

import type { Auth } from "./auth";
import type { Database, Row } from "./db";
import { recheckMembership } from "./identity";
import { OrderInputError, saveOrder } from "./orders";

/** ---------------------------------------------------------------------------
 * Shapes and limits
 * ------------------------------------------------------------------------- */

/** The columns the CSV must have, in any order. Anything else is refused early. */
export const IMPORT_HEADER = ["row", "customer_id", "product_id", "quantity", "order_date"] as const;
export type ImportColumn = (typeof IMPORT_HEADER)[number];

/**
 * The CSV travels inside the tool call, so it passes through the model's
 * context. These limits keep that payload small; a bigger file needs the File
 * Uploads extension (see NOTES.md).
 */
export const MAX_IMPORT_CHARS = 100_000;
export const MAX_IMPORT_ROWS = 500;

/** One message is one database transaction: small enough to retry cheaply. */
export const ROWS_PER_MESSAGE = 50;

/** A status answer names the first few failures and counts the rest. */
export const MAX_REPORTED_FAILURES = 10;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** One CSV order line, as it travels on the queue. */
export type ImportRow = {
  /** The CSV's own row number, 1-based, unique in the file. Idempotency key. */
  row_no: number;
  customer_id: string;
  product_id: string;
  quantity: number;
  order_date: string | null;
  /**
   * Why this row cannot be imported, filled in by the producer when the row is
   * structurally wrong (empty id, quantity of zero). The row still travels, so
   * the consumer records it as a failed row with a reason instead of silently
   * dropping it.
   */
  error: string | null;
};

/** The message body: the tenant envelope plus this batch's rows. */
export type ImportMessage = {
  /** Tenant envelope, step 7. Never taken from tool input. */
  orgId: string;
  orgName: string;
  userId: string;
  requestId: string;
  /** The import these rows belong to (the same value as requestId). */
  importId: string;
  /** 0-based position of this message, for logs and the status answer. */
  batch: number;
  rows: ImportRow[];
};

/** What the tool needs from the queue binding, so a test can pass a stub. */
export type ImportQueue = {
  sendBatch(messages: { body: ImportMessage }[]): Promise<void>;
};

export class ImportInputError extends Error {}
export class ImportSetupError extends Error {}

/** ---------------------------------------------------------------------------
 * Parsing: a real CSV reader, not a split on commas
 * ------------------------------------------------------------------------- */

/**
 * Read RFC 4180 CSV: quoted fields may contain commas, newlines and a doubled
 * `""` quote. Splitting on commas breaks on `"Multan, Punjab"` and on any
 * address with a comma, so this walks the text once instead.
 */
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;

    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      record.push(field);
      field = "";
    } else if (char === "\n") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  // Blank lines are not rows.
  return records.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

export type ParsedImport = {
  rows: ImportRow[];
  /** Rows split into one message each. */
  batches: ImportRow[][];
};

/**
 * Validate the header and split the rows into messages.
 *
 * Header and row-number problems throw `ImportInputError`, because without a
 * header or unique row numbers there is no way to report progress per row.
 * Problems *inside* a row (a missing customer id, a quantity of zero) are kept
 * on the row and reported as failed rows later, so one bad line does not stop
 * an import of 499 good ones.
 */
export function parseImportCsv(csv: string): ParsedImport {
  if (csv.trim().length === 0) {
    throw new ImportInputError("The CSV is empty. Send a header row and at least one order row.");
  }
  if (csv.length > MAX_IMPORT_CHARS) {
    throw new ImportInputError(
      `That CSV is ${csv.length} characters and this step accepts at most ${MAX_IMPORT_CHARS}. Split the file and import it in parts.`,
    );
  }

  const records = parseCsv(csv);
  const header = (records[0] ?? []).map((cell) => cell.trim().toLowerCase());
  const missing = IMPORT_HEADER.filter((name) => !header.includes(name));
  const unexpected = header.filter((name) => !(IMPORT_HEADER as readonly string[]).includes(name));

  if (missing.length > 0) {
    throw new ImportInputError(
      `The CSV header is missing ${missing.map((name) => `"${name}"`).join(", ")}. The header must be: ${IMPORT_HEADER.join(",")} (any order).`,
    );
  }
  if (unexpected.length > 0) {
    throw new ImportInputError(
      `The CSV header has unknown column${unexpected.length === 1 ? "" : "s"}: ${unexpected.map((name) => `"${name}"`).join(", ")}. The header must be exactly: ${IMPORT_HEADER.join(",")}.`,
    );
  }

  const body = records.slice(1);
  if (body.length === 0) {
    throw new ImportInputError("The CSV has a header but no order rows.");
  }
  if (body.length > MAX_IMPORT_ROWS) {
    throw new ImportInputError(
      `That CSV has ${body.length} rows and this step accepts at most ${MAX_IMPORT_ROWS} per import. Split the file and import it in parts.`,
    );
  }

  const at = (cells: string[], column: ImportColumn): string => {
    const position = header.indexOf(column);
    return (cells[position] ?? "").trim();
  };

  const seen = new Set<number>();
  const rows = body.map((cells, index) => {
    const rowText = at(cells, "row");
    const rowNo = Number(rowText);

    if (!/^\d+$/.test(rowText) || rowNo < 1) {
      throw new ImportInputError(
        `Row ${index + 2} of the CSV has row "${rowText}", but the "row" column must be a positive whole number. Every row needs a unique number so its result can be reported.`,
      );
    }
    if (seen.has(rowNo)) {
      throw new ImportInputError(
        `Two rows use the row number ${rowNo}. Row numbers must be unique, because a retried message uses them to avoid importing a row twice.`,
      );
    }
    seen.add(rowNo);

    const customerId = at(cells, "customer_id");
    const productId = at(cells, "product_id");
    const quantityText = at(cells, "quantity");
    const quantity = Number(quantityText);
    const dateText = at(cells, "order_date");

    const problems: string[] = [];
    if (!customerId) problems.push("customer_id is empty");
    if (!productId) problems.push("product_id is empty");
    if (!/^\d+$/.test(quantityText) || quantity < 1 || quantity > 1000) {
      problems.push(`quantity must be a whole number from 1 to 1000, got "${quantityText}"`);
    }
    if (dateText && !DATE_PATTERN.test(dateText)) {
      problems.push(`order_date must be YYYY-MM-DD, got "${dateText}"`);
    }

    return {
      row_no: rowNo,
      customer_id: customerId,
      product_id: productId,
      quantity: Number.isFinite(quantity) ? quantity : 0,
      order_date: dateText || null,
      error: problems.length > 0 ? problems.join("; ") : null,
    };
  });

  const batches: ImportRow[][] = [];
  for (let index = 0; index < rows.length; index += ROWS_PER_MESSAGE) {
    batches.push(rows.slice(index, index + ROWS_PER_MESSAGE));
  }

  return { rows, batches };
}

/** ---------------------------------------------------------------------------
 * SQL: fixed statements, company as $1, as everywhere else in this server
 * ------------------------------------------------------------------------- */

export const INSERT_IMPORT_SQL = `insert into public.imports
       (org_id, import_id, created_by, status, total_rows, batch_count, updated_at)
values ($1, $2, $3, 'queued', $4, $5, now())
returning import_id, status, total_rows, batch_count, created_at`;

export const IMPORT_BY_ID_SQL = `select import_id, created_by, status, total_rows, batch_count,
       done_rows, failed_rows, refusal_reason,
       to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as created_at,
       to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as updated_at,
       to_char(finished_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as finished_at
  from public.imports
 where org_id = $1 and import_id = $2 and created_by = $3`;

export const LATEST_IMPORT_SQL = `select import_id, created_by, status, total_rows, batch_count,
       done_rows, failed_rows, refusal_reason,
       to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as created_at,
       to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as updated_at,
       to_char(finished_at, 'YYYY-MM-DD"T"HH24:MI:SSOF') as finished_at
  from public.imports
 where org_id = $1 and created_by = $2
 order by created_at desc
 limit 1`;

/** The consumer's own read: no created_by, because the message carries the user. */
export const IMPORT_FOR_CONSUMER_SQL = `select import_id, created_by, status, total_rows, batch_count
  from public.imports
 where org_id = $1 and import_id = $2`;

export const MARK_RUNNING_SQL = `update public.imports
   set status = case when status = 'queued' then 'running' else status end,
       updated_at = now()
 where org_id = $1 and import_id = $2 and status in ('queued', 'running')`;

/**
 * Claim one row. A retried message inserts nothing (the conflict), gets no row
 * back and skips the row: that is the whole idempotency rule, in one statement.
 */
export const CLAIM_IMPORT_ROW_SQL = `insert into public.import_rows (org_id, import_id, row_no, status)
values ($1, $2, $3, 'running')
on conflict (org_id, import_id, row_no) do nothing
returning row_no`;

export const FINISH_IMPORT_ROW_SQL = `update public.import_rows
   set status = $4, order_id = $5, reason = $6, updated_at = now()
 where org_id = $1 and import_id = $2 and row_no = $3
returning row_no, status, order_id`;

export const COUNT_IMPORT_ROWS_SQL = `select count(*) filter (where status = 'done')::int as done,
       count(*) filter (where status = 'failed')::int as failed
  from public.import_rows
 where org_id = $1 and import_id = $2`;

export const UPDATE_IMPORT_COUNTS_SQL = `update public.imports
   set done_rows = $3, failed_rows = $4, updated_at = now()
 where org_id = $1 and import_id = $2`;

export const FINISH_IMPORT_SQL = `update public.imports
   set status = 'finished', done_rows = $3, failed_rows = $4,
       finished_at = now(), updated_at = now()
 where org_id = $1 and import_id = $2
returning status, done_rows, failed_rows`;

/**
 * The consumer's refusal. It records why, and leaves an already finished import
 * alone: a late message must not reopen a completed import.
 */
export const REFUSE_IMPORT_SQL = `update public.imports
   set status = 'refused', refusal_reason = $3, updated_at = now()
 where org_id = $1 and import_id = $2 and status <> 'finished'
returning status, refusal_reason`;

export const IMPORT_FAILURES_SQL = `select row_no, reason
  from public.import_rows
 where org_id = $1 and import_id = $2 and status = 'failed'
 order by row_no
 limit $3`;

export const COUNT_IMPORT_FAILURES_SQL = `select count(*)::int as failed
  from public.import_rows
 where org_id = $1 and import_id = $2 and status = 'failed'`;

/** ---------------------------------------------------------------------------
 * The consumer
 * ------------------------------------------------------------------------- */

export type ImportRunContext = {
  auth: Auth;
  db: Database;
  /**
   * Step 20: may this company import on its current plan, right now?
   *
   * Optional so the step 12 tests can run the consumer without a billing layer.
   * When it is present it is asked after the membership check and before any
   * row is written, because a company can cancel while an import is queued.
   */
  planCheck?: (orgId: string) => Promise<{ allowed: boolean; reason: string }>;
};

export type ImportOutcome =
  | { status: "handled"; done: number; failed: number; finished: boolean }
  | { status: "refused"; reason: string }
  | { status: "skipped"; reason: "missing" | "refused" | "finished" };

/**
 * Process one queue message.
 *
 * Returned means "done with this message, acknowledge it". Thrown means "try
 * again": the database was unreachable, or a statement failed for a reason the
 * row data does not explain. A bad *row* never throws; it is recorded as failed.
 */
export async function processImportMessage(
  context: ImportRunContext,
  message: ImportMessage,
): Promise<ImportOutcome> {
  const { auth, db } = context;
  const { orgId, orgName, userId, importId } = message;

  if (!orgId || !userId || !importId || !Array.isArray(message.rows)) {
    // A message this server did not build: drop it rather than retry forever.
    return { status: "skipped", reason: "missing" };
  }

  // Authority at run time (step 7): the queue may be consuming this minutes
  // after the tool call, and the user may have been removed since.
  const membership = await recheckMembership(auth, userId, orgId);
  if (!membership.mayImport) {
    const reason = membership.member
      ? `Your role in this company (${membership.role ?? "unknown"}) may not import orders, so the import was stopped. Nothing more was written.`
      : `You are no longer a member of this company, so the import was stopped. Nothing more was written.`;

    const refused = await db.forTenant(orgId, async ({ query }) => {
      const [row] = await query<Row>(REFUSE_IMPORT_SQL, [orgId, importId, reason]);
      return row;
    });

    return refused
      ? { status: "refused", reason }
      : { status: "skipped", reason: "finished" };
  }

  // Step 20: the plan is re-read at run time too. A cancellation between the
  // tool call and this delivery stops the import instead of finishing it on a
  // plan the company no longer has.
  if (context.planCheck) {
    const plan = await context.planCheck(orgId);
    if (!plan.allowed) {
      const refused = await db.forTenant(orgId, async ({ query }) => {
        const [row] = await query<Row>(REFUSE_IMPORT_SQL, [orgId, importId, plan.reason]);
        return row;
      });

      return refused
        ? { status: "refused", reason: plan.reason }
        : { status: "skipped", reason: "finished" };
    }
  }

  return db.forTenant(orgId, async ({ query }) => {
    const [record] = await query<Row>(IMPORT_FOR_CONSUMER_SQL, [orgId, importId]);
    if (!record) return { status: "skipped", reason: "missing" };
    if (record.status === "refused") return { status: "skipped", reason: "refused" };
    if (record.status === "finished") return { status: "skipped", reason: "finished" };

    await query(MARK_RUNNING_SQL, [orgId, importId]);

    for (const row of message.rows) {
      // Already handled by an earlier delivery of this message? Nothing to do.
      const claimed = await query(CLAIM_IMPORT_ROW_SQL, [orgId, importId, row.row_no]);
      if (claimed.length === 0) continue;

      // A row the producer already knows is malformed: record it, do not try it.
      if (row.error) {
        await query(FINISH_IMPORT_ROW_SQL, [orgId, importId, row.row_no, "failed", null, row.error]);
        continue;
      }

      // One savepoint per row: a bad customer id undoes this row only, so the
      // rest of the batch still commits.
      await query("savepoint import_row");
      try {
        const saved = await saveOrder(query, orgId, orgName, {
          customer_id: row.customer_id,
          order_date: row.order_date,
          items: [{ product_id: row.product_id, quantity: row.quantity }],
        });

        await query("release savepoint import_row");
        await query(FINISH_IMPORT_ROW_SQL, [
          orgId,
          importId,
          row.row_no,
          "done",
          saved.order?.order_id ?? null,
          null,
        ]);
      } catch (error) {
        // The caller's data is wrong: record the row and carry on.
        if (error instanceof OrderInputError) {
          await query("rollback to savepoint import_row");
          await query(FINISH_IMPORT_ROW_SQL, [
            orgId,
            importId,
            row.row_no,
            "failed",
            null,
            error.message,
          ]);
          continue;
        }

        // Anything else (database down, policy failure, timeout) is worth a
        // retry: throwing rolls the batch back and Queues delivers it again.
        // The claims roll back too, so the resend starts this batch clean.
        throw error;
      }
    }

    const [counts] = await query<Row>(COUNT_IMPORT_ROWS_SQL, [orgId, importId]);
    const done = Number(counts?.done ?? 0);
    const failed = Number(counts?.failed ?? 0);
    const finished = done + failed >= Number(record.total_rows ?? 0);

    if (finished) {
      await query(FINISH_IMPORT_SQL, [orgId, importId, done, failed]);
    } else {
      await query(UPDATE_IMPORT_COUNTS_SQL, [orgId, importId, done, failed]);
    }

    return { status: "handled", done, failed, finished };
  });
}

/** ---------------------------------------------------------------------------
 * Status, for `get_import_status`
 * ------------------------------------------------------------------------- */

export type ImportStatus = {
  import_id: string;
  status: string;
  total_rows: number;
  batch_count: number;
  done_rows: number;
  failed_rows: number;
  refusal_reason: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

/** A short, model-sized answer: counts plus the first few failure reasons. */
export function describeImport(status: ImportStatus, failures: Row[]): string {
  const finished = status.status === "finished";
  const refused = status.status === "refused";
  const remaining = Math.max(0, status.total_rows - status.done_rows - status.failed_rows);

  const lines = [
    `Import ${status.import_id} for ${status.total_rows} row${status.total_rows === 1 ? "" : "s"} in ${status.batch_count} message${status.batch_count === 1 ? "" : "s"}: ${status.status}.`,
    `Done: ${status.done_rows}. Failed: ${status.failed_rows}. ${finished ? "No rows left." : `${remaining} row${remaining === 1 ? "" : "s"} still to process.`}`,
  ];

  if (refused && status.refusal_reason) {
    lines.push(`Stopped: ${status.refusal_reason}`);
  }

  if (failures.length > 0) {
    lines.push(
      `Failed rows:\n${failures
        .map((row) => `  row ${row.row_no}: ${row.reason}`)
        .join("\n")}`,
    );
  }

  lines.push(
    finished || refused
      ? "The import has stopped. Nothing else will be written."
      : "The work continues in the background; ask again in a moment.",
  );

  return lines.join("\n");
}

/**
 * Step 12: reading an order CSV, for bulk_import_orders.
 *
 * The tool checks only the file's SHAPE here (header, size, row count). Each
 * row's values (a real date, a known customer and product, a sensible
 * quantity) are checked later by the queue consumer, which records every bad
 * row with a reason instead of rejecting the whole file.
 */

/** The columns an order CSV must have, in any order. One row per order line. */
export const CSV_COLUMNS = ["order_ref", "order_date", "customer_email", "product", "quantity"] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];

/** Limits. The CSV travels inside the tool call, so through the model's context: keep it small. */
export const MAX_CSV_CHARS = 100_000;
export const MAX_ROWS = 1_000;
/** create_order's limit too: an order has at most 50 different products. */
export const MAX_ROWS_PER_ORDER = 50;
/** Each field is cut to this many characters; the consumer reports anything longer as a bad row. */
const MAX_FIELD_CHARS = 300;

/** One data row, exactly as written in the file (the consumer validates it). */
export type CsvRow = { row: number } & Record<CsvColumn, string>;

/** A problem with the file as a whole: the tool reports it and imports nothing. */
export class CsvProblem extends Error {}

/**
 * Splits CSV text into records (RFC 4180: commas, "quoted" fields, "" for a
 * quote inside quotes, CRLF or LF line ends). Blank lines are skipped.
 */
function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      field = "";
      if (record.some((f) => f.trim() !== "")) records.push(record);
      record = [];
    } else {
      field += ch;
    }
  }
  if (quoted) throw new CsvProblem("The CSV has a quoted field that is never closed (a \" without its partner). Fix the quotes and try again.");
  record.push(field);
  if (record.some((f) => f.trim() !== "")) records.push(record);
  return records;
}

/**
 * Checks the file's header, size and row count and returns its rows, or throws
 * a CsvProblem that says exactly what to fix.
 */
export function readOrderCsv(text: string): CsvRow[] {
  if (text.length > MAX_CSV_CHARS) {
    throw new CsvProblem(`The CSV is ${text.length.toLocaleString("en-US")} characters; the limit is ${MAX_CSV_CHARS.toLocaleString("en-US")}. Split it into smaller files and import each one.`);
  }
  // A spreadsheet's "Save as CSV (UTF-8)" often starts the file with a byte order mark.
  const records = parseRecords(text.replace(/^﻿/, ""));
  const [header, ...data] = records;
  if (!header) throw new CsvProblem(`The CSV is empty. It needs a header line (${CSV_COLUMNS.join(",")}) and at least one row.`);

  const names = header.map((h) => h.trim().toLowerCase());
  const missing = CSV_COLUMNS.filter((c) => !names.includes(c));
  const extra = names.filter((n) => !(CSV_COLUMNS as readonly string[]).includes(n));
  const repeated = names.filter((n, i) => names.indexOf(n) !== i);
  if (missing.length || extra.length || repeated.length) {
    throw new CsvProblem(
      [
        `The CSV header must have exactly these columns, in any order: ${CSV_COLUMNS.join(",")}.`,
        missing.length ? `Missing: ${missing.join(", ")}.` : "",
        extra.length ? `Not allowed: ${extra.map((e) => JSON.stringify(e)).join(", ")}.` : "",
        repeated.length ? `Repeated: ${[...new Set(repeated)].join(", ")}.` : "",
        "Nothing was imported.",
      ].filter(Boolean).join(" "),
    );
  }
  if (data.length === 0) throw new CsvProblem("The CSV has a header but no rows. Nothing was imported.");
  if (data.length > MAX_ROWS) {
    throw new CsvProblem(`The CSV has ${data.length.toLocaleString("en-US")} rows; the limit is ${MAX_ROWS.toLocaleString("en-US")} per import. Split it into smaller files. Nothing was imported.`);
  }

  const rows = data.map((record, i) => {
    const row = { row: i + 1 } as CsvRow;
    for (const column of CSV_COLUMNS) {
      row[column] = (record[names.indexOf(column)] ?? "").trim().slice(0, MAX_FIELD_CHARS + 1);
    }
    return row;
  });

  const perOrder = new Map<string, number>();
  for (const r of rows) perOrder.set(r.order_ref, (perOrder.get(r.order_ref) ?? 0) + 1);
  const tooBig = [...perOrder].filter(([ref, n]) => ref !== "" && n > MAX_ROWS_PER_ORDER).map(([ref]) => ref);
  if (tooBig.length) {
    throw new CsvProblem(`An order can have at most ${MAX_ROWS_PER_ORDER} lines, but ${tooBig.slice(0, 5).map((r) => JSON.stringify(r)).join(", ")} ${tooBig.length === 1 ? "has" : "have"} more. Nothing was imported.`);
  }
  return rows;
}

/**
 * Groups rows into messages of at most `size` rows, never splitting one order
 * (rows with the same order_ref) across two messages, so the consumer always
 * sees an order's lines together. A row with no order_ref goes alone, to be
 * reported as failed by the consumer.
 */
export function batchRows(rows: readonly CsvRow[], size: number): CsvRow[][] {
  const orders = new Map<string, CsvRow[]>();
  for (const r of rows) {
    const key = r.order_ref === "" ? `\u0000row:${r.row}` : r.order_ref;
    const lines = orders.get(key);
    if (lines) lines.push(r);
    else orders.set(key, [r]);
  }
  const batches: CsvRow[][] = [];
  let current: CsvRow[] = [];
  for (const lines of orders.values()) {
    if (current.length + lines.length > size) {
      batches.push(current);
      current = [];
    }
    current.push(...lines);
  }
  if (current.length) batches.push(current);
  return batches;
}

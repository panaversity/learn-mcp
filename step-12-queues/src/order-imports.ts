import { z } from "zod";
import { makeTenantEnvelope, type TenantEnvelope, type ToolTenantContext } from "./tenant";

// The step number in the names keeps later steps (which copy this code) from
// consuming this step's messages: a queue has exactly one consumer.
export const IMPORT_QUEUE_NAME = "learn-mcp-step-12-order-imports";
export const IMPORT_DLQ_NAME = "learn-mcp-step-12-order-imports-dlq";

// Rows per queue message: small enough for one transaction, big enough to
// keep database round trips down.
export const IMPORT_BATCH_SIZE = 50;

// The CSV travels as text through the model's context, so it must stay small.
// (The File Uploads extension will later send files straight to storage.)
export const MAX_IMPORT_ROWS = 1_000;
export const MAX_CSV_CHARS = 200_000;

export const IMPORT_CSV_HEADER = [
  "order_date",
  "customer_email",
  "product_name",
  "quantity",
  "unit_price"
] as const;

/** A CSV problem the user can fix (header, size, column count) - never retried. */
export class ImportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportValidationError";
  }
}

export type ImportRow = {
  /** 1-based position among the data rows, after the header. */
  rowNumber: number;
  orderDate: string;
  customerEmail: string;
  productName: string;
  quantity: string;
  unitPrice: string;
};

export const importRowSchema = z.object({
  rowNumber: z.number().int().positive(),
  orderDate: z.string().min(1).max(40),
  customerEmail: z.string().min(1).max(320),
  productName: z.string().min(1).max(200),
  quantity: z.string().min(1).max(20),
  unitPrice: z.string().min(1).max(20)
});

export const tenantEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1)
});

/**
 * The message the producer sends and the consumer validates. The tenant
 * envelope comes from the verified token, never from the CSV.
 */
export const importQueueMessageSchema = z.object({
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  importId: z.string().min(1),
  batchNumber: z.number().int().positive(),
  rows: z.array(importRowSchema).min(1).max(IMPORT_BATCH_SIZE)
});

export type ImportQueueMessage = z.infer<typeof importQueueMessageSchema>;

/** Split CSV text into raw rows of cells, honouring quotes, commas and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (inQuotes) {
      if (char !== '"') {
        field += char;
      } else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        inQuotes = false;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Check a CSV's header, size and shape, and return its data rows. Value
 * errors (bad date, unknown product) are left to the consumer, which reports
 * them per row; this only rejects a file that cannot be imported at all.
 */
export function parseImportCsv(csv: string): ImportRow[] {
  if (csv.length > MAX_CSV_CHARS) {
    throw new ImportValidationError(
      `The CSV is too large (${csv.length} characters). The limit is ${MAX_CSV_CHARS}; split the file into smaller imports.`
    );
  }

  const rows = parseCsv(csv.replace(/^\uFEFF/, "")).filter((cells) =>
    cells.some((cell) => cell.trim() !== "")
  );
  if (rows.length === 0) {
    throw new ImportValidationError("The CSV is empty. Send a header line and at least one order row.");
  }

  const expected = [...IMPORT_CSV_HEADER];
  const header = rows[0]!.map((cell) => cell.trim().toLowerCase());
  if (header.length !== expected.length || header.some((cell, index) => cell !== expected[index])) {
    throw new ImportValidationError(
      `Unexpected CSV header: ${header.join(",") || "(empty)"}. Expected exactly: ${expected.join(",")}`
    );
  }

  const dataRows = rows.slice(1);
  if (dataRows.length === 0) {
    throw new ImportValidationError("The CSV has a header but no order rows.");
  }
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new ImportValidationError(
      `The CSV has ${dataRows.length} order rows; the limit is ${MAX_IMPORT_ROWS} per import. Split the file into smaller imports.`
    );
  }

  return dataRows.map((cells, index) => {
    const rowNumber = index + 1;
    if (cells.length !== expected.length) {
      throw new ImportValidationError(
        `Data row ${rowNumber} has ${cells.length} column(s); expected ${expected.length}. Fix the row and import again.`
      );
    }
    const [orderDate, customerEmail, productName, quantity, unitPrice] = cells.map((cell) => cell.trim());
    return {
      rowNumber,
      orderDate: orderDate!,
      customerEmail: customerEmail!,
      productName: productName!,
      quantity: quantity!,
      unitPrice: unitPrice!
    };
  });
}

/** Batch rows into queue messages, all sharing one request ID for tracing. */
export function buildImportMessages(
  tenant: Pick<ToolTenantContext, "orgId" | "userId">,
  importId: string,
  rows: ImportRow[]
): ImportQueueMessage[] {
  const envelope: TenantEnvelope = makeTenantEnvelope(tenant, crypto.randomUUID());
  const messages: ImportQueueMessage[] = [];
  for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
    messages.push({
      v: 1,
      tenant: envelope,
      importId,
      batchNumber: messages.length + 1,
      rows: rows.slice(start, start + IMPORT_BATCH_SIZE)
    });
  }
  return messages;
}

import { ORDER_IMPORT_BATCH_SIZE, type OrderImportRow } from "./order-import-message.js";

export { ORDER_IMPORT_BATCH_SIZE } from "./order-import-message.js";

export const ORDER_IMPORT_CSV_HEADER = ["customer_id", "product_id", "quantity"] as const;
export const MAX_CSV_BYTES = 1_000_000;
export const MAX_CSV_ROWS = 10_000;
export const MAX_CSV_FIELD_CHARS = 2_000;
export const MAX_CUSTOMER_ID_CHARS = 200;
export const MAX_PRODUCT_ID_CHARS = 200;
export const MAX_ORDER_QUANTITY = 1_000;

export interface CsvInvalidRow {
  rowNumber: number;
  reason: string;
}

export interface ParsedOrderImport {
  validRows: OrderImportRow[];
  invalidRows: CsvInvalidRow[];
  totalRows: number;
}

export class CsvSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvSyntaxError";
  }
}

/** Parse RFC4180-style CSV in memory. Quoted commas, CRLF/LF/CR, and escaped `""` are supported. */
export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterClosingQuote = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === ",") {
        row.push(field);
        field = "";
        afterClosingQuote = false;
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && input[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
        afterClosingQuote = false;
      } else {
        throw new CsvSyntaxError("Invalid character after a closing quoted CSV field.");
      }
      continue;
    }

    if (ch === '"') {
      if (field.length !== 0) throw new CsvSyntaxError("A quote may only start a quoted CSV field.");
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (inQuotes) throw new CsvSyntaxError("Unterminated quoted CSV field.");
  if (afterClosingQuote) {
    row.push(field);
    rows.push(row);
  } else if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

export function parseOrderImportCsv(csv: string): ParsedOrderImport {
  if (typeof csv !== "string" || csv.trim().length === 0) throw new CsvSyntaxError("CSV input is empty.");
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) throw new CsvSyntaxError(`CSV exceeds ${MAX_CSV_BYTES} bytes.`);

  const rows = parseCsv(csv);
  if (rows.length === 0) throw new CsvSyntaxError("CSV header is missing.");

  const header = rows[0].map((value) => value.trim().toLowerCase());
  if (
    header.length !== ORDER_IMPORT_CSV_HEADER.length ||
    header[0] !== ORDER_IMPORT_CSV_HEADER[0] ||
    header[1] !== ORDER_IMPORT_CSV_HEADER[1] ||
    header[2] !== ORDER_IMPORT_CSV_HEADER[2]
  ) {
    throw new CsvSyntaxError(`CSV header must be exactly: ${ORDER_IMPORT_CSV_HEADER.join(",")}.`);
  }

  const validRows: OrderImportRow[] = [];
  const invalidRows: CsvInvalidRow[] = [];
  let totalRows = 0;
  let rowNumber = 0;

  for (const fields of rows.slice(1)) {
    if (fields.length === 1 && fields[0].trim().length === 0) continue;
    rowNumber++;
    totalRows++;

    if (rowNumber > MAX_CSV_ROWS) throw new CsvSyntaxError(`CSV exceeds ${MAX_CSV_ROWS} data rows.`);

    if (fields.length !== ORDER_IMPORT_CSV_HEADER.length) {
      invalidRows.push({ rowNumber, reason: `Expected ${ORDER_IMPORT_CSV_HEADER.length} CSV fields; got ${fields.length}.` });
      continue;
    }

    const customerId = fields[0].trim();
    const productId = fields[1].trim();
    const quantityText = fields[2].trim();

    if (customerId.length === 0 || customerId.length > MAX_CUSTOMER_ID_CHARS) {
      invalidRows.push({ rowNumber, reason: `customer_id must be 1-${MAX_CUSTOMER_ID_CHARS} characters.` });
      continue;
    }
    if (productId.length === 0 || productId.length > MAX_PRODUCT_ID_CHARS) {
      invalidRows.push({ rowNumber, reason: `product_id must be 1-${MAX_PRODUCT_ID_CHARS} characters.` });
      continue;
    }
    if (fields[0].length > MAX_CSV_FIELD_CHARS || fields[1].length > MAX_CSV_FIELD_CHARS || fields[2].length > MAX_CSV_FIELD_CHARS) {
      invalidRows.push({ rowNumber, reason: `CSV fields exceed ${MAX_CSV_FIELD_CHARS} characters.` });
      continue;
    }
    if (!/^[1-9][0-9]{0,3}$/.test(quantityText) || Number(quantityText) > MAX_ORDER_QUANTITY) {
      invalidRows.push({ rowNumber, reason: `quantity must be an integer from 1 to ${MAX_ORDER_QUANTITY}.` });
      continue;
    }

    validRows.push({ rowNumber, customerId, productId, quantity: Number(quantityText) });
  }

  return { validRows, invalidRows, totalRows };
}

export function splitOrderImportBatches(rows: readonly OrderImportRow[]): OrderImportRow[][] {
  const batches: OrderImportRow[][] = [];
  for (let i = 0; i < rows.length; i += ORDER_IMPORT_BATCH_SIZE) {
    batches.push(rows.slice(i, i + ORDER_IMPORT_BATCH_SIZE));
  }
  return batches;
}

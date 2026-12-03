import { describe, expect, it } from "vitest";
import { IMPORT_BATCH_SIZE, ImportValidationError, MAX_IMPORT_ROWS, parseImportCsv } from "../src/imports";

const HEADER = "orderDate,customerName,productName,quantity";

describe("parseImportCsv", () => {
  it("parses a well-formed CSV into numbered rows", () => {
    const csv = `${HEADER}\n2026-01-01,Acme Corp,Widget,2\n2026-01-02,Beta Inc,Gadget,5`;
    const rows = parseImportCsv(csv);
    expect(rows).toEqual([
      { rowNumber: 1, orderDate: "2026-01-01", customerName: "Acme Corp", productName: "Widget", quantity: 2 },
      { rowNumber: 2, orderDate: "2026-01-02", customerName: "Beta Inc", productName: "Gadget", quantity: 5 },
    ]);
  });

  it("rejects a wrong header", () => {
    expect(() => parseImportCsv("date,customer,product,qty\n2026-01-01,A,B,1")).toThrow(ImportValidationError);
  });

  it("rejects a CSV with no data rows", () => {
    expect(() => parseImportCsv(HEADER)).toThrow(ImportValidationError);
  });

  it("rejects a row with the wrong number of fields", () => {
    expect(() => parseImportCsv(`${HEADER}\n2026-01-01,Acme Corp,Widget`)).toThrow(ImportValidationError);
  });

  it("rejects a non-positive or non-integer quantity", () => {
    expect(() => parseImportCsv(`${HEADER}\n2026-01-01,Acme Corp,Widget,0`)).toThrow(ImportValidationError);
    expect(() => parseImportCsv(`${HEADER}\n2026-01-01,Acme Corp,Widget,1.5`)).toThrow(ImportValidationError);
    expect(() => parseImportCsv(`${HEADER}\n2026-01-01,Acme Corp,Widget,abc`)).toThrow(ImportValidationError);
  });

  it("rejects a row missing a required field", () => {
    expect(() => parseImportCsv(`${HEADER}\n,Acme Corp,Widget,1`)).toThrow(ImportValidationError);
  });

  it("rejects more rows than the limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `2026-01-01,Customer ${i},Product,1`);
    expect(() => parseImportCsv(`${HEADER}\n${rows.join("\n")}`)).toThrow(ImportValidationError);
  });

  it("accepts exactly the row limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `2026-01-01,Customer ${i},Product,1`);
    expect(parseImportCsv(`${HEADER}\n${rows.join("\n")}`)).toHaveLength(MAX_IMPORT_ROWS);
  });
});

describe("IMPORT_BATCH_SIZE", () => {
  it("splits the maximum row count into a sane number of queue messages", () => {
    const batches = Math.ceil(MAX_IMPORT_ROWS / IMPORT_BATCH_SIZE);
    // Cloudflare Queues' sendBatch accepts up to 100 messages per call -
    // the whole point of batching rows before sending, rather than one
    // message per row, is to stay well under that in a single call.
    expect(batches).toBeLessThanOrEqual(100);
  });
});

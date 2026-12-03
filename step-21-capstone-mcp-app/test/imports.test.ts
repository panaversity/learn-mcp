import { describe, expect, it } from "vitest";
import { IMPORT_BATCH_SIZE, ImportValidationError, MAX_IMPORT_ROWS, parseImportCsv } from "../src/imports";

const HEADER = "sku,quantityCounted";

describe("parseImportCsv", () => {
  it("parses a well-formed CSV into numbered rows", () => {
    const csv = `${HEADER}\nSKU-001,42\nSKU-002,0`;
    const rows = parseImportCsv(csv);
    expect(rows).toEqual([
      { rowNumber: 1, sku: "SKU-001", quantityCounted: 42 },
      { rowNumber: 2, sku: "SKU-002", quantityCounted: 0 },
    ]);
  });

  it("rejects a wrong header", () => {
    expect(() => parseImportCsv("item,count\nSKU-001,1")).toThrow(ImportValidationError);
  });

  it("rejects a CSV with no data rows", () => {
    expect(() => parseImportCsv(HEADER)).toThrow(ImportValidationError);
  });

  it("rejects a row with the wrong number of fields", () => {
    expect(() => parseImportCsv(`${HEADER}\nSKU-001`)).toThrow(ImportValidationError);
  });

  it("rejects a negative or non-integer quantityCounted", () => {
    expect(() => parseImportCsv(`${HEADER}\nSKU-001,-1`)).toThrow(ImportValidationError);
    expect(() => parseImportCsv(`${HEADER}\nSKU-001,1.5`)).toThrow(ImportValidationError);
    expect(() => parseImportCsv(`${HEADER}\nSKU-001,abc`)).toThrow(ImportValidationError);
  });

  it("rejects a row missing a SKU", () => {
    expect(() => parseImportCsv(`${HEADER}\n,1`)).toThrow(ImportValidationError);
  });

  it("rejects more rows than the limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `SKU-${i},1`);
    expect(() => parseImportCsv(`${HEADER}\n${rows.join("\n")}`)).toThrow(ImportValidationError);
  });

  it("accepts exactly the row limit", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `SKU-${i},1`);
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

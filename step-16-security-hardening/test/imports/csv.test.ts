import { describe, expect, it } from "vitest";
import { batchRows, CsvProblem, MAX_CSV_CHARS, readOrderCsv } from "../../src/imports/csv";

// Step 12: the CSV checks bulk_import_orders makes before anything is queued.

const HEADER = "order_ref,order_date,customer_email,product,quantity";

describe("readOrderCsv", () => {
  it("reads rows in any column order, with quotes, CRLF, a byte order mark and blank lines", () => {
    const text = '﻿quantity,product,order_ref,customer_email,order_date\r\n2,"Scanner, ""Pro""",A-1,a@example.com,2026-11-01\r\n\r\n3,Cable,A-1,a@example.com,2026-11-01\r\n';
    expect(readOrderCsv(text)).toEqual([
      { row: 1, order_ref: "A-1", order_date: "2026-11-01", customer_email: "a@example.com", product: 'Scanner, "Pro"', quantity: "2" },
      { row: 2, order_ref: "A-1", order_date: "2026-11-01", customer_email: "a@example.com", product: "Cable", quantity: "3" },
    ]);
  });

  it("names the missing, extra and repeated columns", () => {
    expect(() => readOrderCsv("order_ref,order_date,customer,product,quantity,price\nA,2026-11-01,x,y,1,2")).toThrow(
      /Missing: customer_email\. Not allowed: "customer", "price"\./,
    );
    expect(() => readOrderCsv(`${HEADER},quantity\nA,2026-11-01,x,y,1,1`)).toThrow(/Repeated: quantity/);
  });

  it("refuses an empty file, a header with no rows, an unclosed quote and files over the limits", () => {
    expect(() => readOrderCsv("\n\n")).toThrow(CsvProblem);
    expect(() => readOrderCsv(HEADER)).toThrow(/no rows/);
    expect(() => readOrderCsv(`${HEADER}\nA,2026-11-01,"x,y,1`)).toThrow(/never closed/);
    expect(() => readOrderCsv("x".repeat(MAX_CSV_CHARS + 1))).toThrow(/limit is 100,000/);
    const tooMany = [HEADER, ...Array.from({ length: 1001 }, (_, i) => `R${i},2026-11-01,a@example.com,P,1`)].join("\n");
    expect(() => readOrderCsv(tooMany)).toThrow(/1,001 rows; the limit is 1,000/);
    const bigOrder = [HEADER, ...Array.from({ length: 51 }, (_, i) => `BIG,2026-11-01,a@example.com,P${i},1`)].join("\n");
    expect(() => readOrderCsv(bigOrder)).toThrow(/at most 50 lines, but "BIG" has more/);
  });
});

describe("batchRows", () => {
  it("never splits an order across two messages, and keeps every row once", () => {
    // 30 orders of 3 lines: 16 fit in a 50-row message (48 rows), never 16 and a part.
    const text = [HEADER, ...Array.from({ length: 90 }, (_, i) => `O${Math.floor(i / 3)},2026-11-01,a@example.com,P${i % 3},1`)].join("\n");
    const rows = readOrderCsv(text);
    const batches = batchRows(rows, 50);
    expect(batches.map((b) => b.length)).toEqual([48, 42]);
    for (const batch of batches) expect(batch.length % 3).toBe(0);
    expect(batches.flat().map((r) => r.row)).toEqual(rows.map((r) => r.row));
  });

  it("sends a row with no order_ref on its own, for the consumer to report", () => {
    const rows = readOrderCsv(`${HEADER}\n,2026-11-01,a@example.com,P,1\n,2026-11-01,a@example.com,P,1`);
    expect(batchRows(rows, 1).map((b) => b.map((r) => r.row))).toEqual([[1], [2]]);
  });
});

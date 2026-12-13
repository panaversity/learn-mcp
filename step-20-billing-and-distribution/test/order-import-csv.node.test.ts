import { describe, expect, it } from "vitest";
import { ORDER_IMPORT_BATCH_SIZE, ORDER_IMPORT_CSV_HEADER, CsvSyntaxError, parseCsv, parseOrderImportCsv, splitOrderImportBatches } from "../src/orders/csv.js";

function row(customerId = "customer-1", productId = "product-1", quantity = "1"): string {
  return `${customerId},${productId},${quantity}`;
}

describe("Step 15 order-import CSV", () => {
  it("requires the exact safe header", () => {
    expect(() => parseOrderImportCsv(`org_id,customer_id,product_id,quantity\norg-1,customer-1,product-1,1`)).toThrow(CsvSyntaxError);
    expect(() => parseOrderImportCsv(`customer_id,product_id\ncustomer-1,product-1`)).toThrow(CsvSyntaxError);
    expect(() => parseOrderImportCsv(`customer_id,product_id,quantity,extra\ncustomer-1,product-1,1,x`)).toThrow(CsvSyntaxError);
  });

  it("rejects empty CSV and oversized CSV", () => {
    expect(() => parseOrderImportCsv("")).toThrow(CsvSyntaxError);
    expect(() => parseOrderImportCsv(`${ORDER_IMPORT_CSV_HEADER.join(",")}\n${"x".repeat(1_000_001)}`)).toThrow(CsvSyntaxError);
  });

  it("validates invalid rows without accepting tenant identity from CSV", () => {
    const parsed = parseOrderImportCsv([
      ORDER_IMPORT_CSV_HEADER.join(","),
      row(),
      "customer-1,product-1,0",
      "customer-1,product-1,-1",
      "customer-1,product-1,1.5",
      "customer-1,product-1,1001",
      "customer-1,product-1,abc",
      "customer-1,product-1",
      "customer-1,product-1,1,extra",
      ",product-1,1",
      "customer-1,,1",
      "customer-1,,1",
    ].join("\n"));

    // 11 data rows after the header: 1 valid + 10 invalid (the two empty-product rows are separate rows).
    expect(parsed.totalRows).toBe(11);
    expect(parsed.validRows.map((row) => row.rowNumber)).toEqual([1]);
    expect(parsed.invalidRows).toHaveLength(10);
  });

  it("parses quoted fields, commas, newlines, CRLF, and escaped quotes", () => {
    const parsed = parseOrderImportCsv([
      "customer_id,product_id,quantity",
      '"customer, one","prod""uct ""x""",2',
      '"customer\ntwo","product-two",3',
      '"customer\r\nthree","product-three",4',
    ].join("\n"));

    expect(parsed.validRows).toEqual([
      { rowNumber: 1, customerId: "customer, one", productId: 'prod"uct "x"', quantity: 2 },
      { rowNumber: 2, customerId: "customer\ntwo", productId: "product-two", quantity: 3 },
      { rowNumber: 3, customerId: "customer\r\nthree", productId: "product-three", quantity: 4 },
    ]);
  });

  it("supports raw escaped quotes", () => {
    expect(parseCsv('"a""b",c\n"x""y",z')).toEqual([["a\"b", "c"], ["x\"y", "z"]]);
  });

  it("rejects malformed quoted CSV", () => {
    expect(() => parseCsv('"unterminated,x')).toThrow(CsvSyntaxError);
    expect(() => parseCsv('"a"x,b')).toThrow(CsvSyntaxError);
  });

  it("splits valid rows into maximum 50-row batches", () => {
    const rows = Array.from({ length: ORDER_IMPORT_BATCH_SIZE + 1 }, (_, i) => ({
      rowNumber: i + 1,
      customerId: "customer-1",
      productId: `product-${i + 1}`,
      quantity: 1,
    }));

    const batches = splitOrderImportBatches(rows);
    expect(ORDER_IMPORT_BATCH_SIZE).toBe(50);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(50);
    expect(batches[1]).toHaveLength(1);
  });

  it("splits 50-row CSV into one full batch and 51 rows into two", () => {
    const header = ORDER_IMPORT_CSV_HEADER.join(",");
    const fifty = `${header}\n${Array.from({ length: 50 }, (_, i) => row("customer-1", `product-${i}`, "1")).join("\n")}`;
    const fiftyOne = `${fifty}\n${row("customer-1", "product-50", "1")}`;

    expect(splitOrderImportBatches(parseOrderImportCsv(fifty).validRows)).toHaveLength(1);
    const two = splitOrderImportBatches(parseOrderImportCsv(fiftyOne).validRows);
    expect(two).toHaveLength(2);
    expect(two[0]).toHaveLength(50);
    expect(two[1]).toHaveLength(1);
  });
});

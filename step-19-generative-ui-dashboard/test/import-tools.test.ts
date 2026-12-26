import { describe, expect, it } from "vitest";
import {
  IMPORT_BATCH_SIZE,
  MAX_IMPORT_ROWS,
  ImportValidationError,
  buildImportMessages,
  importQueueMessageSchema,
  parseCsv,
  parseImportCsv
} from "../src/order-imports";

const HEADER = "order_date,customer_email,product_name,quantity,unit_price";

describe("CSV parsing", () => {
  it("handles quoted fields, escaped quotes and CRLF line endings", () => {
    const rows = parseCsv('a,"b,still b","say ""hi""",\r\nc,d,e,f\r\n');
    expect(rows).toEqual([
      ["a", "b,still b", 'say "hi"', ""],
      ["c", "d", "e", "f"]
    ]);
  });

  it("accepts a BOM, trims cells and numbers the data rows", () => {
    const rows = parseImportCsv(`\uFEFF${HEADER}\r\n 2025-01-02 , a@b.co , Widget , 2 , 9.99 \r\n`);
    expect(rows).toEqual([
      {
        rowNumber: 1,
        orderDate: "2025-01-02",
        customerEmail: "a@b.co",
        productName: "Widget",
        quantity: "2",
        unitPrice: "9.99"
      }
    ]);
  });

  it("rejects a CSV with the wrong header", () => {
    expect(() => parseImportCsv("company,order_date\nAcme,2025-01-01")).toThrow(ImportValidationError);
    expect(() => parseImportCsv("company,order_date\nAcme,2025-01-01")).toThrow(/Expected exactly/);
  });

  it("rejects rows with the wrong column count", () => {
    expect(() => parseImportCsv(`${HEADER}\n2025-01-02,a@b.co,Widget`)).toThrow(/Data row 1 has 3 column/);
  });

  it("rejects more than the row limit", () => {
    const rows = Array.from(
      { length: MAX_IMPORT_ROWS + 1 },
      (_, index) => `2025-01-${String((index % 28) + 1).padStart(2, "0")},a@b.co,Widget,1,1.00`
    );
    expect(() => parseImportCsv([HEADER, ...rows].join("\n"))).toThrow(
      new RegExp(`the limit is ${MAX_IMPORT_ROWS}`)
    );
  });
});

describe("import messages", () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    rowNumber: index + 1,
    orderDate: "2025-01-01",
    customerEmail: "a@b.co",
    productName: "Widget",
    quantity: "1",
    unitPrice: "1.00"
  }));

  it("splits rows into batches that carry the tenant envelope", () => {
    const messages = buildImportMessages({ orgId: "org-1", userId: "user-1" }, "imp-1", rows);
    expect(messages).toHaveLength(3);
    expect(messages.map((message) => message.rows.length)).toEqual([
      IMPORT_BATCH_SIZE,
      IMPORT_BATCH_SIZE,
      1
    ]);
    expect(messages.map((message) => message.batchNumber)).toEqual([1, 2, 3]);
    expect(new Set(messages.map((message) => message.tenant.requestId)).size).toBe(1);
    for (const message of messages) {
      expect(message.tenant.orgId).toBe("org-1");
      expect(message.tenant.userId).toBe("user-1");
      expect(importQueueMessageSchema.safeParse(message).success).toBe(true);
    }
  });
});

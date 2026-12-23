import { describe, expect, it } from "vitest";
import { createOrderImportMessage, makeIdempotencyKey, parseOrderImportMessage, ORDER_IMPORT_BATCH_SIZE, ORDER_IMPORT_MESSAGE_KIND, ORDER_IMPORT_MESSAGE_VERSION } from "../src/orders/order-import-message.js";

const row = { rowNumber: 1, customerId: "customer-1", productId: "product-1", quantity: 1 };

function message() {
  return createOrderImportMessage({
    orgId: "org-1",
    userId: "user-1",
    requestId: "request-1",
    importId: "import-1",
    batchNumber: 1,
    rows: [row],
  });
}

describe("Step 15 queue message contract", () => {
  it("creates a bounded versioned message with tenant identity", () => {
    const value = message();
    expect(value.kind).toBe(ORDER_IMPORT_MESSAGE_KIND);
    expect(value.version).toBe(ORDER_IMPORT_MESSAGE_VERSION);
    expect(value.orgId).toBe("org-1");
    expect(value.userId).toBe("user-1");
    expect(value.requestId).toBe("request-1");
    expect(value.importId).toBe("import-1");
    expect(value.batchNumber).toBe(1);
    expect(value.rows).toEqual([row]);
    expect(ORDER_IMPORT_BATCH_SIZE).toBe(50);
    expect(JSON.stringify(value).length).toBeLessThan(1_000_000);
  });

  it("rejects invalid schema and extra untrusted fields", () => {
    const value = message();
    expect(parseOrderImportMessage(value)).toEqual(value);
    expect(parseOrderImportMessage({ ...value, version: 2 })).toBeNull();
    expect(parseOrderImportMessage({ ...value, kind: "other" })).toBeNull();
    expect(parseOrderImportMessage({ ...value, orgId: "" })).toBeNull();
    expect(parseOrderImportMessage({ ...value, rows: [] })).toBeNull();
    expect(parseOrderImportMessage({ ...value, rows: Array.from({ length: 51 }, () => row) })).toBeNull();
    expect(parseOrderImportMessage({ ...value, role: "admin" })).toBeNull();
    expect(parseOrderImportMessage({ ...value, secret: "not-allowed" })).toBeNull();
    expect(parseOrderImportMessage({ ...value, rows: [{ ...row, orgId: "other-org" }] })).toBeNull();
    expect(parseOrderImportMessage(null)).toBeNull();
  });

  it("uses orgId + importId + rowNumber as stable idempotency key", () => {
    expect(makeIdempotencyKey("org-1", "import-1", 1)).toBe(JSON.stringify(["org-1", "import-1", 1]));
    expect(makeIdempotencyKey("org-1", "import-1", 1)).toBe(makeIdempotencyKey("org-1", "import-1", 1));
    expect(makeIdempotencyKey("org-1", "import-1", 1)).not.toBe(makeIdempotencyKey("org-2", "import-1", 1));
    expect(makeIdempotencyKey("org-1", "import-1", 1)).not.toBe(makeIdempotencyKey("org-1", "import-1", 2));
  });
});

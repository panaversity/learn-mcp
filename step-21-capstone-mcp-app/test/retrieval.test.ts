import { describe, expect, it } from "vitest";
import { MAX_SUPPLIER_TERM_DOCUMENT_LINES, SupplierTermDocumentTooLargeError, replaceSupplierTermDocument, splitIntoPassages } from "../src/retrieval";

describe("splitIntoPassages", () => {
  it("drops blank lines and trims whitespace", () => {
    expect(splitIntoPassages("  one  \n\ntwo\n  \nthree")).toEqual(["one", "two", "three"]);
  });
});

describe("replaceSupplierTermDocument", () => {
  it("refuses a document over the line limit without ever touching the database", async () => {
    const tooManyLines = Array.from({ length: MAX_SUPPLIER_TERM_DOCUMENT_LINES + 1 }, (_, i) => `rule ${i}`);
    const client = { query: () => Promise.reject(new Error("should never be called")) } as never;
    await expect(
      replaceSupplierTermDocument(client, "some-org", "Too Big", tooManyLines, async () => []),
    ).rejects.toBeInstanceOf(SupplierTermDocumentTooLargeError);
  });

  it("refuses an empty document", async () => {
    const client = { query: () => Promise.reject(new Error("should never be called")) } as never;
    await expect(replaceSupplierTermDocument(client, "some-org", "Empty", [], async () => [])).rejects.toThrow(
      /at least one line/,
    );
  });
});

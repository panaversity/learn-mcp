import { describe, expect, it } from "vitest";
import { ABSTAIN_BELOW, abstain, formatCitation } from "../src/search";

describe("search helpers", () => {
  it("formats citations with source and id", () => {
    expect(formatCitation("supplier_terms", "sup-1", "Acme Parts")).toBe("Supplier terms: Acme Parts (sup-1)");
    expect(formatCitation("product_description", "prod-1", "USB-C Cable")).toBe("Product description: USB-C Cable (prod-1)");
  });

  it("abstains with a reason", () => {
    expect(abstain("unknown", "No match").abstained).toBe(true);
    expect(abstain("unknown", "No match").hits).toEqual([]);
  });

  it("uses a conservative abstain threshold", () => {
    expect(ABSTAIN_BELOW).toBeGreaterThanOrEqual(0.4);
  });
});

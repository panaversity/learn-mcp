import { describe, expect, it } from "vitest";
import questions from "../evals/retrieval-questions.json";

type Q = { id: string; company: string; query: string; expected: { shouldAbstain: boolean; source?: string; citationContains?: string } };

describe("retrieval question set", () => {
  const qs = questions as Q[];

  it("has cite and abstain cases for both sample companies", () => {
    expect(qs.length).toBeGreaterThanOrEqual(5);
    expect(qs.some((q) => q.expected.shouldAbstain === false && q.expected.source === "supplier_terms")).toBe(true);
    expect(qs.some((q) => q.expected.shouldAbstain === false && q.expected.source === "product_description")).toBe(true);
    expect(qs.some((q) => q.expected.shouldAbstain === true)).toBe(true);
    expect(new Set(qs.map((q) => q.company))).toEqual(new Set(["stockroom-demo-a", "stockroom-demo-b"]));
  });

  it("requires citations for answerable questions", () => {
    for (const q of qs) {
      expect(q.query.trim().length).toBeGreaterThan(0);
      if (!q.expected.shouldAbstain) {
        expect(q.expected.citationContains).toBeTruthy();
        expect(["supplier_terms", "product_description"]).toContain(q.expected.source);
      }
    }
  });
});

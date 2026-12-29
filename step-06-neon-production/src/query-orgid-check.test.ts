// Query-level org_id guard (book lesson 19.10).
//
// Row-level security hides other companies' rows even when a tool query forgets
// its org_id filter, so that bug is invisible to the data matrix. This test
// asserts every business SQL query references org_id, catching a query with no
// company filter before it reaches production. Runs without a database.
import { describe, it, expect } from "vitest";
import { QUESTION_SQL, COMPARE_SQL, BUSINESS_QUESTIONS } from "./sql";

// Collect every business SQL string: all named questions plus the flat queries
// used by compare_designs (the normalized ones already come from QUESTION_SQL).
const allQueries: string[] = [];
for (const name of BUSINESS_QUESTIONS) {
  allQueries.push(QUESTION_SQL[name]);
}
for (const pair of Object.values(COMPARE_SQL)) {
  allQueries.push(pair.flat);
  allQueries.push(pair.normalized);
}

describe("every business query filters on org_id", () => {
  it("each SQL block references org_id", () => {
    expect(allQueries.length).toBeGreaterThan(0);
    for (const block of allQueries) {
      expect(block).toContain("org_id");
    }
  });
});

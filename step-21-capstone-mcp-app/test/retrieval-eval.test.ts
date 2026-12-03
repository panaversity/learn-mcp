import { describe, expect, it } from "vitest";
import { deterministicEmbed } from "../src/deterministic-embed";
import { SIMILARITY_THRESHOLD, cosineSimilarity, splitIntoPassages } from "../src/retrieval";
import evalSet from "../evals/retrieval.json";
// `?raw` inlines the file's text at build time (the same Vite feature
// test/auth.test.ts already uses for a .sql fixture) - this test runs
// inside the Workers sandbox, which has no real filesystem to read
// these from at runtime the way a plain Node script (db/embed.ts) can.
import demoCompanyPolicy from "../db/policies/demo-company.txt?raw";
import demoCompanyBPolicy from "../db/policies/demo-company-b.txt?raw";

// A pure-JS run of evals/retrieval.json, with no database at all: every
// passage and every question embedded the same deterministic way,
// scored with the exact cosine similarity pgvector itself computes.
// This is NOT a measure of real retrieval quality - the deterministic
// embedder is a hash, not a model, so these exact numbers are
// meaningless in the abstract. What they ARE is a fixed, reproducible
// baseline: this test is a regression guard on the server's own
// ranking and threshold logic (did someone change the SQL order, the
// threshold comparison, or the question set itself), not a claim about
// how well it finds policy answers. See `npm run eval:retrieval` (and
// NOTES.md) for the real number, measured against the real model.
const POLICIES: Record<string, string> = {
  "demo-company": demoCompanyPolicy,
  "demo-company-b": demoCompanyBPolicy,
};

interface PolicyPassage {
  line: number;
  embedding: number[];
}

function passagesFor(orgId: string): PolicyPassage[] {
  return splitIntoPassages(POLICIES[orgId]!).map((content, i) => ({
    line: i + 1,
    embedding: deterministicEmbed(content),
  }));
}

function topThree(question: string, orgId: string): Array<{ line: number; similarity: number }> {
  const questionEmbedding = deterministicEmbed(question);
  return passagesFor(orgId)
    .map((p) => ({ line: p.line, similarity: cosineSimilarity(questionEmbedding, p.embedding) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3);
}

describe("evals/retrieval.json, against the deterministic embedder (a plumbing regression guard, not a quality score)", () => {
  it("found-in-top-3 and abstention rates match the recorded baseline", () => {
    let foundCorrect = 0;
    let foundTotal = 0;
    let abstainCorrect = 0;
    let abstainTotal = 0;

    for (const item of evalSet as Array<{
      orgId: string;
      question: string;
      expected: { document: string; line: number } | "abstain";
    }>) {
      const top3 = topThree(item.question, item.orgId);
      const expected = item.expected;
      if (expected === "abstain") {
        abstainTotal++;
        if (top3.every((p) => p.similarity < SIMILARITY_THRESHOLD)) abstainCorrect++;
      } else {
        foundTotal++;
        if (top3.some((p) => p.line === expected.line)) foundCorrect++;
      }
    }

    // Recorded once by actually running this exact logic (see this
    // file's own top comment) - not guessed. A drop here means the
    // ranking or threshold logic changed, not that retrieval got worse
    // at answering real questions.
    expect(foundCorrect).toBe(2);
    expect(foundTotal).toBe(11);
    expect(abstainCorrect).toBe(2);
    expect(abstainTotal).toBe(2);
  });
});

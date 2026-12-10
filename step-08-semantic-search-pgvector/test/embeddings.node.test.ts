import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMBEDDING_DIMS,
  EMBEDDING_MODEL,
  embed,
  isTestEmbedder,
  splitPassages,
  testEmbed,
  toVectorLiteral,
  type AiLike,
} from "../src/sales/embed.js";

describe("Step 08 embedding helpers", () => {
  it("creates a deterministic, finite, normalized 1,024-dimensional test vector", () => {
    const first = testEmbed("Can I return an opened item?");
    const second = testEmbed("Can I return an opened item?");

    expect(first).toEqual(second);
    expect(first).toHaveLength(EMBEDDING_DIMS);
    expect(first.every(Number.isFinite)).toBe(true);
    expect(Math.sqrt(first.reduce((sum, n) => sum + n * n, 0))).toBeCloseTo(1, 10);
  });

  it("uses the offline embedder only when opted in, and fails loudly without an AI binding", async () => {
    await expect(embed(undefined, "discount rules", { test: true })).resolves.toEqual(testEmbed("discount rules"));
    await expect(embed(undefined, "discount rules")).rejects.toThrow("AI binding is not configured");
    expect(isTestEmbedder({ EMBEDDER: "test" })).toBe(true);
    expect(isTestEmbedder({ EMBEDDER: "production" })).toBe(false);
  });

  it("calls bge-m3 with a one-item batch and validates the result", async () => {
    const vector = new Array<number>(EMBEDDING_DIMS).fill(0.25);
    const run = vi.fn(async () => ({ data: [vector] }));
    const ai: AiLike = { run };

    await expect(embed(ai, "returns policy")).resolves.toBe(vector);
    expect(run).toHaveBeenCalledWith(EMBEDDING_MODEL, { text: ["returns policy"] });
  });

  it("rejects malformed model vectors instead of storing bad dimensions or values", async () => {
    const wrongSize: AiLike = { run: async () => ({ data: [[1, 2, 3]] }) };
    const nonFinite: AiLike = { run: async () => ({ data: [[...new Array<number>(EMBEDDING_DIMS - 1).fill(0), Number.NaN]] }) };
    const missing: AiLike = { run: async () => ({ data: [] }) };

    await expect(embed(wrongSize, "query")).rejects.toThrow(`embedding must have ${EMBEDDING_DIMS} finite numbers`);
    await expect(embed(nonFinite, "query")).rejects.toThrow(`embedding must have ${EMBEDDING_DIMS} finite numbers`);
    await expect(embed(missing, "query")).rejects.toThrow(`embedding must have ${EMBEDDING_DIMS} finite numbers`);
  });

  it("splits numbered rules into stable, one-based citations", () => {
    expect(splitPassages("1. No returns on opened goods.\n\nRule 2: Returns within 30 days."))
      .toEqual([
        { line: 1, content: "No returns on opened goods." },
        { line: 2, content: "Returns within 30 days." },
      ]);
    expect(splitPassages("\n  Credit due in 30 days. \n"))
      .toEqual([{ line: 1, content: "Credit due in 30 days." }]);
    expect(splitPassages("\n  ")).toEqual([]);
  });

  it("serializes vector values for a parameterized pgvector cast", () => {
    expect(toVectorLiteral([0.1, -0.25, 1])).toBe("[0.1,-0.25,1]");
  });

  it("keeps the deterministic retrieval question set at its expected top-three and abstention baseline", () => {
    const root = process.cwd();
    const config = JSON.parse(readFileSync(join(root, "evals", "retrieval.json"), "utf8")) as {
      threshold: number;
      top_k: number;
      questions: Array<{ org: string; question: string; expected: { document: string; line: number } | null; abstain: boolean }>;
    };
    let found = 0;
    let abstained = 0;
    const answered = config.questions.filter((q) => !q.abstain);
    const abstainCases = config.questions.filter((q) => q.abstain);

    for (const question of answered) {
      const dir = join(root, "policies", question.org);
      const documents = ["discounts", "returns", "credit"].flatMap((document) =>
        splitPassages(readFileSync(join(dir, `${document}.txt`), "utf8")).map((passage) => ({ ...passage, document, vector: testEmbed(passage.content) })),
      );
      const query = testEmbed(question.question);
      const nearest = documents
        .map((p) => ({ ...p, similarity: p.vector.reduce((sum, n, i) => sum + n * query[i], 0) }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, config.top_k)
        .filter((p) => p.similarity >= config.threshold);
      if (nearest.some((p) => p.document === question.expected?.document && p.line === question.expected?.line)) found++;
    }

    for (const question of abstainCases) {
      const dir = join(root, "policies", question.org);
      const documents = ["discounts", "returns", "credit"].flatMap((document) =>
        splitPassages(readFileSync(join(dir, `${document}.txt`), "utf8")).map((passage) => ({ ...passage, vector: testEmbed(passage.content) })),
      );
      const query = testEmbed(question.question);
      const accepted = documents.some((p) => p.vector.reduce((sum, n, i) => sum + n * query[i], 0) >= config.threshold);
      if (!accepted) abstained++;
    }

    expect(config.questions).toHaveLength(12);
    expect(found).toBe(answered.length);
    expect(abstained).toBe(abstainCases.length);
  });
});

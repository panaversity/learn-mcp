/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { BGE_M3, DIMENSIONS, embed, embeddingModel } from "../../src/retrieval/embed";
import { splitIntoPassages } from "../../src/retrieval/passages";
import { TEST_EMBEDDER_MODEL, testEmbed, testTokens } from "../../src/retrieval/test-embedder";

// Unit tests: no database, no network. The test embedder stands in for bge-m3.

const cosine = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0); // both have length 1
const policies = import.meta.glob("../../data/policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** A stand-in AI binding that returns whatever we tell it to. */
function fakeAi(data: unknown) {
  const calls: unknown[] = [];
  return { calls, AI: { run: async (_model: string, input: unknown) => (calls.push(input), { shape: [0, 0], data }) } as unknown as Ai };
}

describe("test embedder", () => {
  it("gives the same 1,024 numbers, of length 1, for the same text every time", () => {
    const a = testEmbed("Can I give a new customer 15% off?");
    expect(a).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...a)).toBeCloseTo(1, 10);
    expect(testEmbed("Can I give a new customer 15% off?")).toEqual(a);
  });

  it("puts texts with the same meaning close together, and unrelated ones far apart", () => {
    const question = testEmbed("How much off can a new client get on their first purchase order?");
    const rule = testEmbed("3. A new customer's first order may get at most 10% off, whatever its size.");
    const unrelated = testEmbed("What is the capital of France?");
    expect(cosine(question, rule)).toBeGreaterThan(0.3);
    expect(cosine(question, unrelated)).toBeLessThan(0.1);
    expect(testTokens("purchase order")).toEqual(testTokens("PO"));
  });

  it("never returns a zero vector, even for a text of only small words", () => {
    expect(Math.hypot(...testEmbed("is it the"))).toBeCloseTo(1, 10);
  });
});

describe("embed()", () => {
  it("uses the test embedder when EMBEDDINGS is 'test', and says so", async () => {
    const { AI, calls } = fakeAi([]);
    const out = await embed({ AI, EMBEDDINGS: "test" as "bge-m3" }, ["returns", "discounts"]);
    expect(out.model).toBe(TEST_EMBEDDER_MODEL);
    expect(out.vectors).toHaveLength(2);
    expect(calls).toHaveLength(0); // no network
  });

  it("calls bge-m3 otherwise, and accepts exactly one 1,024-number vector per text", async () => {
    const { AI, calls } = fakeAi([new Array(DIMENSIONS).fill(0.1)]);
    const out = await embed({ AI, EMBEDDINGS: "bge-m3" }, ["returns"]);
    expect(out.model).toBe(BGE_M3);
    expect(calls).toEqual([{ text: ["returns"] }]);
    expect(embeddingModel({ EMBEDDINGS: "bge-m3" })).toBe("@cf/baai/bge-m3");
  });

  it("fails loudly on a vector of the wrong size, a missing vector, or a value that isn't a number", async () => {
    await expect(embed({ AI: fakeAi([new Array(768).fill(0.1)]).AI, EMBEDDINGS: "bge-m3" }, ["x"])).rejects.toThrow(/768 numbers.*expected 1024/);
    await expect(embed({ AI: fakeAi([]).AI, EMBEDDINGS: "bge-m3" }, ["x"])).rejects.toThrow(/0 vectors for 1 texts/);
    await expect(embed({ AI: fakeAi(undefined).AI, EMBEDDINGS: "bge-m3" }, ["x"])).rejects.toThrow(/no vectors/);
    await expect(embed({ AI: fakeAi([[...new Array(DIMENSIONS - 1).fill(0), Number.NaN]]).AI, EMBEDDINGS: "bge-m3" }, ["x"])).rejects.toThrow(/finite/);
  });

  it("sends at most 100 texts per Workers AI request", async () => {
    const calls: number[] = [];
    const AI = { run: async (_m: string, input: { text: string[] }) => (calls.push(input.text.length), { data: input.text.map(() => new Array(DIMENSIONS).fill(0.1)) }) } as unknown as Ai;
    const out = await embed({ AI, EMBEDDINGS: "bge-m3" }, new Array(230).fill("rule"));
    expect(calls).toEqual([100, 100, 30]);
    expect(out.vectors).toHaveLength(230);
  });
});

describe("one passage per rule", () => {
  it("keeps each rule's real line number, counting the title, owner line and blank line", () => {
    const doc = splitIntoPassages("# Returns\nOwner: Operations lead.\n\n1. Unopened items within 30 days.\n2. Opened items within 14 days.\n");
    expect(doc).toEqual({
      title: "Returns",
      passages: [
        { line: 4, content: "1. Unopened items within 30 days." },
        { line: 5, content: "2. Opened items within 14 days." },
      ],
    });
  });

  it("refuses a document with no title or no numbered rules, instead of storing something odd", () => {
    expect(() => splitIntoPassages("1. A rule with no title")).toThrow(/title/);
    expect(() => splitIntoPassages("# Returns\nJust prose, no rules.")).toThrow(/no numbered rules/);
  });

  it("splits every shipped policy into six rules, starting on line 4", () => {
    expect(Object.keys(policies)).toHaveLength(6);
    for (const [file, text] of Object.entries(policies)) {
      const { passages } = splitIntoPassages(text);
      expect(passages.map((p) => p.line), file).toEqual([4, 5, 6, 7, 8, 9]);
    }
  });

  it("gives the two companies different discount limits", () => {
    const rule1 = (set: string) => splitIntoPassages(policies[`../../data/policies/${set}/discounts.md`]!).passages[0]!.content;
    expect(rule1("a")).toContain("15%");
    expect(rule1("b")).toContain("10%");
  });
});

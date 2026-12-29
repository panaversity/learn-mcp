import { describe, expect, it, vi } from "vitest";
import {
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_DIMENSIONS,
  embedTexts,
  getTestEmbedding,
  toVectorLiteral,
  validateEmbeddingVector
} from "../src/embedding";

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

describe("getTestEmbedding", () => {
  it("is deterministic for the same text", () => {
    expect(getTestEmbedding("red blue green")).toEqual(getTestEmbedding("red blue green"));
  });

  it("returns 1024 dimensions", () => {
    expect(getTestEmbedding("red blue green").length).toBe(EMBEDDING_DIMENSIONS);
  });

  it("produces a unit vector", () => {
    const v = getTestEmbedding("red blue green");
    let sum = 0;
    for (const x of v) sum += x * x;
    expect(Math.sqrt(sum)).toBeCloseTo(1, 5);
  });

  it("removes stopwords", () => {
    const v = getTestEmbedding("the red");
    expect(v).toEqual(getTestEmbedding("red"));
    expect(getTestEmbedding("the").every((x) => x === 0)).toBe(true);
  });

  it("has self similarity 1", () => {
    const v = getTestEmbedding("red blue green");
    expect(cosine(v, v)).toBeCloseTo(1, 5);
  });

  it("gives near-zero cosine for orthogonal texts", () => {
    const a = getTestEmbedding("alpha beta");
    const b = getTestEmbedding("gamma delta");
    expect(Math.abs(cosine(a, b))).toBeLessThan(0.01);
  });

  it("gives the shared-token similarity for partially shared texts", () => {
    const a = getTestEmbedding("red blue green");
    const b = getTestEmbedding("red blue yellow");
    expect(cosine(a, b)).toBeCloseTo(2 / 3, 5);
  });
});

describe("embedTexts", () => {
  it("uses the test embedder in test mode", async () => {
    const vectors = await embedTexts(["red blue", "gamma delta"], { testMode: true });
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toEqual(getTestEmbedding("red blue"));
    expect(vectors[1]).toEqual(getTestEmbedding("gamma delta"));
  });

  it("batches more than 20 texts into multiple ai.run calls", async () => {
    const texts = Array.from({ length: EMBEDDING_BATCH_SIZE + 5 }, (_, i) => `item ${i}`);
    const ai = {
      run: vi.fn(async (_model: string, options: { text: string[] }) => ({ data: options.text.map((t) => getTestEmbedding(t)) }))
    };
    const vectors = await embedTexts(texts, { ai });
    expect(ai.run).toHaveBeenCalledTimes(2);
    const firstCall = (ai.run as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(firstCall[1].text).toHaveLength(EMBEDDING_BATCH_SIZE);
    expect(vectors).toHaveLength(texts.length);
    for (let i = 0; i < vectors.length; i++) {
      expect(vectors[i]).toEqual(getTestEmbedding(texts[i]));
    }
  });

  it("rejects a wrong-dimension vector from the ai binding", async () => {
    const ai = { run: vi.fn(async () => ({ data: [[1, 2, 3]] })) };
    await expect(embedTexts(["x"], { ai })).rejects.toThrow();
  });

  it("uses the REST fallback with a mocked fetch", async () => {
    const vectors = [getTestEmbedding("red blue"), getTestEmbedding("gamma delta")];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: { data: vectors } })
    }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await embedTexts(["red blue", "gamma delta"], { apiToken: "tok", accountId: "acc" });
    expect(result).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalled();
    const call = fetchMock.mock.calls[0];
    expect(call[0]).toContain("acc");
    const init = call[1] as { headers: Record<string, string> };
    expect(init.headers.Authorization).toBe("Bearer tok");
    vi.unstubAllGlobals();
  });

  it("does not leak the token when the REST call fails", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    let caught: unknown;
    try {
      await embedTexts(["red blue"], { apiToken: "tok", accountId: "acc" });
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toContain("500");
    expect((caught as Error).message).not.toContain("tok");
    vi.unstubAllGlobals();
  });

  it("throws a clear non-secret error when accountId or apiToken is missing", async () => {
    await expect(embedTexts(["red blue"], {})).rejects.toThrow(/accountId and apiToken/);
  });
});

describe("toVectorLiteral and validateEmbeddingVector", () => {
  it("formats a vector literal", () => {
    const v = getTestEmbedding("red blue");
    expect(toVectorLiteral(v)).toBe("[" + v.join(",") + "]");
  });

  it("validates the vector", () => {
    const v = getTestEmbedding("red blue");
    expect(validateEmbeddingVector(v)).toEqual(v);
    expect(() => validateEmbeddingVector([1, 2, 3])).toThrow();
    expect(() => validateEmbeddingVector([1, NaN, 2])).toThrow();
  });
});

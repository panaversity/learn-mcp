import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, getEmbedder } from "../src/embed";

// vitest.config.ts sets EMBEDDER=test (see its miniflare bindings), so
// this exercises the deterministic test embedder, not Workers AI - no
// network call, and nothing here measures real retrieval quality (see
// evals/retrieval.json for that).
describe("getEmbedder (test embedder)", () => {
  it("returns a vector with exactly 1024 dimensions", async () => {
    const vector = await getEmbedder().embed("Discounts above 10% require manager approval.");
    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it("is deterministic: the same text always embeds to the same vector", async () => {
    const embedder = getEmbedder();
    const a = await embedder.embed("Returns must be unopened.");
    const b = await embedder.embed("Returns must be unopened.");
    expect(a).toEqual(b);
  });

  it("different text embeds to a different vector", async () => {
    const embedder = getEmbedder();
    const a = await embedder.embed("Returns must be unopened.");
    const b = await embedder.embed("Credit terms require three completed orders.");
    expect(a).not.toEqual(b);
  });
});

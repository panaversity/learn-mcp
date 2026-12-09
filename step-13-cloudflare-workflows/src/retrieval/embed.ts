import { TEST_EMBEDDER_MODEL, testEmbed } from "./test-embedder";
import { BGE_M3, checkVectors } from "./vectors";

export { BGE_M3, DIMENSIONS, toPgVector } from "./vectors";

/** What embed() returns: the vectors, and the model that made them (stored with every row). */
export type Embedded = { model: string; vectors: number[][] };

// Workers AI takes at most 100 texts per bge-m3 request (its batch schema).
const BATCH = 100;

/** Which embedder this deployment uses: "test" in unit tests and CI, bge-m3 everywhere else. */
export function embeddingModel(env: Pick<Env, "EMBEDDINGS">): string {
  // wrangler types reads the literal "bge-m3" from wrangler.jsonc; the tests override it with "test".
  return (env.EMBEDDINGS as string) === "test" ? TEST_EMBEDDER_MODEL : BGE_M3;
}

/**
 * Turns texts into vectors with ONE model, for passages and questions alike.
 *
 * Why the same model for both: each model invents its own coordinate system.
 * In bge-m3's, "discount" might point one way; in another model's, the same
 * direction means nothing in particular. Comparing a question embedded by one
 * model with passages embedded by another measures noise, and the search
 * would confidently return the wrong rule. So every row stores its model, and
 * a search only compares rows made by the model it embedded the question with.
 *
 * Throws (with the model's name) unless there is one vector of exactly 1,024
 * numbers per text.
 */
export async function embed(env: Pick<Env, "AI" | "EMBEDDINGS">, texts: string[]): Promise<Embedded> {
  const model = embeddingModel(env);
  if (texts.length === 0) return { model, vectors: [] };
  if (model === TEST_EMBEDDER_MODEL) {
    return { model, vectors: checkVectors(texts.map(testEmbed), texts.length, model) };
  }
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    // truncate_inputs: false (the default) makes an over-long text an error, not a silently shortened embedding.
    const result = (await env.AI.run(BGE_M3, { text: batch })) as { data?: unknown };
    vectors.push(...checkVectors(result.data, batch.length, model));
  }
  return { model, vectors };
}

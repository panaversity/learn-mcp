// Vector basics shared by the Worker and the Node scripts (scripts/embed.mjs
// imports this .ts file directly, so it imports nothing itself).

/** The real embeddings model: bge-m3 on Workers AI (book field guide F4). */
export const BGE_M3 = "@cf/baai/bge-m3";

/** bge-m3 makes 1,024 numbers per text, so the columns are vector(1024). */
export const DIMENSIONS = 1024;

/**
 * Fails loudly unless there is one vector per text and every vector has
 * exactly DIMENSIONS finite numbers. A silent mismatch would be worse than an
 * error: Postgres would refuse the insert at best, and at worst a model change
 * would quietly store vectors that can't be compared with the old ones.
 */
export function checkVectors(vectors: unknown, expectedCount: number, model: string): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(`${model} returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expectedCount} texts.`);
  }
  vectors.forEach((v: unknown, i) => {
    if (!Array.isArray(v) || v.length !== DIMENSIONS) {
      throw new Error(`${model} returned a vector of ${Array.isArray(v) ? v.length : "no"} numbers for text ${i}; expected ${DIMENSIONS}.`);
    }
    if (!v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new Error(`${model} returned a vector with a value that isn't a finite number, for text ${i}.`);
    }
  });
  return vectors as number[][];
}

/** pgvector's text form, '[0.1,0.2,...]', sent as a query parameter and cast with ::vector. */
export function toPgVector(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

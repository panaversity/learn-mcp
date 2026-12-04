/**
 * Step 08: turning text into numbers.
 *
 * An embedding is a list of numbers a model makes from text, so that texts with
 * similar meaning get similar numbers. This server uses Cloudflare Workers AI and
 * `@cf/baai/bge-m3`, which always returns 1,024 numbers, so the database column
 * is `vector(1024)` and the two must never drift apart: a question embedded with
 * one model and passages embedded with another are not comparable at all.
 *
 * Tests and CI must not need the network, so there is a second embedder: a
 * deterministic one, chosen when `EMBEDDER=test` or when no AI binding is
 * present. It hashes words and character trigrams into the same 1,024
 * dimensions, so it is weak at meaning but stable, and it exercises the whole
 * pipeline (split, embed, rank, threshold, abstain) without a request.
 */

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

/** The part of the AI binding this server uses. */
export type AiBinding = {
  run(model: string, input: unknown): Promise<unknown>;
};

export type EmbedderEnv = {
  AI?: AiBinding;
  /** "test" selects the deterministic embedder. Never set in production. */
  EMBEDDER?: string;
  /** HMAC secret for sealing confirmation requestState (step 16). */
  CONFIRMATION_SECRET?: string;
};

export class EmbeddingError extends Error {}

export function usesTestEmbedder(env: EmbedderEnv): boolean {
  return env.EMBEDDER === "test" || !env.AI;
}

/** Embed one question or many passages with the same model. */
export async function embedTexts(env: EmbedderEnv, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (usesTestEmbedder(env)) return texts.map(deterministicEmbedding);

  let response: unknown;
  try {
    response = await env.AI!.run(EMBEDDING_MODEL, { text: texts });
  } catch (error) {
    throw new EmbeddingError(
      `The embeddings model (${EMBEDDING_MODEL}) could not be reached: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const vectors = readVectors(response);
  if (vectors.length !== texts.length) {
    throw new EmbeddingError(
      `The embeddings model returned ${vectors.length} vectors for ${texts.length} texts.`,
    );
  }

  for (const vector of vectors) {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      // A silent mismatch here would store vectors the search can never compare.
      throw new EmbeddingError(
        `The embeddings model returned ${vector.length} dimensions, but the vector column is vector(${EMBEDDING_DIMENSIONS}).`,
      );
    }
  }

  return vectors;
}

/** Workers AI answers `{ data: number[][] }`; accept the wrapped form too. */
function readVectors(response: unknown): number[][] {
  const body = response as { data?: unknown; result?: { data?: unknown } };
  const data = body?.data ?? body?.result?.data;
  if (!Array.isArray(data)) {
    throw new EmbeddingError("The embeddings model returned no vectors.");
  }
  return data as number[][];
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are", "be", "do",
  "does", "did", "can", "could", "may", "might", "we", "our", "us", "i", "my", "it", "its",
  "this", "that", "these", "those", "with", "from", "by", "at", "as", "if", "than", "then",
  "there", "their", "them", "they", "he", "she", "his", "her", "you", "your", "what", "which",
  "who", "how", "when", "where", "why", "not", "no", "any", "all", "some", "so", "up", "out",
]);

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A deterministic stand-in for the real model: words plus character trigrams,
 * hashed into 1,024 dimensions and length-normalised. Two texts about the same
 * rule share words and word fragments, so the ranking is useful even though the
 * embedder understands no meaning. Same input, same vector, every run.
 */
export function deterministicEmbedding(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);

  const words = text
    .toLowerCase()
    .split(/[^a-z0-9%.]+/)
    .filter((word) => word.length > 1 && !STOPWORDS.has(word));

  for (const word of words) {
    vector[fnv1a(`w:${word}`) % EMBEDDING_DIMENSIONS] += 1;

    // Trigrams give partial credit for discount/discounts, return/returned.
    const padded = `^${word}$`;
    for (let index = 0; index + 3 <= padded.length; index += 1) {
      vector[fnv1a(`t:${padded.slice(index, index + 3)}`) % EMBEDDING_DIMENSIONS] += 0.45;
    }
  }

  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / length);
}

/** Cosine similarity of two embeddings that are already length-normalised. */
export function cosineSimilarity(left: number[], right: number[]): number {
  let dot = 0;
  for (let index = 0; index < left.length; index += 1) dot += left[index]! * right[index]!;
  return dot;
}

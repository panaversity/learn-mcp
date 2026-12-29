export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_BATCH_SIZE = 20;
const STOPWORDS = new Set(["what","s","the","do","you","i","can","a","we","our","for","on","all","are","how","to","of","is","it","give","me"]);
export function getTestEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t.length > 0 && !STOPWORDS.has(t));
  for (const t of tokens) {
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    const idx = Math.abs(h) % EMBEDDING_DIMENSIONS;
    v[idx] += 1;
    v[(idx + 13) % EMBEDDING_DIMENSIONS] += 0.5;
    v[(idx + 71) % EMBEDDING_DIMENSIONS] += 0.25;
  }
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}
export function validateEmbeddingVector(vector: unknown): number[] {
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Embedding must be an array of ${EMBEDDING_DIMENSIONS} numbers.`);
  }
  for (const value of vector) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("Embedding values must be finite numbers.");
    }
  }
  return vector as number[];
}
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
type WorkersAiBinding = { run(model: string, options: { text: string[] }): Promise<unknown> };
function extractVectorData(result: unknown, expected: number): number[][] {
  let data: unknown;
  if (Array.isArray(result)) {
    data = result;
  } else if (result !== null && typeof result === "object") {
    const record = result as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      data = record.data;
    } else if (record.result !== null && typeof record.result === "object") {
      const inner = record.result as Record<string, unknown>;
      if (Array.isArray(inner.data)) {
        data = inner.data;
      } else if (Array.isArray(inner)) {
        data = inner;
      }
    }
  }
  if (!Array.isArray(data) || data.length !== expected) {
    throw new Error("Embedding response did not contain the expected number of vectors.");
  }
  return data.map((item) => validateEmbeddingVector(item));
}
async function embedViaWorkersAi(ai: WorkersAiBinding, texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
    const result = await ai.run(EMBEDDING_MODEL, { text: batch });
    vectors.push(...extractVectorData(result, batch.length));
  }
  return vectors;
}
async function embedViaRest(texts: string[], options: { apiToken?: string; accountId?: string }): Promise<number[][]> {
  const accountId = options.accountId;
  const apiToken = options.apiToken;
  if (!accountId || !apiToken) {
    throw new Error("Embedding REST fallback requires accountId and apiToken.");
  }
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiToken}` },
      body: JSON.stringify({ text: batch })
    });
    if (!response.ok) {
      throw new Error("Embedding API failed with status " + response.status);
    }
    const json = (await response.json()) as unknown;
    vectors.push(...extractVectorData(json, batch.length));
  }
  return vectors;
}
function isTestMode(options?: { testMode?: boolean }): boolean {
  if (options?.testMode) return true;
  if (typeof process !== "undefined" && process?.env?.TEST_EMBEDDER === "true") return true;
  return false;
}
export async function embedTexts(texts: string[], options: { ai?: Ai; testMode?: boolean; apiToken?: string; accountId?: string } = {}): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (isTestMode(options)) {
    return texts.map((text) => getTestEmbedding(text));
  }
  if (options.ai) {
    const ai = options.ai as unknown as WorkersAiBinding;
    return embedViaWorkersAi(ai, texts);
  }
  return embedViaRest(texts, options);
}

// The lowest similarity (1 - cosine distance) a result needs to count, per
// embeddings model. Below it the search ABSTAINS: it says nothing fits rather
// than offering the closest wrong rule (book lesson 19.15). Each model has its
// own scale, so each gets its own numbers, chosen with the question set
// (npm run eval:retrieval; NOTES.md records how).
//
// Imports nothing, so scripts/eval-retrieval.mjs can import it directly.
export const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  "@cf/baai/bge-m3": { policy: 0.5, product: 0.45 },
  "test-lexicon-v1": { policy: 0.2, product: 0.25 },
};

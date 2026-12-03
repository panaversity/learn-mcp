// Plain TypeScript, no Workers-only imports - usable from both the
// Worker (src/embed.ts's DeterministicTestEmbedder) and a Node script
// (db/eval-retrieval.ts's CI mode), so "the same deterministic
// embedder" is actually one function, not two copies that could drift
// apart. Deterministic, not semantic: see src/embed.ts for what that
// means and why it's safe for tests but never for measuring retrieval
// quality.
export const EMBEDDING_DIMENSIONS = 1024;

export function deterministicEmbed(text: string): number[] {
  let seed = 0;
  for (let i = 0; i < text.length; i++) {
    seed = (seed * 31 + text.charCodeAt(i)) >>> 0;
  }
  const vector: number[] = [];
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    vector.push((seed / 0xffffffff) * 2 - 1);
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return vector.map((value) => value / norm);
}

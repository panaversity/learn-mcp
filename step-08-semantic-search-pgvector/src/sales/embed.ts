// Step 08 embeddings. Same model for passages + questions (`@cf/baai/bge-m3`, 1,024 dims). Fail loudly if wrong size.
// Real model via Cloudflare Workers AI `AI` binding. DETERMINISTIC TEST EMBEDDER selected by env EMBEDDER=test
// (unit tests + CI; no network/no Cloudflare login). Real measured run needs Workers AI (see blockers).
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMS = 1024;

/** Minimal Workers AI surface. */
export interface AiLike { run(model: string, input: { text: string[] | string }): Promise<{ data?: number[][]; shape?: number[] } | { data: number[][] }>; }

export function isTestEmbedder(env: { EMBEDDER?: string }): boolean { return env.EMBEDDER === "test"; }

/** Deterministic, offline 1,024-dim embedder for tests/CI. NOT semantic; stable. */
export function testEmbed(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMS).fill(0);
  const s = text.toLowerCase();
  // bag-of-words hashing into buckets + a few semantic anchors for the test question set
  for (const word of s.split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 0; for (let i = 0; i < word.length; i++) h = (h * 31 + word.charCodeAt(i)) >>> 0;
    v[h % EMBEDDING_DIMS] += 1;
  }
  // semantic anchors so synonym questions in tests align (offline test embedder only)
  const anchors: Array<[RegExp, number]> = [
    [/discount|promotion|off|percent|%/, 100], [/return|refund|send back|opened/, 101],
    [/credit|term|payment|invoice|net/, 102], [/cold|vaccine|refriger|temperature|storage|keep cold/, 103],
    [/book|read|software|craft/, 104], [/keyboard|typing|keys/, 105],
  ];
  for (const [re, idx] of anchors) if (re.test(s)) v[idx] += 5;
  // L2 normalize
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

/**
 * Embed one text. Returns exactly EMBEDDING_DIMS finite numbers; throws otherwise.
 *
 * The offline test embedder is opt-in (`opts.test` / `EMBEDDER=test`). If neither the real `AI`
 * binding nor the test flag is available we FAIL LOUDLY instead of silently returning a
 * non-semantic vector, which would look like a working search but return meaningless results.
 */
export async function embed(ai: AiLike | undefined, text: string, opts?: { test?: boolean }): Promise<number[]> {
  let vec: number[] | undefined;
  if (opts?.test) {
    vec = testEmbed(text);
  } else if (ai) {
    const out = await ai.run(EMBEDDING_MODEL, { text: [text] });
    vec = out?.data?.[0];
  } else {
    throw new Error("AI binding is not configured; set EMBEDDER=test only for offline tests (value not shown)");
  }
  if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMS || vec.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new Error(`embedding must have ${EMBEDDING_DIMS} finite numbers (got ${vec?.length ?? 0})`); // no secrets
  }
  return vec;
}

/** Serialize a vector for a parameterized pgvector query. pgvector accepts '[1,2,...]' text -> cast ::vector. */
export function toVectorLiteral(vec: number[]): string { return `[${vec.join(",")}]`; }

// ------------------------------------------------- split one passage per rule ----
/** Split a document into one passage per rule; `line` = 1-based rule number for citation. */
export function splitPassages(content: string): Array<{ line: number; content: string }> {
  // numbered rules "1. ..." or "Rule N: ..." or one rule per non-empty line; fallback whole-doc as line 1
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const numbered = lines.map((l) => l.replace(/^\s*(?:rule\s*)?\d+[\.\):\-]\s*/i, "").trim());
  const out: Array<{ line: number; content: string }> = [];
  numbered.forEach((c, i) => { if (c) out.push({ line: i + 1, content: c }); });
  if (out.length === 0 && content.trim()) out.push({ line: 1, content: content.trim() });
  return out;
}

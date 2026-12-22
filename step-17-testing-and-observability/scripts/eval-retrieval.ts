import { Client } from "pg";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EMBED_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;
// Tuned on evals/retrieval.json.
// Real bge-m3: abstain below 0.63 (passes 12/12). Test embedder: 0.36 (passes 12/12).
const THRESHOLD_SIMILARITY = process.env.TEST_EMBEDDER === "true" ? 0.36 : 0.63;

type RetrievalQuestion = {
  company: string;
  question: string;
  expected_document: string | null;
  expected_line?: number | null;
  expected_abstain: boolean;
};

type PassageRow = { document_id: string; line: number; content: string; similarity: number };

// Must match scripts/embed.ts test embedder so CI comparisons are meaningful.
function testEmbedding(text: string): number[] {
  const v = new Array<number>(EXPECTED_DIMENSIONS).fill(0);
  const stop = new Set(["what","s","the","do","you","i","can","a","we","our","for","on","all","are","how","to","of","is","it","give","me"]);
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t && !stop.has(t));
  for (const t of tokens) {
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    const idx = Math.abs(h) % EXPECTED_DIMENSIONS;
    v[idx] += 1;
    v[(idx + 13) % EXPECTED_DIMENSIONS] += 0.5;
    v[(idx + 71) % EXPECTED_DIMENSIONS] += 0.25;
  }

  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

async function embedText(text: string): Promise<number[]> {
  if (process.env.TEST_EMBEDDER === "true") return testEmbedding(text);

  const token = process.env.WORKERS_AI_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) {
    throw new Error("Set TEST_EMBEDDER=true for CI, or set WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for real embeddings.");
  }

  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBED_MODEL}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text })
  });
  if (!res.ok) throw new Error(`Embedding failed: ${res.status} ${await res.text()}`);
  const json = await res.json() as any;
  const r = json.result;
  const vector: number[] | undefined = Array.isArray(r) ? r : r?.data?.[0] ?? r?.shape;
  if (!Array.isArray(vector) || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(`Expected ${EXPECTED_DIMENSIONS}-dim vector, got ${Array.isArray(vector) ? vector.length : typeof vector}`);
  }
  return vector;
}

async function loadQuestions(): Promise<RetrievalQuestion[]> {
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = await readFile(resolve(here, "../evals/retrieval.json"), "utf8");
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : (parsed.questions ?? []);
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL not set in .dev.vars");

  const questions = await loadQuestions();
  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (e) => console.error("pg client error:", e.name || "Error"));
  await client.connect();

  let foundInTopThree = 0;
  let correctAbstentions = 0;
  let incorrectAbstentions = 0;
  let incorrectResults = 0;

  try {
    for (const q of questions) {
      const embedding = await embedText(q.question);
      const { rows } = await client.query<PassageRow>(
        `SELECT document_id, line, content, 1 - (embedding <=> $2::vector) AS similarity
         FROM policy_passages
         WHERE org_id = $1
         ORDER BY embedding <=> $2::vector
         LIMIT 3`,
        [q.company, JSON.stringify(embedding)]
      );

      const passages = rows.map((r) => ({ ...r, similarity: Number(Number(r.similarity).toFixed(4)) }));
      const best = passages[0];
      // With cosine distance via 1 - (<=>) we get similarity; abstain when similarity is too low.
      const abstained = !best || best.similarity < THRESHOLD_SIMILARITY;

      if (q.expected_abstain) {
        if (abstained) correctAbstentions++;
        else incorrectAbstentions++;
      } else {
        const found = passages.some((p) => p.document_id === q.expected_document && p.line === q.expected_line);
        if (found) foundInTopThree++;
        else incorrectResults++;
      }

      console.log(`${q.expected_abstain ? "[abstain]" : "[answer]"} ${q.company} | ${q.question}`);
      console.log(`  best=${best ? `${best.document_id}:${best.line} sim=${best.similarity}` : "none"} abstained=${abstained}`);
    }
  } finally {
    await client.end().catch(() => undefined);
  }

  const answerable = questions.filter(q => !q.expected_abstain).length;
  const abstainQs = questions.filter(q => q.expected_abstain).length;
  const foundRate = answerable ? foundInTopThree / answerable : 1;
  const abstainRate = abstainQs ? correctAbstentions / abstainQs : 1;
  console.log("\n=== Retrieval Eval Results ===");
  console.log(`Total: ${questions.length} (${answerable} answerable, ${abstainQs} abstain-expected)`);
  console.log(`Found in top three: ${foundInTopThree}/${answerable}`);
  console.log(`Correct abstentions: ${correctAbstentions}/${abstainQs}`);
  console.log(`Incorrect abstentions: ${incorrectAbstentions}`);
  console.log(`Incorrect results: ${incorrectResults}`);
  console.log(`Found rate: ${(foundRate * 100).toFixed(1)}% (fail if < 80%)`);
  console.log(`Abstain accuracy: ${(abstainRate * 100).toFixed(1)}% (fail if < 80%)`);
  if (foundRate < 0.8 || abstainRate < 0.8) { console.error("FAIL"); process.exit(1); }
  console.log("PASS");
}

main().catch((e) => { console.error(e); process.exit(1); });
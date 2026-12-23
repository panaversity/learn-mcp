// Step 08 `npm run eval:retrieval`. Reads evals/retrieval.json; runs pgvector search per company; reports
// found-in-top-three + correct-abstention; CI fails if either drops. NO secrets printed; DATABASE_URL env not shown.
// EMBEDDER=test OR --test: deterministic offline embedder (CI); otherwise real bge-m3 via Workers AI
// (WORKERS_AI_API_TOKEN + CLOUDFLARE_ACCOUNT_ID). Requires pgvector + embedded data.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(join(__dirname, "..", "evals", "retrieval.json"), "utf8"));
const THRESHOLD = Number(process.env.SIMILARITY_THRESHOLD ?? cfg.threshold ?? 0.3);
const TOPK = Number(cfg.top_k ?? 3);
const DIMS = 1024;
const MODEL = "@cf/baai/bge-m3";
const useTest = process.env.EMBEDDER === "test" || process.argv.includes("--test");

// deterministic test embedder (same as src/sales/embed.ts testEmbed; offline)
function testEmbed(text) {
  const v = new Array(DIMS).fill(0); const s = text.toLowerCase();
  for (const w of s.split(/[^a-z0-9]+/).filter(Boolean)) { let h = 0; for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0; v[h % DIMS] += 1; }
  const anchors = [[/discount|promotion|off|percent|%/, 100], [/return|refund|send back|opened/, 101], [/credit|term|payment|invoice|net/, 102], [/cold|vaccine|refriger|temperature|storage|keep cold/, 103], [/book|read|software|craft/, 104], [/keyboard|typing|keys/, 105]];
  for (const [re, idx] of anchors) if (re.test(s)) v[idx] += 5;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1; return v.map((x) => x / n);
}
function lit(vec) { return `[${vec.join(",")}]`; }

function assertVector(vec) {
  if (!Array.isArray(vec) || vec.length !== DIMS || vec.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new Error(`embedding must have ${DIMS} finite numbers (got ${Array.isArray(vec) ? vec.length : 0})`);
  }
  return vec;
}

async function realEmbed(text) {
  const token = process.env.WORKERS_AI_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? process.env.CF_ACCOUNT_ID;
  if (!token || !accountId) {
    throw new Error("real bge-m3 needs WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; use --test for the offline embedder (token value not shown)");
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: [text] }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Workers AI request failed (${res.status}): ${detail}`);
  }
  const body = await res.json();
  return assertVector(body?.result?.data?.[0]);
}

async function embedQuestion(text) {
  return lit(useTest ? assertVector(testEmbed(text)) : await realEmbed(text));
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL not set (value not shown)"); process.exit(1); }
  const c = new Client({ connectionString: url }); c.on("error", () => {}); await c.connect();
  let found = 0, abstainOk = 0, totalAnswered = 0, totalAbstain = 0;
  try {
    for (const q of cfg.questions) {
      const org = q.org ?? q.company;
      const vec = await embedQuestion(q.question);
      await c.query("BEGIN"); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [org]);
      const { rows } = await c.query(
        `SELECT document_id, line, 1 - (embedding <=> $1::vector) AS similarity FROM policy_passages WHERE org_id=$2 AND embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT $3`,
        [vec, org, TOPK],
      );
      await c.query("COMMIT");
      const top = rows.map((r) => ({ document_id: r.document_id, line: Number(r.line), similarity: Number(r.similarity) }));
      const accepted = top.filter((p) => p.similarity >= THRESHOLD);
      if (q.abstain) {
        totalAbstain++;
        if (accepted.length === 0) abstainOk++;
      } else {
        totalAnswered++;
        const hit = accepted.some((p) => p.document_id === q.expected.document && p.line === q.expected.line);
        if (hit) found++;
      }
    }
    const foundRate = totalAnswered ? found / totalAnswered : 1;
    const abstainRate = totalAbstain ? abstainOk / totalAbstain : 1;
    console.log(JSON.stringify({ total_questions: cfg.questions.length, answered: totalAnswered, found_in_top_three: found, found_rate: foundRate, abstentions: totalAbstain, correct_abstentions: abstainOk, abstention_rate: abstainRate, threshold: THRESHOLD }, null, 2));
    // CI fails if either drops below 1.0 for the test embedder baseline / configured minima
    const minFound = Number(process.env.MIN_FOUND_RATE ?? 1);
    const minAbstain = Number(process.env.MIN_ABSTENTION_RATE ?? 1);
    if (foundRate < minFound || abstainRate < minAbstain) { console.error("retrieval regression"); process.exit(1); }
  } finally { await c.end().catch(() => {}); }
}

main().catch((e) => { console.error("eval failed:", String(e.message ?? e)); process.exit(1); });

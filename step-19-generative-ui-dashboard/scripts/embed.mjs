// Step 08 `npm run embed`. Split policies into one passage per rule, embed, load per company. Applies to every tenant DB.
// Connection string DATABASE_URL (owner; not printed). pgvector required. Applies to shared + enterprise.
// Embedder: EMBEDDER=test deterministic (offline). Real bge-m3 needs Cloudflare Workers AI. `WORKERS_AI_API_TOKEN`
// git-ignored, NOT `CLOUDFLARE_API_TOKEN`. Org_id per row; app.tenant_id set per transaction (FORCE RLS).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const policiesRoot = join(__dirname, "..", "policies");
const DIMS = 1024;

function testEmbed(text) { /* deterministic; mirrors src/sales/embed.ts */
  const v = new Array(DIMS).fill(0); const s = text.toLowerCase();
  for (const w of s.split(/[^a-z0-9]+/).filter(Boolean)) { let h = 0; for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0; v[h % DIMS] += 1; }
  const anchors = [[/discount|promotion|off|percent|%/, 100], [/return|refund|send back|opened/, 101], [/credit|term|payment|invoice|net/, 102], [/cold|vaccine|refriger|temperature|storage|keep cold/, 103], [/book|read|software|craft/, 104], [/keyboard|typing|keys/, 105]];
  for (const [re, idx] of anchors) if (re.test(s)) v[idx] += 5;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1; return v.map((x) => x / n);
}
function lit(vec) { return `[${vec.join(",")}]`; }
function splitPassages(content) {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.map((l) => l.replace(/^\s*(?:rule\s*)?\d+[\.\):\-]\s*/i, "").trim()).filter(Boolean).map((c, i) => ({ line: i + 1, content: c }));
}
async function embedText(text) {
  if (process.env.EMBEDDER === "test") return testEmbed(text);
  throw new Error("real bge-m3 needs Cloudflare Workers AI (EMBEDDER!=test); BLOCKED. Keep WORKERS_AI_API_TOKEN git-ignored.");
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL not set (value not shown)"); process.exit(1); }
  const c = new Client({ connectionString: url }); c.on("error", () => {}); await c.connect();
  let orgs = [];
  try {
    // companies to embed: any org with policies folder + all orgs in DB
    try { orgs = readdirSync(policiesRoot).filter((d) => statSync(join(policiesRoot, d)).isDirectory()); } catch { orgs = []; }
    for (const org of orgs) {
      const dir = join(policiesRoot, org);
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".txt"))) {
        const document_id = file.replace(/\.txt$/, "");
        const content = readFileSync(join(dir, file), "utf8");
        const passages = splitPassages(content);
        const embedded = [];
        for (const p of passages) embedded.push({ ...p, embedding: lit(await embedText(p.content)) });
        await c.query("BEGIN"); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [org]);
        try {
          await c.query(`DELETE FROM policy_documents WHERE org_id=$1 AND document_id=$2`, [org, document_id]);
          await c.query(`INSERT INTO policy_documents (org_id, document_id, title, content, updated_at) VALUES ($1,$2,$3,$4, now())`, [org, document_id, document_id, content]);
          for (const p of embedded) await c.query(`INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)`, [org, document_id, p.line, p.content, p.embedding]);
          await c.query("COMMIT");
          console.log(`embedded ${org}/${document_id} (${embedded.length} passages)`);
        } catch (e) { await c.query("ROLLBACK"); throw e; }
      }
    }
  } finally { await c.end().catch(() => {}); }
}
main().catch((e) => { console.error("embed failed:", String(e.message ?? e)); process.exit(1); });

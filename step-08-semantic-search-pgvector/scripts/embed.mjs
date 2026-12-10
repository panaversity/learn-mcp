// Step 08 `npm run embed`. Split policies into one passage per rule, embed, load per company; also embed the
// product descriptions so `find_products` works. Applies to every tenant DB via the owner connection.
//
//   DATABASE_URL                     owner connection (never printed)
//   EMBEDDER=test OR --test          deterministic offline embedder (tests/CI; NOT semantic)
//   WORKERS_AI_API_TOKEN             real bge-m3 via Workers AI (git-ignored; NOT CLOUDFLARE_API_TOKEN)
//   CLOUDFLARE_ACCOUNT_ID            account id for the Workers AI REST call (not a secret)
//
// Companies to embed: every directory under policies/ plus any comma-separated `EMBED_ORGS` value.
// pgvector is required. Each row carries org_id and the transaction sets app.tenant_id (FORCE RLS).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const policiesRoot = join(__dirname, "..", "policies");
const DIMS = 1024;
const MODEL = "@cf/baai/bge-m3";
const useTest = process.env.EMBEDDER === "test" || process.argv.includes("--test");

export function testEmbed(text) { /* deterministic; mirrors src/sales/embed.ts */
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

function assertVector(vec, what) {
  if (!Array.isArray(vec) || vec.length !== DIMS || vec.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new Error(`${what}: embedding must have ${DIMS} finite numbers (got ${Array.isArray(vec) ? vec.length : 0})`);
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
    // Cloudflare's error body never includes the token; still keep it short and never log credentials.
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Workers AI request failed (${res.status}): ${detail}`);
  }
  const body = await res.json();
  return assertVector(body?.result?.data?.[0], "Workers AI response");
}

async function embedText(text) {
  return useTest ? assertVector(testEmbed(text), "test embedder") : realEmbed(text);
}

function orgList() {
  const fromDirs = (() => { try { return readdirSync(policiesRoot).filter((d) => statSync(join(policiesRoot, d)).isDirectory()); } catch { return []; } })();
  const fromEnv = (process.env.EMBED_ORGS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set([...fromDirs, ...fromEnv])];
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL not set (value not shown)"); process.exit(1); }
  const orgs = orgList();
  if (orgs.length === 0) throw new Error("no companies to embed; add policies/<org>/ or set EMBED_ORGS");
  const c = new Client({ connectionString: url }); c.on("error", () => {}); await c.connect();
  try {
    for (const org of orgs) {
      const dir = join(policiesRoot, org);
      let files = [];
      try { files = readdirSync(dir).filter((f) => f.endsWith(".txt")); } catch { files = []; }

      for (const file of files) {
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

      // Products by meaning: embed every product that has a description, tenant-scoped.
      await c.query("BEGIN"); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [org]);
      try {
        const { rows } = await c.query(`SELECT product_id, description FROM products WHERE org_id=$1 AND description IS NOT NULL ORDER BY product_id`, [org]);
        for (const row of rows) {
          const embedding = lit(await embedText(row.description));
          await c.query(`UPDATE products SET description_embedding=$1::vector WHERE org_id=$2 AND product_id=$3`, [embedding, org, row.product_id]);
        }
        await c.query("COMMIT");
        console.log(`embedded ${org}/products (${rows.length} descriptions)`);
      } catch (e) { await c.query("ROLLBACK"); throw e; }
    }
  } finally { await c.end().catch(() => {}); }
}
main().catch((e) => { console.error("embed failed:", String(e.message ?? e)); process.exit(1); });

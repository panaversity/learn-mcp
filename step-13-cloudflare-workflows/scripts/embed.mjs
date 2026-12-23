// Loads one set of sales policies, and the product descriptions, into ONE
// company, with their embeddings (book lessons 19.13 and 19.15).
//
//   npm run embed -- <company id> --policies=a                 dev branch, bge-m3
//   npm run embed -- <company id> --policies=b --db=enterprise  a dedicated company's database
//   npm run embed:production -- <company id> --policies=a       production branch
//   add --test to use the test embedder instead of bge-m3 (no network)
//
// What it does:
//   1. reads data/policies/<set>/*.md and splits each document into one
//      passage per numbered rule, keeping each rule's line number;
//   2. embeds every passage, and every product description from
//      data/products.json, with ONE model (bge-m3 through Workers AI, or the
//      test embedder), checking each vector has 1,024 numbers;
//   3. in one transaction, replaces each of those documents for the company
//      (version + 1, old passages deleted, new ones inserted) and writes each
//      product's description and embedding.
//
// Two policy sets ship with the step: a (15% discount limit) and b (10%), so
// two companies give different answers to the same question.
//
// It connects as the owner role, like the seed script (.env, or
// .env.production with --production). Workers AI is reached through wrangler's
// own sign-in (getPlatformProxy gives this script the Worker's AI binding), so
// it needs no API token. Safe to run again: it replaces, never duplicates.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import pg from "pg";
import { ownerDatabaseUrl } from "./owner-env.mjs";
// Node runs these TypeScript files directly (type stripping): the Worker and
// this script split and embed with exactly the same code.
import { splitIntoPassages } from "../src/retrieval/passages.ts";
import { TEST_EMBEDDER_MODEL, testEmbed } from "../src/retrieval/test-embedder.ts";
import { BGE_M3, checkVectors, toPgVector } from "../src/retrieval/vectors.ts";

const args = process.argv.slice(2);
const orgId = args.find((a) => !a.startsWith("--"));
const set = args.find((a) => a.startsWith("--policies="))?.slice("--policies=".length);
const useTest = args.includes("--test");
if (!orgId || !set || !/^[a-z0-9-]+$/.test(set)) {
  console.error("Usage: npm run embed -- <company id> --policies=<a|b> [--db=enterprise] [--production] [--test]");
  process.exit(1);
}

// ---------- 1. Read and split ----------
const folder = join("data", "policies", set);
const documents = readdirSync(folder)
  .filter((f) => f.endsWith(".md"))
  .sort()
  .map((file) => ({ documentId: basename(file, ".md"), ...splitIntoPassages(readFileSync(join(folder, file), "utf8")) }));
const products = Object.entries(JSON.parse(readFileSync(join("data", "products.json"), "utf8"))).filter(([name]) => !name.startsWith("_"));

// ---------- 2. Embed ----------
const texts = [...documents.flatMap((d) => d.passages.map((p) => p.content)), ...products.map(([, description]) => description)];
const model = useTest ? TEST_EMBEDDER_MODEL : BGE_M3;
const vectors = useTest ? texts.map(testEmbed) : await embedWithWorkersAi(texts);
checkVectors(vectors, texts.length, model);

async function embedWithWorkersAi(all) {
  // getPlatformProxy builds every binding in wrangler.jsonc, and refuses to
  // build a Hyperdrive binding without a local connection string. Only AI is
  // used here, so give any that are missing (as with --production) an address
  // that is never connected to.
  for (const binding of ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]) {
    process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  }
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy();
  try {
    const out = [];
    for (let i = 0; i < all.length; i += 100) {
      const batch = all.slice(i, i + 100);
      const result = await proxy.env.AI.run(BGE_M3, { text: batch });
      out.push(...checkVectors(result.data, batch.length, BGE_M3));
    }
    return out;
  } finally {
    await proxy.dispose();
  }
}

// ---------- 3. Store ----------
const db = new pg.Client({ connectionString: ownerDatabaseUrl() });
await db.connect();
try {
  await db.query("begin");
  let v = 0;
  for (const doc of documents) {
    const { rows } = await db.query(
      `insert into policy_documents (org_id, document_id, title, updated_by)
       values ($1, $2, $3, 'script:embed')
       on conflict (org_id, document_id)
       do update set title = excluded.title, version = policy_documents.version + 1, updated_at = now(), updated_by = excluded.updated_by
       returning version`,
      [orgId, doc.documentId, doc.title],
    );
    await db.query("delete from policy_passages where org_id = $1 and document_id = $2", [orgId, doc.documentId]);
    for (const p of doc.passages) {
      await db.query(
        `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         values ($1, $2, $3, $4, $5::vector, $6)`,
        [orgId, doc.documentId, p.line, p.content, toPgVector(vectors[v++]), model],
      );
    }
    console.log(`  ${doc.documentId}: "${doc.title}" v${rows[0].version}, ${doc.passages.length} passages`);
  }
  let matched = 0;
  const missing = [];
  for (const [name, description] of products) {
    const { rowCount } = await db.query(
      `update products set description = $3, description_embedding = $4::vector, description_embedding_model = $5
       where org_id = $1 and name = $2`,
      [orgId, name, description, toPgVector(vectors[v++]), model],
    );
    if (rowCount) matched++;
    else missing.push(name);
  }
  await db.query("commit");
  console.log(`  products: ${matched} described${missing.length ? ` (not in this company: ${missing.join(", ")})` : ""}`);
  console.log(`Loaded policy set "${set}" into ${orgId} with ${model}.`);
} catch (error) {
  await db.query("rollback");
  throw error;
} finally {
  await db.end();
}
